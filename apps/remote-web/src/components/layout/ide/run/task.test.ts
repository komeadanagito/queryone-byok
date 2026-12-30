//! Guards execution transitions around failed builds, input and cancellation.
import { vi, expect, it, afterEach } from "vitest";
import { Task } from "./task";
afterEach(() => vi.unstubAllGlobals());
function host() {
  const events: {
    request: { type: string; program: string };
    emit: (e: unknown) => void;
    signal?: AbortSignal;
  }[] = [];
  const frameElement = new EventTarget();
  frameElement.addEventListener("workspace-tool", (e) => {
    e.preventDefault();
    const { value } = (e as CustomEvent).detail;
    events.push(value);
    value.resolve();
  });
  vi.stubGlobal("window", { frameElement });
  return events;
}
const profile = {
  name: "demo",
  program: "demo",
  args: [],
  kind: "run" as const,
  build: { program: "compile", args: [] },
};

it("never runs a stale binary if its build failed or saving was refused", async () => {
  const events = host();
  const task = new Task("root", () => {});
  await task.start(profile, async () => false);
  expect(task.state).toBe("failed");
  expect(events).toHaveLength(0);
  await task.start(profile, async () => true);
  events[0].emit({ type: "exit", code: 2, stopped: false });
  expect(events).toHaveLength(1);
  expect(task.state).toBe("failed");
  expect(task.code).toBe(2);
});
it("clears old logs on rerun and does not start a new task while another one owns the console", async () => {
  const events = host();
  const task = new Task("root", () => {});
  await task.start(profile, async () => true);
  await task.start(profile, async () => true);
  events[0].emit({ type: "stdout", text: "old log" });
  events[0].emit({ type: "exit", code: 0, stopped: false });
  expect(events.map((e) => e.request.program)).toEqual(["compile", "demo"]);
  await task.stop();
  expect(events[2].request.type).toBe("stop");
  events[1].emit({ type: "exit", code: null, stopped: true });
  expect(task.state).toBe("stopped");
  await task.start(profile, async () => true);
  expect(task.log).not.toContain("old log");
  task.dispose();
  expect(events[3].signal?.aborted).toBe(true);
});
it("stopping while files save cannot launch code after the save resolves", async () => {
  const events = host();
  const task = new Task("root", () => {});
  let ready!: (ok: boolean) => void;
  const start = task.start(
    profile,
    () =>
      new Promise((resolve) => {
        ready = resolve;
      }),
  );
  await task.stop();
  ready(true);
  await start;
  expect(events).toHaveLength(0);
  expect(task.state).toBe("stopped");
});
it("long build logs retain the command, first diagnostic and latest failure within the console limit", async () => {
  const events = host();
  const task = new Task("root", () => {});
  await task.start(profile, async () => true);
  events[0].emit({ type: "stdout", text: "source.ts:3\n" + "compiler output\n".repeat(20000) });
  events[0].emit({ type: "stderr", text: "last error" });
  events[0].emit({ type: "exit", code: 1, stopped: false });
  expect(task.log).toContain("› compile\nsource.ts:3");
  expect(task.log.endsWith("last error")).toBe(true);
  expect(task.log.length).toBeLessThanOrEqual(240000);
});
