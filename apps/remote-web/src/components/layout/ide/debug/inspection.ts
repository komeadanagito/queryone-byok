//! Reads a single paused stack frame and discards late variable responses after continuing.
import type { DebugProtocol as D } from "@vscode/debugprotocol";
import { relativePath } from "../changes";
import { rangeAt, type Location } from "../project/positions";
import type { Peer } from "./peer";

export type Variable = Pick<D.Variable, "name" | "value" | "variablesReference" | "type">;

export class Inspection {
  frames: D.StackFrame[] = [];
  frame?: D.StackFrame;
  scopes: D.Scope[] = [];
  variables = new Map<number, D.Variable[]>();
  expanded = new Set<number>();
  watched: Variable[] = [];
  error = "";
  private loading = new Set<number>();
  private revision = 0;

  constructor(
    readonly peer: Peer,
    readonly thread: number,
    private root: string,
    private refresh: () => void,
    private go: (location: Location) => void,
    private expressions: () => string[],
  ) {}

  get location() {
    const source = this.frame?.source?.path?.replaceAll("\\", "/");
    const path = source && relativePath(this.root, source);
    if (!path || path.split("/").includes("..") || !this.frame) return;
    return { path, range: rangeAt(Math.max(0, this.frame.line - 1), Math.max(0, this.frame.column - 1)) };
  }

  async load() {
    const rev = this.revision;
    const result = await this.peer.request<D.StackTraceResponse["body"]>("stackTrace", {
      threadId: this.thread,
      startFrame: 0,
      levels: 100,
    });
    if (rev !== this.revision) return;
    this.frames = result.stackFrames;
    if (this.frames.length) await this.select(this.frames[0]);
    else this.refresh();
  }

  async select(frame: D.StackFrame) {
    const rev = ++this.revision;
    this.frame = frame;
    this.error = "";
    this.variables.clear();
    this.loading.clear();
    this.expanded.clear();
    this.scopes = [];
    this.watched = [];
    if (this.location) this.go(this.location);
    this.refresh();
    void this.watch();
    try {
      const result = await this.peer.request<D.ScopesResponse["body"]>("scopes", { frameId: frame.id });
      if (rev !== this.revision) return;
      this.scopes = result.scopes;
    } catch (error) {
      if (rev !== this.revision) return;
      this.error = String(error);
      this.refresh();
      return;
    }
    this.refresh();
    const local =
      this.scopes.find((scope) => scope.presentationHint === "locals" || /local/i.test(scope.name)) ??
      this.scopes.find((scope) => !scope.expensive) ??
      this.scopes[0];
    if (local) await this.toggle(local.variablesReference);
  }

  async toggle(reference: number) {
    if (this.expanded.delete(reference)) {
      this.refresh();
      return;
    }
    this.expanded.add(reference);
    if (this.variables.has(reference) || this.loading.has(reference)) return this.refresh();
    const rev = this.revision;
    this.error = "";
    this.loading.add(reference);
    this.refresh();
    try {
      const response = await this.peer.request<D.VariablesResponse["body"]>("variables", {
        variablesReference: reference,
        start: 0,
        count: 200,
      });
      if (rev !== this.revision) return;
      this.variables.set(reference, response.variables.slice(0, 200));
    } catch (error) {
      if (rev !== this.revision) return;
      if (this.expanded.delete(reference)) this.error = String(error);
    }
    this.loading.delete(reference);
    this.refresh();
  }

  async evaluate(expression: string, context: "watch" | "repl") {
    const result = await this.peer.request<D.EvaluateResponse["body"]>("evaluate", {
      expression,
      context,
      frameId: this.frame?.id,
    });
    return {
      name: expression,
      value: result.result,
      variablesReference: result.variablesReference,
      type: result.type,
    };
  }

  async watch() {
    const rev = this.revision;
    const names = this.expressions();
    const values = await Promise.all(
      names.map((name) =>
        this.evaluate(name, "watch").catch((e) => ({ name, value: String(e), variablesReference: 0 })),
      ),
    );
    if (this.revision === rev && names === this.expressions()) {
      this.watched = values;
      this.refresh();
    }
  }

  clear() {
    this.revision++;
  }
}
