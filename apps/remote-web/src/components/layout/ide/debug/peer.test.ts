//! Exercises DAP request ownership, child sessions and teardown.
import { it, expect } from "vitest";
import type { DebugProtocol as D } from "@vscode/debugprotocol";
import { Peer } from "./peer";
import { Inspection } from "./inspection";
import { DebugSession } from "./session";

function paused() {
  const peer = new Peer(
    0,
    async () => {},
    () => {},
    async () => {},
  );
  const inspection = new Inspection(
    peer,
    1,
    "/demo",
    () => {},
    () => {},
    () => [],
  );
  return { peer, inspection };
}

it("continuing while expanding a variable or selecting a stack frame discards late failures", async () => {
  const { peer, inspection } = paused();
  const select = inspection.select({ id: 3, name: "main", line: 2, column: 1 });
  const expand = inspection.toggle(17);
  inspection.clear();
  peer.close();
  await Promise.all([select, expand]);
  expect(inspection.error).toBe("");
});

it("failed variable reads show the cause and can be retried without changing frames", async () => {
  const { peer, inspection } = paused();
  const expand = inspection.toggle(23);
  await peer.accept({
    type: "response",
    seq: 1,
    request_seq: 1,
    command: "variables",
    success: false,
    message: "scope unavailable",
  });
  await expand;
  expect(inspection.error).toContain("scope unavailable");
  expect(inspection.expanded.has(23)).toBe(false);
  const retry = inspection.toggle(23);
  await peer.accept({
    type: "response",
    seq: 2,
    request_seq: 2,
    command: "variables",
    success: true,
    body: { variables: [{ name: "answer", value: "42", variablesReference: 0 }] },
  });
  await retry;
  expect(inspection.variables.get(23)?.[0].value).toBe("42");
  expect(inspection.error).toBe("");
  peer.close();
});

it("matches out-of-order responses and rejects pending requests when a session disappears", async () => {
  const writes: D.ProtocolMessage[] = [];
  const peer = new Peer(
    0,
    async (msg) => {
      writes.push(msg);
    },
    () => {},
    async () => {},
  );
  const first = peer.request("threads");
  const second = peer.request("scopes", { frameId: 3 });
  await peer.accept({
    seq: 20,
    type: "response",
    request_seq: writes[1].seq,
    command: "scopes",
    body: { scopes: [] },
    success: true,
  });
  expect(await second).toEqual({ scopes: [] });
  peer.close();
  await expect(first).rejects.toThrow(/closed/);
  await expect(peer.request("continue")).rejects.toThrow(/closed/);
});

it("accepts a known child debugger request but rejects arbitrary reverse terminal requests", async () => {
  const writes: D.ProtocolMessage[] = [];
  let launched = false;
  const peer = new Peer(
    0,
    async (msg) => {
      writes.push(msg);
    },
    () => {},
    async () => {
      launched = true;
    },
  );
  await peer.accept({ seq: 9, type: "request", command: "runInTerminal", arguments: { args: ["echo"] } });
  expect(writes[0]).toMatchObject({ type: "response", request_seq: 9, success: false });
  expect(launched).toBe(false);
  await peer.accept({
    seq: 10,
    type: "request",
    command: "startDebugging",
    arguments: { request: "attach", configuration: { __pendingTargetId: "42" } },
  });
  expect(writes[1]).toMatchObject({ type: "response", request_seq: 10, success: true });
  expect(launched).toBe(true);
});
it("a failed write immediately frees the request and reports its cause", async () => {
  const peer = new Peer(
    0,
    async () => {
      throw new Error("adapter stopped");
    },
    () => {},
    async () => {},
  );
  await expect(peer.request("threads")).rejects.toThrow("adapter stopped");
  peer.close();
});
it("renaming or deleting a folder carries only that folder's breakpoints with it", () => {
  const session = new DebugSession(
    "/root",
    () => {},
    () => {},
  );
  session.toggle("src/a.ts", 5);
  session.toggle("src/b.ts", 7);
  session.toggle("src2/a.ts", 4);
  session.move("src", "lib");
  expect(session.breakpoints).toEqual({ "lib/a.ts": [5], "lib/b.ts": [7], "src2/a.ts": [4] });
  session.move("lib", "");
  expect(session.breakpoints).toEqual({ "src2/a.ts": [4] });
  session.toggle("src2/a.ts", 4);
  expect(session.breakpoints).toEqual({});
});
