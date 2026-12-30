//! Exercises debugger controls while Node's runtime and worker threads report independent events.
import { afterEach, expect, it, vi } from "vitest";
import type { DebugProtocol as D } from "@vscode/debugprotocol";
import { DebugSession } from "./session";

afterEach(() => vi.unstubAllGlobals());

async function pausedNode(withBreakpoint = false) {
  const session = new DebugSession(
    "/root",
    () => {},
    () => {},
  );
  const frameElement = new EventTarget();
  const sent: { session: number; message: D.Request }[] = [];
  let push!: (event: unknown) => void;
  let seq = 0;
  const emit = (id: number, message: object) =>
    push({ type: "message", session: id, data: JSON.stringify({ seq: ++seq, ...message }) });
  frameElement.addEventListener("workspace-tool", (event) => {
    event.preventDefault();
    const { value } = (event as CustomEvent).detail;
    const { request } = value;
    if (request.type === "debug") push = value.emit;
    if (request.type === "write") {
      const message = JSON.parse(request.data);
      if (message.type === "request") {
        sent.push({ session: request.session, message });
        const body =
          message.command === "setBreakpoints"
            ? { breakpoints: [{ id: 7, verified: false }] }
            : message.command === "stackTrace"
              ? { stackFrames: [] }
              : {};
        emit(request.session, {
          type: "response",
          request_seq: message.seq,
          command: message.command,
          success: true,
          body,
        });
      }
    }
    value.resolve();
  });
  vi.stubGlobal("window", { frameElement });
  await session.start(
    { name: "server", kind: "run", adapter: "node", program: "node", args: ["server.ts"] },
    async () => true,
    true,
  );
  const event = (id: number, event: string, body: object = {}) => emit(id, { type: "event", event, body });
  const child = async (parent: number) => {
    emit(parent, {
      type: "request",
      command: "startDebugging",
      arguments: { request: "launch", configuration: { __pendingTargetId: "worker" } },
    });
    await vi.waitFor(() =>
      expect(sent.some((s) => s.session === parent + 1 && s.message.command === "launch")).toBe(true),
    );
    event(parent + 1, "initialized");
    await vi.waitFor(() =>
      expect(sent.some((s) => s.session === parent + 1 && s.message.command === "configurationDone")).toBe(
        true,
      ),
    );
  };
  if (withBreakpoint) session.setLines("score.ts", [14]);
  await child(0);
  event(1, "stopped", { reason: "breakpoint", threadId: 0, hitBreakpointIds: withBreakpoint ? [7] : [] });
  expect(session.state).toBe("paused");
  return { session, event, child, sent };
}

it("a second initialized event for the same Node runtime cannot replace its active breakpoints", async () => {
  const { session, event, sent } = await pausedNode(true);
  event(1, "initialized");
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(sent.filter((s) => s.session === 1 && s.message.command === "setBreakpoints")).toHaveLength(1);
  session.dispose();
});

it("a hit verifies a pending breakpoint immediately and only in the runtime that reported it", async () => {
  const { session, child, event } = await pausedNode(true);
  await child(1);
  expect(session.bindings.map((b) => [b.peer.id, b.point.verified])).toEqual([
    [1, true],
    [2, false],
  ]);
  event(1, "breakpoint", { reason: "removed", breakpoint: { id: 7, verified: false } });
  expect(session.bindings.every((b) => !b.point.verified)).toBe(true);
  session.dispose();
  expect(session.bindings).toHaveLength(0);
});

it("a loader worker starting while TypeScript is paused cannot take the next step from the source thread", async () => {
  const { session, event, child, sent } = await pausedNode();
  await child(1);
  event(2, "thread", { reason: "started", threadId: 7 });
  await session.control("next");
  expect(sent.at(-1)).toMatchObject({ session: 1, message: { command: "next", arguments: { threadId: 0 } } });
  session.dispose();
});

it("continuing only another thread leaves the inspected frame in place", async () => {
  const { session, event } = await pausedNode();
  event(1, "continued", { threadId: 3, allThreadsContinued: false });
  expect(session.state).toBe("paused");
  event(1, "continued", { threadId: 3, allThreadsContinued: true });
  expect(session.state).toBe("running");
  session.dispose();
});
