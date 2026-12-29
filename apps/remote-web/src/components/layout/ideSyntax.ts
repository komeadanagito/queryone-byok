//! Loads only the parser needed by the opened file.
import { language } from "./IdeFile";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags } from "@lezer/highlight";
export const syntax = syntaxHighlighting(
  HighlightStyle.define([
    {
      tag: [tags.keyword, tags.modifier, tags.heading],
      color: "light-dark(#964bb2,#da9aed)",
    },
    {
      tag: [tags.string, tags.attributeValue],
      color: "light-dark(#a44830,#e7a78b)",
    },
    {
      tag: [tags.function(tags.variableName), tags.tagName],
      color: "light-dark(#235fa7,#85bdff)",
    },
    {
      tag: [tags.typeName, tags.className, tags.number, tags.bool],
      color: "light-dark(#147669,#81d5be)",
    },
    {
      tag: tags.comment,
      color: "light-dark(#77857b,#91a392)",
      fontStyle: "italic",
    },
    { tag: tags.propertyName, color: "light-dark(#865225,#dcb884)" },
  ]),
);
export async function parser(path: string) {
  const type = language(path);
  switch (type) {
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
