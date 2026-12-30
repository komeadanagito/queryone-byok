//! Serializes save, optional compilation and execution in a project-owned console.
import { launch, type Process } from "../project/native";
import { appendLog, commandLine } from "./log";
import type { Profile, Program } from "./profiles";

export type Status =
  "idle" | "saving" | "building" | "running" | "stopping" | "passed" | "failed" | "stopped";

export class Task {
  state: Status = "idle";
  code: number | null = null;
  profile?: Profile;
  log = "";
  error = "";
  private current?: Process;
  private revision = 0;

  constructor(
    readonly root: string,
    private refresh: () => void,
  ) {}

  get busy() {
    return ["saving", "building", "running", "stopping"].includes(this.state);
  }

  private change(state: Status) {
    this.state = state;
    this.refresh();
  }

  async start(profile: Profile, save: () => Promise<boolean>) {
    if (this.busy) return;
    const revision = ++this.revision;
    this.profile = profile;
    this.log = "";
    this.code = null;
    this.error = "";
    this.change("saving");
    try {
      const ok = await save();
      if (revision !== this.revision) return;
      if (!ok) {
        this.error = "save";
        this.change("failed");
        return;
      }
      this.spawn(profile.build ?? profile, profile.build ? profile : undefined);
    } catch (error) {
      if (revision === this.revision) this.fail(error);
    }
  }

  private append(text: string) {
    this.log = appendLog(this.log, text);
    this.refresh();
  }
  private fail(error: unknown) {
    this.current = undefined;
    this.error = String(error);
    this.change("failed");
  }
  private spawn(command: Program, then?: Profile) {
    const { program, args, cwd } = command;
    this.change(then ? "building" : "running");
    this.append((this.log ? "\n" : "") + commandLine(command));
    const job = launch(this.root, { type: "run", program, args, cwd }, (event) => {
      if (this.current !== job) return;
      if (event.type === "exit") {
        this.current = undefined;
        this.code = event.code;
        if (event.stopped || this.state === "stopping") this.change("stopped");
        else if (event.code !== 0) this.fail(event.text ?? "");
        else if (then) this.spawn(then);
        else this.change("passed");
      } else if (event.type === "stderr" || event.type === "stdout") this.append(event.text);
    });
    this.current = job;
    void job.ready.catch((e) => {
      if (this.current === job) this.fail(e);
    });
  }

  async stop() {
    if (!this.busy) return;
    this.revision++;
    const job = this.current;
    if (!job) {
      this.change("stopped");
      return;
    }
    this.change("stopping");
    try {
      await job.stop();
    } catch (e) {
      if (this.current === job) {
        job.dispose();
        this.fail(e);
      }
    }
  }
  input(text: string) {
    this.append(text + "\n");
    void this.current?.write(text + "\n").catch((e) => this.append(String(e) + "\n"));
  }
  clear() {
    this.log = "";
    this.refresh();
  }
  dispose() {
    this.revision++;
    this.current?.dispose();
    this.current = undefined;
    this.state = "idle";
  }
}
