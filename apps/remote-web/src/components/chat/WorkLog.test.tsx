//! Checks the tool marks and visible summaries a user can scan before opening the work log.
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { TranscriptRow } from "~/lib/protocol";
import { useRemoteStore } from "~/transport/store";
import { WorkLogGroup } from "./WorkLog";

vi.mock("~/lib/theme", () => ({ readStoredTheme: () => "auto", applyThemeToDom: () => "light" }));

function summary(rows: TranscriptRow[], locale: "en" | "zh" = "en") {
  const store = useRemoteStore.getInitialState();
  const previous = store.locale;
  store.locale = locale;
  try {
    return renderToStaticMarkup(<WorkLogGroup rows={rows} onPreviewFile={() => {}} />);
  } finally {
    store.locale = previous;
  }
}

it("distinguishes MCP from commands, including a server whose tool is named Run", () => {
  const html = summary([
    { key: "m", kind: "tool", tool: { kind: "mcp", title: "Run", detail: "docs", output: "folded result" } },
    { key: "s", kind: "tool", tool: { kind: "run", title: "Run", command: "git status" } },
  ]);
  expect(html).toContain('aria-label="MCP"');
  expect(html).toContain('aria-label="Terminal"');
  expect(html).toContain("git status");
  expect(html).not.toContain("folded result");
  expect(html).not.toContain("Worked for");
});

it.each([
  ["tool", "mcp__search__query", "MCP"],
  ["tool", "WebFetch", "Web"],
  ["tool", "Subagent", "Subagent"],
  ["tool", "Plan", "Plan"],
  ["tool", "browser_click", "Browser"],
  ["tool", "ComputerUse", "Browser"],
  ["tool", "ReadLints", "Diagnostics"],
  ["tool", "GenerateImage", "Image"],
  ["tool", "Git PR", "Git"],
  ["tool", "Skill", "Skill"],
  ["tool", "apply_patch", "Edit file"],
  ["tool", "ReadTodos", "Plan"],
  ["tool", "write_stdin", "Terminal"],
  ["tool", "navigate_page", "Browser"],
  ["tool", "AskUserQuestion", "Question"],
  ["tool", "mcp__docs__browser_click", "MCP"],
  ["tool", "Unrecognized", "Tool"],
  ["search", "Grep", "Search"],
  ["search", "List", "List files"],
  ["search", "WebSearch", "Web"],
  ["read", "README.md", "Read file"],
  ["edit", "src/main.ts", "Edit file"],
])("gives %s %s a distinct, named symbol", (kind, title, label) => {
  expect(summary([{ key: "tool", kind: "tool", tool: { kind, title } }])).toContain('aria-label="' + label + '"');
});

it("shows real turn duration separately from thinking time and makes failures visible when folded", () => {
  const html = summary([
    { key: "t", kind: "thinking", seconds: 2, text: "folded" },
    { key: "r", kind: "tool", status: "error", workSeconds: 57, tool: { kind: "run", command: "npm test" } },
  ]);
  expect(html).toContain("Worked for 57s");
  expect(html).toContain('aria-label="Failed"');
  expect(html).not.toContain("folded");
  expect(summary([{ key: "t", kind: "thinking", seconds: 2 }])).not.toContain("Worked for");
});

it("shows the MCP server and tool once in the compact Chinese summary", () => {
  const html = summary([{ key: "m", kind: "tool", tool: { kind: "mcp", title: "lookup", detail: "docs" } }], "zh");
  expect(html).toContain("docs");
  expect(html).toContain("lookup");
  expect(html).toContain("1 个执行步骤");
});

it("keeps the command visible instead of the Windows shell path in a narrow folded step", () => {
  const command = '"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "npm test"';
  const html = summary([{ key: "run", kind: "tool", tool: { kind: "run", title: "Run", command } }]);
  expect(html).toContain("npm test");
  expect(html).not.toContain("WindowsPowerShell");
});

it("shows the actual command ahead of a PowerShell encoding prelude in a compact card", () => {
  const command = "powershell.exe -Command '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\r\nnode temp/render.mjs'";
  const html = summary([{ key: "run", kind: "tool", tool: { kind: "run", title: "Run", command } }]);
  expect(html).toContain("node temp/render.mjs");
  expect(html).not.toContain("OutputEncoding");
  const setting = "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8";
  expect(summary([{ key: "one", kind: "tool", tool: { kind: "run", command: setting } }])).toContain(setting);
});

it("recognizes a Grok Build image read without treating an image-named source file as a picture", () => {
  const read = (path: string) => summary([{ key: "read", kind: "tool", tool: { kind: "read", title: "Read", path } }]);
  expect(read("E:\\out\\test.PNG")).toContain('aria-label="Image"');
  expect(read("test.png.ts")).toContain('aria-label="Read file"');
  const generated = summary([{ key: "g", kind: "tool", tool: { kind: "tool", title: "GenerateImage", path: "E:\\out\\test.PNG" } }]);
  expect(generated).toContain("test.PNG");
  expect(generated).not.toContain("E:\\out");
});

it("identifies a file named mcp.json by the recorded operation, even next to an MCP call", () => {
  const html = summary([
    { key: "a", kind: "tool", tool: { kind: "read", title: "mcp.json" } },
    { key: "b", kind: "tool", tool: { kind: "edit", title: "mcp.json" } },
    { key: "c", kind: "tool", tool: { kind: "mcp", title: "read", detail: "fs" } },
  ]);
  for (const name of ["Read file", "Edit file", "MCP"]) expect(html).toContain('aria-label="' + name + '"');
});

it("keeps the MCP mark among the last four types even after several other tools", () => {
  const html = summary(["mcp", "search", "read", "edit", "run", "web"].map(kind => ({
    key: kind, kind: "tool", tool: { kind },
  })));
  expect(html).toContain('aria-label="MCP"');
  expect(html.match(/role="img"/g)).toHaveLength(4);
});

it("puts the active tool's icon next to its name even when another tool has failed", () => {
  const html = summary([
    {key: "one", kind:"tool", status:"loading", tool: {kind:"mcp",title:"lookup", detail:"docs"}},
    {key: "two", kind:"tool", status:"error", tool: {kind:"run",command:"exit 1"}},
  ]);
  expect(html).toContain('aria-label="Failed"');
  expect(html).toContain('aria-label="Running"');
  expect(html).toContain("docs · lookup");
  expect(html.indexOf('aria-label="Terminal"')).toBeLessThan(html.indexOf('aria-label="MCP"'));
});
