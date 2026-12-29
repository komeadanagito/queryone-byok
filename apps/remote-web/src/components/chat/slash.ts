//! Recognizes a command name until the user starts entering arguments.
export function slashFilter(text: string) {
  return /^\/([\p{L}\p{N}_.:-]*)$/u.exec(text.trimStart())?.[1].toLowerCase() ?? null;
}

export type SlashCommand = { label: string; detail: string; run: () => void };

export function matchSlashCommands<T extends Pick<SlashCommand, "label" | "detail">>(
  commands: T[],
  query: string | null,
): T[] {
  if (query === null) return [];
  const seen = new Set<string>();
  const matches: T[][] = [[], [], [], []];
  for (const command of commands) {
    const name = command.label.slice(1).toLowerCase();
    const label = command.label.toLowerCase();
    if (seen.has(label)) continue;
    seen.add(label);
    if (name === query) matches[0]!.push(command);
    else if (name.startsWith(query)) matches[1]!.push(command);
    else if (name.includes(query)) matches[2]!.push(command);
    else if (command.detail.toLowerCase().includes(query)) matches[3]!.push(command);
  }
  return matches.flat();
}
