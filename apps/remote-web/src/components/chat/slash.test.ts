import { expect, test } from "vitest";
import { matchSlashCommands, slashFilter } from "./slash";
test("namespaced and project commands accept arguments without reopening the menu", () => {
  expect(slashFilter("/prompts:review_2")).toBe("prompts:review_2");
  expect(slashFilter("/review ")).toBeNull();
  expect(slashFilter("/review file")).toBeNull();
  expect(slashFilter("/")).toBe("");
});

test("a local slash shortcut wins over the same terminal command and name prefixes beat descriptions", () => {
  const commands = [
    { label: "/help", detail: "Check status" },
    { label: "/restart", detail: "Restart" },
    { label: "/status", detail: "会话状态" },
    { label: "/status", detail: "Terminal" },
    { label: "/start", detail: "Start" },
  ];
  expect(matchSlashCommands(commands, slashFilter("/STA"))).toEqual([
    commands[2],
    commands[4],
    commands[1],
    commands[0],
  ]);
  expect(matchSlashCommands(commands, "状态")).toEqual([commands[2]]);
  expect(matchSlashCommands(commands, null)).toEqual([]);
});
