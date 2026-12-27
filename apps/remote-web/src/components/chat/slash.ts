//! Recognizes a command name until the user starts entering arguments.
export function slashFilter(text: string) {
  return /^\/([\p{L}\p{N}_.:-]*)$/u.exec(text.trimStart())?.[1].toLowerCase() ?? null;
}
