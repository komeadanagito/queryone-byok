//! Combines immediate workspace actions with commands confirmed by the current terminal.
import { useEffect, useId, useRef, useState } from "react";
import { useWorkspaceApi } from "~/transport/store";
import type { Copy } from "~/lib/i18n";
import { matchSlashCommands, slashFilter, type SlashCommand } from "./slash";
import type { SlashView } from "./SlashResult";

export function useSlashCommands({
  copy,
  draftKey,
  text,
  agent,
  workspace,
  terminal,
  sessionOnly,
  canPickModel,
  canPickMode,
  stop,
}: {
  copy: Copy;
  draftKey: string;
  text: string;
  agent: string;
  workspace?: string;
  terminal: string | null;
  sessionOnly: boolean;
  canPickModel: boolean;
  canPickMode: boolean;
  stop?: () => void;
}) {
  const api = useWorkspaceApi();
  const id = useId();
  const model = useRef<HTMLButtonElement>(null);
  const mode = useRef<HTMLButtonElement>(null);
  const [native, setNative] = useState<string[]>([]);
  const [closed, setClosed] = useState(false);
  const [index, setIndex] = useState(0);
  const [view, setView] = useState<SlashView | null>(null);
  const query = slashFilter(text);
  const source = query !== null && !closed && !sessionOnly ? terminal : null;

  useEffect(() => {
    setClosed(false);
    setIndex(0);
  }, [text, draftKey]);
  useEffect(() => {
    setView(null);
  }, [draftKey]);
  useEffect(() => {
    setNative([]);
    if (!source) return;
    let cancelled = false;
    void api
      .getState()
      .sendCommand({ type: "slash_commands" })
      .then((reply) => {
        if (!cancelled && reply.type === "menu") setNative(reply.items.map((item) => item.id));
      });
    return () => {
      cancelled = true;
    };
  }, [api, source, agent]);

  const commands: SlashCommand[] = [];
  const c = copy.composer;
  const show = (result: SlashView) => {
    api.setState({ terminalView: null });
    setView(result);
  };
  const add = (label: string, detail: string, run: () => void) => commands.push({ label, detail, run });
  const name = text.trim().toLowerCase();
  if (name.startsWith("/")) {
    const store = api.getState();
    add("/status", c.sessionStatus, () => show("status"));
    if (canPickModel) add("/model", c.model, () => model.current?.click());
    if (canPickMode) add("/permissions", c.permissions, () => mode.current?.click());
    add("/context", c.context, () => show("context"));
    add("/skills", c.skills, () => show("skills"));
    add("/mcp", c.tools, () => show("mcp"));
    if (terminal)
      add("/terminal", c.terminal, () => api.setState({ terminalView: { session: terminal, command: "" } }));
    if (workspace) add("/new", copy.newThreadInProject, () => store.startDraft(workspace, agent));
    if (stop) add("/stop", c.stop, stop);
    add("/diff", copy.diff.changesTab, () => {
      store.setDiffTab("changes");
      store.setDiffPanelOpen(true);
    });
    add("/checkpoints", copy.diff.checkpointsTab, () => {
      store.setDiffTab("checkpoints");
      store.setDiffPanelOpen(true);
    });
    add("/find", copy.find.open, () => store.setThreadFindOpen(true));
    add("/handoff", copy.handoff.title, () => store.setHandoffOpen(true));
    add("/add-project", copy.addProject, () => store.setAddProjectOpen(true));
    add("/settings", copy.settings, () => store.setSettingsOpen(true));
    if (source) {
      for (const item of native) {
        const label = item.startsWith("$") ? item : "/" + item;
        add(label, copy.agents[agent] + " · " + c.originalTerminal, () =>
          store.setDraftText(draftKey, label + " ", true),
        );
      }
    }
  }
  const matches = closed ? [] : matchSlashCommands(commands, query);
  const selected = Math.min(index, Math.max(0, matches.length - 1));
  const choose = (command: SlashCommand) => {
    api.getState().setDraftText(draftKey, "");
    setView(null);
    command.run();
  };
  const dismiss = () => setClosed(true);
  const handleKey = (key: string) => {
    if (key === "Escape" && view && !matches.length) {
      setView(null);
      return true;
    }
    if (!matches.length) return false;
    if (key === "Escape") dismiss();
    else if (key === "ArrowDown" || key === "ArrowUp") {
      setIndex((selected + (key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length);
    } else if (key === "Tab" || key === "Enter") choose(matches[selected]);
    else return false;
    return true;
  };
  return {
    id,
    model,
    mode,
    view,
    closeView: () => setView(null),
    handleKey,
    matches,
    selected,
    select: setIndex,
    choose,
    dismiss,
    submit: () => {
      const command = matches[selected] ?? commands.find((item) => item.label === name);
      if (!command) return false;
      choose(command);
      return true;
    },
  };
}
