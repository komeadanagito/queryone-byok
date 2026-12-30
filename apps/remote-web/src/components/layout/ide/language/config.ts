//! Limits whole-document diagnostics and marks the grammars that own local syntax checks.
import { Facet } from "@codemirror/state";
import { linter, type LintSource } from "@codemirror/lint";

export const configLimit = 512 * 1024;
export const localChecks = Facet.define<boolean, boolean>({ combine: (values) => values.some(Boolean) });

export function checkConfig(source: LintSource) {
  return [
    localChecks.of(true),
    linter((view) => (view.state.doc.length <= configLimit ? source(view) : []), { delay: 180 }),
  ];
}
