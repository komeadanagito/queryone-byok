//! Keeps JSON strict unless the project explicitly uses a file format that accepts comments.
import { printParseErrorCode, visit } from "jsonc-parser";
import type { Diagnostic } from "@codemirror/lint";
import { checkConfig } from "./config";

export async function jsonExtensions(comments: boolean) {
  const grammar = comments
    ? (await import("@codemirror/lang-javascript")).javascriptLanguage.configure({ top: "SingleExpression" })
    : (await import("@codemirror/lang-json")).json();
  const source = comments ? "JSONC" : "JSON";
  return [
    grammar,
    checkConfig(({ state: { doc } }) => {
      const errors: Diagnostic[] = [];
      visit(
        doc.toString(),
        {
          onError(code, offset, length) {
            // A missing delimiter can cascade into hundreds of identical issues in a single array.
            if (errors.length >= 100 || errors.at(-1)?.from === offset) return;
            errors.push({
              from: offset,
              to: offset + length,
              source,
              severity: "error",
              message: printParseErrorCode(code).replace(/([a-z])([A-Z])/g, "$1 $2"),
            });
          },
        },
        { disallowComments: !comments, allowTrailingComma: comments },
      );
      return errors;
    }),
  ];
}
