//! Verifies source presentation and prevents stale Git replies from crossing projects.
import { expect, it, vi } from "vitest";
import { EditorState } from "@codemirror/state";
import { indentMore } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { CompletionContext, type CompletionSource } from "@codemirror/autocomplete";
import { language } from "../IdeFile";
import { parser } from "../ideSyntax";
import { changeBlocks, changedLines, projectPath } from "./changes";
import { createDraft } from "./Editor";
import { useRemoteStore } from "~/transport/store";
import type { CommandReply } from "~/lib/protocol";

vi.mock("~/lib/theme", () => ({ readStoredTheme: () => "auto", applyThemeToDom: () => "light" }));

it.each([
  ["new.js", "", "    "],
  ["src/app.ts", "const value =\n  42;", "    "],
  ["main.py", "# title\n # comment", "    "],
  ["config.json", "{\n        \"value\": 1\n}", "    "],
  ["src/main.go", "package main\n\t\twork()", "\t"],
  ["build/Makefile", "build:", "\t"],
])("adds one four-column indent in %s without rewriting the other lines", (path, text, unit) => {
  const { state } = createDraft("/project", path, text, () => {}, [], true, true);
  let edited = state;
  indentMore({ state, dispatch: (tr) => (edited = tr.state) });
  expect(edited.doc.toString()).toBe(unit + text);
  expect(edited.tabSize).toBe(4);
});

it("highlights new and replaced lines without counting diff headers, context or removed lines", () => {
  const patch = [
    "diff --git a/file b/file",
    "--- a/file",
    "+++ b/file",
    "@@ -1,3 +1,4 @@",
    " same",
    "-before",
    "+after",
    " context",
    "+new",
    "@@ -18,2 +19,1 @@",
    "-gone",
    " last",
  ].join("\n");
  expect(changedLines(patch)).toEqual([
    { line: 2, kind: "modified" },
    { line: 4, kind: "added" },
    { line: 19, kind: "removed" },
  ]);
});

it("opens Git paths inside a nested workspace without mixing in its siblings", () => {
  expect(projectPath("E:\\repo\\app", "E:/repo", "app/src/main.py")).toBe("src/main.py");
  expect(projectPath("e:\\Repo\\app", "E:/repo", "app/src/Main.py")).toBe("src/Main.py");
  expect(projectPath("/repo/app", "/repo", "other/a.py")).toBeNull();
  expect(projectPath("/repo", "/repo", "a.py")).toBe("a.py");
});

it("renders one scrollbar mark for each continuous block of changed lines", () => {
  const changes = changedLines("@@ -1,1 +1,6 @@\n+a\n+b\n+c\n context\n+d\n+e\n");
  expect(changeBlocks(changes)).toEqual([
    { line: 1, kind: "added", count: 3 },
    { line: 5, kind: "added", count: 2 },
  ]);
});

it("highlights Dockerfiles, project configuration and Python code by file type", async () => {
  for (const [file, name, doc] of [
    ["docker/Dockerfile", "Dockerfile", "FROM rust:1-bookworm AS workspace"],
    ["Dockerfile.dev", "Dockerfile", "RUN cargo build"],
    ["build.sh", "Shell", "echo hello"],
    ["Cargo.toml", "TOML", "[package]\nname = 'test'"],
    [".github/jobs.yml", "YAML", "name: build"],
    ["index.py", "Python", "print('Hello')"],
    ["types.pyi", "Python", "def hello() -> str: ..."],
    ["main.cpp", "C++", "int main() {}"],
    ["mod.c", "C", "int x = 0;"],
    ["lib.cjs", "JavaScript", "const f = 0;"],
    ["lib.mts", "TypeScript", "const f: string = '';"],
    ["Cargo.lock", "TOML", "version = 4"],
  ] as const) {
    expect(language(file)).toBe(name);
    const state = EditorState.create({ doc, extensions: [await parser(file)] });
    expect(syntaxTree(state).topNode.firstChild, file).not.toBeNull();
  }
});

it("Cargo keys are scoped to their own table and never suggested in strings, comments or unrelated TOML", async () => {
  const labels = async (snippet: string, path = "nested/Cargo.toml") => {
    const pos = snippet.indexOf("|");
    const state = EditorState.create({ doc: snippet.replace("|", ""), extensions: [await parser(path)] });
    const context = new CompletionContext(state, pos, true);
    const results = await Promise.all(
      state.languageDataAt<CompletionSource>("autocomplete", pos).map((source) => source(context)),
    );
    return results.flatMap((r) => r?.options.map((item) => item.label) ?? []);
  };
  expect(await labels("[workspace]\nm|")).toContain("members");
  expect(await labels("[package]\nna|")).toContain("name");
  expect(await labels("[profile.dev]\nstrip = false\n[profile.release]\ns|")).toContain("strip");
  expect(await labels("[profile.dev]\ns|\nstrip = false")).not.toContain("strip");
  for (const source of [
    '[package]\nname = "a|"',
    "[profile.dev]\n# s|",
    "[workspace]\nmembers = [\n  s|\n]",
    "[profile.dev]\ndebug = 1\nfoo = '''\ns|\n'''",
  ])
    expect(await labels(source)).toEqual([]);
  expect(await labels("[profile.dev]\ns|", "prefs.toml")).toEqual([]);
});

it("a late diff cannot replace the preview of another project or file", async () => {
  const store = useRemoteStore;
  const before = store.getState();
  try {
    let reply!: (r: CommandReply) => void;
    store.setState({
      place: { kind: "session", session: "a", workspace: "/alpha" },
      sendCommand: () =>
        new Promise((resolve) => {
          reply = resolve;
        }),
    });
    for (const next of [
      { gitDiffPath: "different.rs" },
      { place: { kind: "session" as const, session: "b", workspace: "/beta" } },
    ]) {
      const pending = store.getState().loadGitDiff("index.rs");
      store.setState({ ...next, gitDiffText: "current" });
      reply({ type: "git_diff", path: "index.rs", diff: "stale" });
      await pending;
      expect(store.getState().gitDiffText).toBe("current");
    }
  } finally {
    store.setState(before, true);
  }
});

it("commit sends exactly the checked files and never falls back to all changes", async () => {
  const store = useRemoteStore;
  const before = store.getState();
  const sendCommand = vi.fn(async () => ({ type: "git_commit" as const, hash: "abc123" }));
  try {
    store.setState({ sendCommand, toast: vi.fn(), refreshGit: vi.fn() });
    expect(await store.getState().commitGit("change", false, [])).toBe(false);
    expect(sendCommand).not.toHaveBeenCalled();
    await store.getState().commitGit("change", false, ["checked.rs"]);
    expect(sendCommand).toHaveBeenCalledWith({
      type: "git_commit",
      message: "change",
      push: false,
      paths: ["checked.rs"],
    });
  } finally {
    store.setState(before, true);
  }
});

it("switching project stops the old project's loading indicators immediately", () => {
  const before = useRemoteStore.getState();
  try {
    useRemoteStore.setState({
      place: { kind: "session", session: "old", workspace: "/old" },
      loadingGit: true,
      loadingDiff: true,
      gitDiffText: "old diff",
      gitDiffTruncated: true,
    });
    useRemoteStore.getState().startDraft("/new");
    expect(useRemoteStore.getState()).toMatchObject({
      loadingGit: false,
      loadingDiff: false,
      gitDiffText: "",
      gitDiffTruncated: false,
    });
  } finally {
    useRemoteStore.setState(before, true);
  }
});

it("a failed push still refreshes the local commit and tells the user what remains", async () => {
  const before = useRemoteStore.getState();
  const toast = vi.fn();
  const refreshGit = vi.fn();
  try {
    useRemoteStore.setState({
      locale: "zh",
      toast,
      refreshGit,
      sendCommand: async () => ({ type: "git_commit", hash: "abc123", pushed: false }),
    });
    expect(await useRemoteStore.getState().commitGit("change", true, ["chosen.rs"])).toBe(true);
    expect(refreshGit).toHaveBeenCalledOnce();
    expect(toast).toHaveBeenCalledWith(expect.stringMatching(/abc123.*推送失败/), "error");
  } finally {
    useRemoteStore.setState(before, true);
  }
});
