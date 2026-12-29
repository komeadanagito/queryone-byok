//! Loads only the parser needed by the opened file.
import { language } from "./IdeFile";
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from "@codemirror/language";
import { tags } from "@lezer/highlight";
export const syntax = syntaxHighlighting(
  HighlightStyle.define([
    {
      tag: [tags.keyword, tags.modifier, tags.heading],
      color: "light-dark(#0033b3,#cf8e6d)",
      fontWeight: "600",
    },
    {
      tag: [tags.string, tags.attributeValue],
      color: "light-dark(#067d17,#6aab73)",
    },
    {
      tag: [tags.function(tags.variableName), tags.tagName],
      color: "light-dark(#00627a,#56a8f5)",
    },
    {
      tag: [tags.typeName, tags.className],
      color: "light-dark(#7a3e9d,#c77dbb)",
    },
    { tag: [tags.number, tags.bool], color: "light-dark(#1750eb,#2aacb8)" },
    {
      tag: tags.comment,
      color: "light-dark(#818594,#858991)",
    },
    { tag: [tags.propertyName, tags.attributeName], color: "light-dark(#871094,#c77dbb)" },
  ]),
);
export async function parser(path: string) {
  const type = language(path);
  switch (type) {
    case "Dockerfile":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/dockerfile")).dockerFile);
    case "Shell":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/shell")).shell);
    case "PowerShell":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/powershell")).powerShell);
    case "Go":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/go")).go);
    case "TOML":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/toml")).toml);
    case "YAML":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/yaml")).yaml);
    case "Rust":
      return (await import("@codemirror/lang-rust")).rust();
    case "Python":
      return (await import("@codemirror/lang-python")).python();
    case "JSON":
      return (await import("@codemirror/lang-json")).json();
    case "HTML":
      return (await import("@codemirror/lang-html")).html();
    case "CSS":
      return (await import("@codemirror/lang-css")).css();
    case "Markdown":
      return (await import("@codemirror/lang-markdown")).markdown();
    case "JSX":
    case "JavaScript":
    case "TypeScript":
    case "TSX":
      return (await import("@codemirror/lang-javascript")).javascript({
        jsx: type.endsWith("X"),
        typescript: type.startsWith("T"),
      });
    default:
      return [];
  }
}
