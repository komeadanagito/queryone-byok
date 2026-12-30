//! Colors and folds TOML tables and provides offline, table-aware key suggestions in Cargo manifests.
import {
  HighlightStyle,
  StreamLanguage,
  foldService,
  syntaxHighlighting,
  syntaxTree,
} from "@codemirror/language";
import type { Diagnostic } from "@codemirror/lint";
import { checkConfig, configLimit } from "./config";
import { toml } from "@codemirror/legacy-modes/mode/toml";
import { EditorState, type Text } from "@codemirror/state";
import type { CompletionContext } from "@codemirror/autocomplete";
import { Tag } from "@lezer/highlight";
import { parse, TomlError } from "smol-toml";

const key = Tag.define();
const flag = Tag.define();
const language = StreamLanguage.define({
  ...toml,
  token(stream, state) {
    const token = toml.token(stream, state);
    if (token === "property" || (token === "atom" && stream.current().startsWith("["))) return "tomlKey";
    return token === "atom" ? "tomlLiteral" : token;
  },
  tokenTable: { tomlKey: key, tomlLiteral: flag },
});
const colors = syntaxHighlighting(
  HighlightStyle.define([
    { tag: key, color: "light-dark(#0033b3,#56a8f5)" },
    { tag: flag, color: "light-dark(#08090c,#cf8e6d)", fontStyle: "italic" },
  ]),
);

const table = /^\s*\[\[?([^\]]+)\]\]?\s*(?:#.*)?$/;
const folds = foldService.of((state, start, end) => {
  const first = state.doc.lineAt(start);
  if (!table.test(first.text) && !/=\s*\[\s*(?:#.*)?$/.test(first.text)) return null;
  const token = syntaxTree(state).resolveInner(start + first.text.search(/\S/), 1);
  if (token.name !== "tomlKey") return null;
  const array = !table.test(first.text);
  let to = end;
  for (let i = first.number + 1; i <= state.doc.lines; i++) {
    const next = state.doc.line(i);
    if (table.test(next.text)) break;
    if (next.text.trim()) to = next.to;
    if (array && /^\s*\]/.test(next.text)) return { from: end, to };
  }
  return !array && to > end ? { from: end, to } : null;
});

const profile = {
  "split-debuginfo": "SplitDebuginfo",
  strip: "Strip symbols or debug information from the binary",
  "codegen-units": "The number of parallel code generation units",
  inherits: "Profile to inherit settings from",
  "overflow-checks": "Enable runtime integer overflow checks",
  "debug-assertions": "Enable debug_assert! checks",
  "opt-level": "Optimization level",
  debug: "Debug information level",
  lto: "Link-time optimization",
  panic: "Panic strategy",
  incremental: "Incremental compilation",
  rpath: "Add runtime library search paths",
};
const workspace = {
  members: "Workspace member paths",
  "default-members": "Default packages to operate on",
  exclude: "Excluded paths",
  resolver: "Dependency resolver version",
};
const pkg = {
  name: "Package name",
  version: "Semantic version",
  edition: "Rust edition",
  "rust-version": "Minimum supported Rust version",
  authors: "Package authors",
  description: "Short description",
  documentation: "Documentation URL",
  readme: "Readme file",
  homepage: "Project home page",
  repository: "Repository URL",
  license: "SPDX license expression",
  "license-file": "Path to the license",
  keywords: "Search keywords",
  categories: "Package categories",
  publish: "Publishing restriction",
  build: "Build script",
  links: "Native library",
  include: "Files to package",
  exclude: "Files to exclude",
  "default-run": "Default binary",
  resolver: "Dependency resolver version",
};
const dependency = {
  version: "Version requirement",
  git: "Git repository URL",
  branch: "Git branch",
  tag: "Git tag",
  rev: "Git revision",
  path: "Local dependency path",
  optional: "Optional dependency",
  features: "Features to enable",
  "default-features": "Enable default features",
  package: "Original package name",
  workspace: "Inherit from the workspace",
};

function keys(section: string) {
  if (section === "workspace") return workspace;
  if (section === "package" || section === "workspace.package") return pkg;
  if (section.startsWith("profile.")) return profile;
  if (/(?:^|\.)(?:dev-|build-)?dependencies\./.test(section)) return dependency;
  return null;
}

// A table may have quoted segments. Keep its spelling intact and let the parser reject
// incomplete arrays and strings instead of treating their contents as property names.
function cargoKeys({ state, pos, explicit }: CompletionContext) {
  const { doc } = state;
  const line = doc.lineAt(pos);
  const head = doc.sliceString(line.from, pos);
  const match = /^\s*([\w-]*)$/.exec(head);
  if (!match || (!explicit && !match[1]) || doc.length > configLimit) return null;
  let section = line.number - 1;
  while (section > 0 && !table.test(doc.line(section).text)) section--;
  if (!section) return null;
  const header = doc.line(section);
  const options = keys(table.exec(header.text)![1].trim());
  if (
    !options ||
    syntaxTree(state).resolveInner(header.from + header.text.search(/\S/), 1).name !== "tomlKey"
  )
    return null;
  try {
    parse(doc.sliceString(header.from, line.from));
  } catch {
    return null;
  }
  const used = new Set<string>();
  for (let i = section + 1; i <= doc.lines; i++) {
    const entry = doc.line(i);
    if (table.test(entry.text)) break;
    if (i === line.number) continue;
    const field = /^\s*["']?([\w-]+)["']?\s*=/.exec(entry.text);
    if (field) used.add(field[1]);
  }
  const prefix = match[1].toLowerCase();
  const tail = doc.sliceString(pos, line.to);
  const rest = /^[\w-]*/.exec(tail)![0].length;
  const suffix = /^\s*=/.test(tail.slice(rest)) ? "" : " = ";
  const items = Object.entries(options)
    .filter(([label]) => !used.has(label) && label.includes(prefix))
    .sort(([a], [b]) => Number(b.startsWith(prefix)) - Number(a.startsWith(prefix)))
    .map(([label, detail]) => ({ label, detail, type: "property", apply: label + suffix }));
  return {
    from: pos - prefix.length,
    to: pos + rest,
    filter: false as const,
    options: items,
    getMatch({ label }: { label: string }) {
      const i = label.indexOf(prefix);
      return prefix ? [i, i + prefix.length] : [];
    },
  };
}

function tomlProblems(doc: Text): Diagnostic[] {
  try {
    parse(doc.toString());
    return [];
  } catch (error) {
    if (!(error instanceof TomlError)) throw error;
    const line = doc.line(Math.max(1, Math.min(doc.lines, error.line)));
    const from = Math.max(line.from, Math.min(line.from + error.column - 1, line.to - 1));
    return [
      {
        from,
        to: Math.min(line.to, from + 1),
        severity: "error",
        source: "TOML",
        message: error.message.split("\n")[0],
      },
    ];
  }
}

export function tomlExtensions(cargo: boolean) {
  return [
    language,
    colors,
    folds,
    checkConfig((view) => tomlProblems(view.state.doc)),
    cargo ? EditorState.languageData.of(() => [{ autocomplete: cargoKeys }]) : [],
  ];
}
