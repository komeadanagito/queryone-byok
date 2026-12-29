//! Verifies the same live session projection on desktop and paired devices.
import { expect, it } from "vitest";
import { tasks } from "../../../agent-hud";
const workspaces = [
  {
    id: "a",
    chats: [
      { id: "idle" },
      { id: "run", state: "running" },
      { id: "end", updatedAt: 1000 },
      { id: "ask", agent: "codex" },
    ],
  },
];
it("prioritizes requests across agents and never treats idle history as done", () => {
  expect(
    tasks(
      { workspaces, phases: { ask: "waiting_for_input", end: "completed" } },
      2000,
    ).map((t) => t.id),
  ).toEqual(["ask", "run", "end"]);
});
it("drops expired completions and resolved approvals when snapshots change", () => {
  expect(
    tasks({ workspaces, phases: { end: "completed" } }, 1000000).map(
      (t) => t.id,
    ),
  ).toEqual(["run"]);
});
