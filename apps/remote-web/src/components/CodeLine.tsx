//! Highlights fenced replies, source files and diff rows without altering the source.
import { Fragment } from "react";
import { parse, type ParseOptions } from "sugar-high/core";
import * as ts from "sugar-high/lang/typescript";
import * as rust from "sugar-high/lang/rust";
import * as json from "sugar-high/lang/json";
import * as css from "sugar-high/lang/css";
import * as python from "sugar-high/lang/python";
import * as shell from "sugar-high/lang/shell";
import * as powershell from "sugar-high/lang/powershell";
import * as html from "sugar-high/lang/html";
import * as toml from "sugar-high/lang/toml";
import * as yaml from "sugar-high/lang/yaml";
import * as go from "sugar-high/lang/go";

export function fenceInfo(info = "") {
  const title = /(?:^|\s)title=(?:"([^"]+)"|'([^']+)'|([^\s"']+))/.exec(info);
  const lang = info.trim().split(/\s/, 1)[0];
  return { lang: lang.includes("=") ? "" : lang, title: title?.[1] ?? title?.[2] ?? title?.[3] };
}

const languages: Record<string, ParseOptions> = {
  javascript: ts,
  js: ts,
  mjs: ts,
  cjs: ts,
  jsx: ts,
  ts,
  typescript: ts,
  tsx: ts,
  rs: rust,
  rust,
  json,
  css,
  scss: css,
  py: python,
  python,
  sh: shell,
  bash: shell,
  zsh: shell,
  shell,
  ps1: powershell,
  powershell,
  html: { tokenize: source => html.tokenize(source, undefined) },
  toml,
  yaml,
  yml: yaml,
  go,
};
const colors: Record<string, string> = {
  keyword: "text-[#0033b3] dark:text-[#cf8e6d] font-semibold",
  string: "text-[#067d17] dark:text-[#6aab73]",
  property: "text-[#871094] dark:text-[#c77dbb]",
  class: "text-[#1750eb] dark:text-[#2aacb8]",
  comment: "text-muted-foreground italic",
};
export function code(text: string, path: string) {
  const ext = path.split(".").pop()!.toLowerCase();
  if (!Object.hasOwn(languages, ext) || text.length > 32_768) return text;
  if (text.length > 1500 && text.split("\n").some(line => line.length > 1500)) return text;
  const { lines } = parse(text, languages[ext]);
  if (lines.map(line => line.tokens.map(t => t.value).join("")).join("\n") !== text) return text;
  return lines.map(({ tokens }, line) => (
    <Fragment key={line}>
      {line ? "\n" : null}
      {tokens.map((t, i) => colors[t.type]
        ? <span className={colors[t.type]} key={i}>{t.value}</span>
        : t.value)}
    </Fragment>
  ));
}
