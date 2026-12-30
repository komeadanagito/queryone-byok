//! Owns one debug lifecycle from build through adapter launch, suspension and teardown.
import type { DebugProtocol as D } from "@vscode/debugprotocol";
import { launch, type Process } from "../project/native";
import type { Location } from "../project/positions";
import type { Profile, Program } from "../run/profiles";
import { appendLog, commandLine } from "../run/log";
import { Peer } from "./peer";
import { absolute, binary, build, launchArguments } from "./targets";
import { Inspection } from "./inspection";
import { replacePath } from "../entryPaths";

type Phase = "idle" | "building" | "starting" | "running" | "paused" | "finished" | "failed";
type Breakpoints = Record<string, number[]>;
type Binding = { peer: Peer; path: string; line: number; point: D.Breakpoint };

export class DebugSession {
  state: Phase = "idle";
  inspection?: Inspection;
  profile?: Profile;
  log = "";
  error = "";
  failure?: "save" | "build" | "adapter" | "program";
  exitCode?: number;
  breakpoints: Breakpoints = {};
  bindings: Binding[] = [];
  watches: string[] = [];
  private process?: Process;
  private peers: Peer[] = [];
  private configured = new Set<Peer>();
  private revision = 0;
  private stopping = false;
  private thread = 1;
  private current?: Peer;
  private cancelBuild?: () => void;
  private storage: string;

  constructor(
    readonly root: string,
    private refresh: () => void,
    private go: (location: Location) => void,
  ) {
    this.storage = "ide.debug:" + root;
    try {
      const data = JSON.parse(localStorage.getItem(this.storage) ?? "null");
      if (data?.breakpoints && typeof data.breakpoints === "object") this.breakpoints = data.breakpoints;
      if (Array.isArray(data?.watches)) this.watches = data.watches;
    } catch {
      /* Debugging also works in an ephemeral webview. */
    }
  }
  get busy() {
    return !["idle", "failed", "finished"].includes(this.state);
  }
  private remember() {
    try {
      localStorage.setItem(
        this.storage,
        JSON.stringify({ breakpoints: this.breakpoints, watches: this.watches }),
      );
    } catch {
      /* Saving layout metadata must not interrupt a paused program. */
    }
  }
  private change(state: Phase) {
    this.state = state;
    this.refresh();
  }
  private logText(text: string) {
    this.log = appendLog(this.log, text);
    this.refresh();
  }
  private fail(reason: unknown) {
    this.failure ??= "adapter";
    this.error = String(reason);
    this.release();
    this.change("failed");
  }
  private report = (e: unknown) => {
    if (this.busy) this.logText(String(e) + "\n");
  };

  setLines(path: string, lines: number[]) {
    this.breakpoints = { ...this.breakpoints, [path]: [...new Set(lines)].sort((a, b) => a - b) };
    if (!lines.length) delete this.breakpoints[path];
    this.remember();
    for (const peer of this.configured) void this.sendLines(peer, path).catch(this.report);
    this.refresh();
  }
  move(from: string, to: string) {
    for (const [file, lines] of Object.entries(this.breakpoints)) {
      const next = replacePath(file, from, to);
      if (next === file) continue;
      this.setLines(file, []);
      if (next) this.setLines(next, lines);
    }
  }
  toggle(path: string, line: number) {
    const current = this.breakpoints[path] ?? [];
    this.setLines(path, current.includes(line) ? current.filter((n) => n !== line) : [...current, line]);
  }
  watch(names: string[]) {
    this.watches = [...new Set(names.map((s) => s.trim()).filter(Boolean))];
    this.remember();
    void this.inspection?.watch();
    this.refresh();
  }
  private async sendLines(peer: Peer, path: string) {
    const snapshot = this.breakpoints[path];
    const lines = snapshot ?? [];
    const response = await peer.request<D.SetBreakpointsResponse["body"]>("setBreakpoints", {
      source: { path: absolute(this.root, path), name: path.split("/").pop() },
      lines,
      breakpoints: lines.map((line) => ({ line })),
      sourceModified: false,
    });
    if (!this.configured.has(peer) || this.breakpoints[path] !== snapshot) return;
    // Adapters may provision a breakpoint before the source or its source map has loaded.
    this.bindings = this.bindings.filter((item) => item.peer !== peer || item.path !== path);
    for (const [i, point] of (response?.breakpoints ?? []).entries()) {
      if (lines[i]) this.bindings.push({ peer, path, line: lines[i], point });
    }
    this.refresh();
  }

  async start(profile: Profile, save: () => Promise<boolean>, zh: boolean) {
    if (this.busy) return;
    const rev = ++this.revision;
    this.profile = profile;
    this.stopping = false;
    this.log = "";
    this.error = "";
    this.failure = undefined;
    this.exitCode = undefined;
    this.change("starting");
    try {
      const ok = await save();
      if (rev !== this.revision) return;
      if (!ok) {
        this.failure = "save";
        throw new Error(zh ? "保存失败，调试已取消" : "Debugging cancelled because saving failed.");
      }
      const compile = build(profile);
      let executable: string | undefined;
      if (compile) {
        this.change("building");
        this.failure = "build";
        this.logText(commandLine(compile));
        const result = await this.compile(compile);
        if (rev !== this.revision) return;
        if (compile.program === "cargo") executable = binary(result);
        this.failure = undefined;
      }
      this.change("starting");
      this.logText(commandLine(profile));
      const job = launch(
        this.root,
        { type: "debug", adapter: profile.adapter, cwd: profile.cwd },
        (event) => {
          if (this.revision !== rev) return;
          if (event.type === "message") {
            const peer = this.peers[event.session ?? 0];
            if (!peer) return;
            try {
              void peer.accept(JSON.parse(event.data)).catch(this.report);
            } catch (error) {
              this.fail(error);
            }
          } else if (event.type === "stderr") this.logText(event.text);
          else if (event.type === "exit" && this.busy) {
            if (event.code === 0 && this.state !== "starting") this.finish();
            else this.fail(event.text || this.log.trim() || "Debug adapter exited (" + event.code + ")");
          }
        },
      );
      this.process = job;
      await job.ready;
      if (rev !== this.revision) return;
      await this.connect("launch", launchArguments(this.root, profile, executable));
    } catch (e) {
      if (rev === this.revision) this.fail(e);
    }
  }

  private compile({ program, args, cwd }: Program) {
    return new Promise<string>((resolve, reject) => {
      let output = "";
      this.cancelBuild = () => reject(new Error("Stopped"));
      this.logText("› " + [program, ...args].join(" ") + "\n");
      const job = launch(this.root, { type: "run", program, args, cwd }, (event) => {
        if (this.process !== job) return;
        if (event.type === "exit") {
          this.process = undefined;
          this.cancelBuild = undefined;
          if (event.code === 0) resolve(output);
          else reject(new Error(program + " · " + event.code));
        } else if (event.type === "stderr") this.logText(event.text);
        else if (event.type === "stdout") {
          if (program === "cargo") output = (output + event.text).slice(-2_000_000);
          else this.logText(event.text);
        }
      });
      this.process = job;
      void job.ready.catch(reject);
    });
  }

  private async connect(command: string, configuration: unknown) {
    const index = this.peers.length;
    const process = this.process!;
    const live = () => this.process === process;
    const peer = new Peer(
      index,
      (message) => process.write(JSON.stringify(message), index),
      (event) => {
        if (live())
          void this.onEvent(peer, event).catch((e) => {
            if (live()) this.fail(e);
          });
      },
      async (child) => {
        if (this.profile?.adapter !== "node" || !child.configuration?.__pendingTargetId)
          throw new Error("Unknown debug target");
        await this.connect(child.request, child.configuration);
      },
    );
    this.peers.push(peer);
    const adapterID = this.profile?.adapter === "node" ? "pwa-node" : this.profile?.adapter;
    await peer.request("initialize", {
      adapterID,
      clientID: "queryone",
      clientName: "QueryOne",
      pathFormat: "path",
      linesStartAt1: true,
      columnsStartAt1: true,
      supportsVariableType: true,
      supportsVariablePaging: true,
      supportsRunInTerminalRequest: false,
      supportsStartDebuggingRequest: true,
      supportsProgressReporting: false,
    });
    if (!live()) return;
    void peer.request(command, configuration, 120000).catch((e) => {
      if (live()) {
        this.failure = "program";
        this.fail(e);
      }
    });
  }

  private async onEvent(peer: Peer, event: D.Event) {
    switch (event.event) {
      case "initialized": {
        // Node can announce the same target twice. A second configuration can discard pending IDs.
        if (this.configured.has(peer)) break;
        this.configured.add(peer);
        await Promise.all(Object.keys(this.breakpoints).map((path) => this.sendLines(peer, path)));
        await peer.request("configurationDone");
        if (!this.configured.has(peer)) return;
        // The Node launcher creates a child for the program and more children for loader workers.
        if (!this.current || (this.current.id === 0 && !this.inspection)) this.current = peer;
        if (this.state === "starting") this.change("running");
        break;
      }
      case "thread":
        if (event.body.reason === "started" && peer === this.current && !this.inspection)
          this.thread = event.body.threadId;
        break;
      case "breakpoint": {
        const { breakpoint, reason } = event.body as D.BreakpointEvent["body"];
        if (breakpoint.id == null) break;
        this.bindings = this.bindings.map((item) =>
          item.peer === peer && item.point.id === breakpoint.id
            ? { ...item, point: reason === "removed" ? { ...breakpoint, verified: false } : breakpoint }
            : item,
        );
        this.refresh();
        break;
      }
      case "output":
        if (event.body.category !== "telemetry") this.logText(event.body.output);
        break;
      case "stopped": {
        // A hit can precede source-map resolution and the corresponding breakpoint change.
        const { hitBreakpointIds } = event.body as D.StoppedEvent["body"];
        if (hitBreakpointIds?.length)
          this.bindings = this.bindings.map((item) =>
            item.peer === peer && item.point.id != null && hitBreakpointIds.includes(item.point.id)
              ? { ...item, point: { ...item.point, verified: true, message: undefined } }
              : item,
          );
        this.current = peer;
        this.thread = event.body.threadId ?? this.thread;
        this.inspection?.clear();
        const pause = new Inspection(peer, this.thread, this.root, this.refresh, this.go, () => this.watches);
        this.inspection = pause;
        if (event.body.text) this.logText(event.body.text + "\n");
        this.change("paused");
        try {
          await pause.load();
        } catch (e) {
          if (this.inspection === pause) this.report(e);
        }
        break;
      }
      case "continued": {
        const pause = this.inspection;
        if (
          pause?.peer === peer &&
          (event.body.allThreadsContinued !== false || event.body.threadId === pause.thread)
        )
          this.resume();
        break;
      }
      case "exited":
        this.exitCode = event.body.exitCode;
        break;
      case "terminated":
        if (peer.id === 0) this.finish();
        else {
          this.configured.delete(peer);
          this.bindings = this.bindings.filter((item) => item.peer !== peer);
          this.refresh();
        }
        break;
    }
  }

  private resume() {
    this.inspection?.clear();
    this.inspection = undefined;
    this.change("running");
  }
  async control(action: "pause" | "continue" | "next" | "stepIn" | "stepOut") {
    const paused = this.inspection;
    const peer = paused?.peer ?? this.current;
    if (!peer) return;
    const revision = this.revision;
    try {
      if (action === "pause") {
        const result = await peer.request<D.ThreadsResponse["body"]>("threads");
        if (revision !== this.revision || this.inspection || this.current !== peer) return;
        this.thread = result.threads[0]?.id ?? this.thread;
      }
      await peer.request(action, { threadId: paused?.thread ?? this.thread });
      if (action !== "pause" && this.inspection === paused && this.busy) this.resume();
    } catch (e) {
      if (revision === this.revision) this.report(e);
    }
  }
  async evaluate(expression: string) {
    const paused = this.inspection;
    if (!paused || !expression.trim()) return;
    this.logText("> " + expression + "\n");
    try {
      const result = await paused.evaluate(expression, "repl");
      if (this.inspection === paused) {
        this.logText(result.value + "\n");
        if (paused.frame) await paused.select(paused.frame);
      }
    } catch (e) {
      this.report(e);
    }
  }

  private release() {
    this.revision++;
    this.inspection?.clear();
    this.inspection = undefined;
    this.current = undefined;
    this.configured.clear();
    this.bindings = [];
    for (const peer of this.peers) peer.close();
    this.peers = [];
    this.cancelBuild?.();
    this.cancelBuild = undefined;
    this.process?.dispose();
    this.process = undefined;
  }
  async stop() {
    if (!this.busy) return;
    this.stopping = true;
    const rev = this.revision;
    await Promise.all(
      this.peers.map((peer) => peer.request("disconnect", { terminateDebuggee: true }, 1000).catch(() => {})),
    );
    if (rev === this.revision) this.finish();
  }
  private finish() {
    this.release();
    if (!this.stopping && this.exitCode != null && this.exitCode !== 0) {
      this.failure = "program";
      this.change("failed");
    } else this.change("finished");
  }
  dispose() {
    this.release();
    this.state = "idle";
  }
}
