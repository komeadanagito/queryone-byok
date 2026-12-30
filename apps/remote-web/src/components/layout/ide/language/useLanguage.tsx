//! Connects project-scoped language services to the active editor, actions and status bar.
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { Prec } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { signatureKeymap } from "@codemirror/lsp-client";
import {
  ArrowRightToLine,
  Braces,
  CircleAlert,
  CircleCheck,
  FileSymlink,
  Lightbulb,
  ListTree,
  LoaderCircle,
  PencilLine,
  ShieldCheck,
} from "lucide-react";
import type { WorkspaceEdit } from "vscode-languageserver-protocol";
import type { DocumentsModel } from "../useDocuments";
import type { Action } from "../Navigation";
import type { Preview } from "../project/PreviewEdits";
import { useEditorExtension } from "../project/extension";
import { useTrust } from "../project/trust";
import { fileUri } from "../project/positions";
import { LanguageService, reason } from "./client";
import { LanguageSettings } from "./LanguageSettings";
import { canFormat, formatSource } from "./format";
import { previewChange, report, runCodeCommand, type CodeCommand } from "./commands";
import { LanguageDialog, type Prompt } from "./LanguageDialogs";
import { Problems, Inspections, collectIssues } from "./Problems";
import { symbols } from "./locations";
import { languageFor, servers, type Tool, type Override } from "./tools";
import "./editor.css";

const commands = [
  ["definition", "F12", "转到定义", "Go to definition", ArrowRightToLine],
  ["references", "Alt-F7", "查找引用", "Find references", FileSymlink],
  ["rename", "Shift-F6", "重命名符号", "Rename symbol", PencilLine],
  ["fix", "Alt-Enter", "快速修复", "Quick fixes", Lightbulb],
  ["structure", "Mod-F12", "文件结构", "File structure", ListTree],
] as const;

export function useLanguage(
  root: string,
  docs: DocumentsModel,
  zh: boolean,
  preview: (value: Preview) => void,
) {
  const trust = useTrust(root, docs.local);
  const { trusted } = trust;
  const onSave = trusted && localStorage.getItem("ide.format:" + root) === "true";
  const [, refresh] = useReducer((v: number) => v + 1, 0);
  const [prompt, show] = useState<Prompt>();
  const [problems, list] = useState(false);
  const [settings, configure] = useState<Tool>();
  const [restart, reset] = useReducer((v: number) => v + 1, 0);
  const pool = useMemo(() => new Map<Tool, LanguageService>(), [root, trusted, restart]);
  const overrides = useMemo<Partial<Record<Tool, Override>>>(() => {
    try {
      return JSON.parse(localStorage.getItem("ide.languages:" + root) ?? "{}");
    } catch {
      return {};
    }
  }, [root, restart]);
  const draft = docs.editing;
  const path = docs.path;
  const language = docs.local && draft && !draft.state.readOnly ? languageFor(path) : undefined;
  const tool = language?.tool;
  const service = tool && pool.get(tool);
  const ready = service?.state === "ready";
  const latest = useRef({ docs, zh, preview, show });
  latest.current = { docs, zh, preview, show };
  const close = () => show(undefined);

  useEffect(
    () => () => {
      for (const server of pool.values()) server.dispose();
      pool.clear();
    },
    [pool],
  );
  useEffect(() => {
    show(undefined);
    list(false);
    configure(undefined);
  }, [root]);
  useEffect(() => {
    if (!trusted || !tool || pool.has(tool)) return;
    const apply = (edit: WorkspaceEdit) =>
      new Promise<boolean>((resolve) => {
        const ctx = { ...latest.current, service: server };
        void previewChange(ctx, edit, ctx.zh ? "语言服务修改" : "Language server changes", resolve).catch(
          (error) => {
            report(ctx, error);
            resolve(false);
          },
        );
      });
    const server = new LanguageService(root, tool, overrides[tool] ?? {}, docs.drafts, refresh, apply);
    pool.set(tool, server);
    refresh();
  }, [pool, root, tool, trusted, overrides, docs.drafts]);

  useEffect(() => {
    for (const server of pool.values()) server.sync();
    for (const [file, tab] of docs.drafts) {
      if (!tab) continue;
      const language = languageFor(file);
      const owner = language && pool.get(language.tool);
      tab.savedOnDisk = owner ? () => owner.saved(tab) : undefined;
      tab.beforeSave = onSave && canFormat(file) ? () => formatSource(root, tab, owner, zh) : undefined;
    }
  }, [pool, docs.tabs, docs.drafts, docs.entries.epoch, draft, ready, draft?.saved, root, onSave, zh]);
  const format = useCallback(() => {
    if (!trusted) {
      configure(tool ?? "typescript");
      return true;
    }
    if (!draft) return false;
    void formatSource(root, draft, service, zh).catch((error) =>
      show({
        type: "message",
        title: zh ? "格式化失败" : "Formatting failed",
        body:
          reason(error) +
          (zh ? "\n可在语言服务中安装格式化工具。" : "\nInstall formatters in Language services."),
      }),
    );
    return true;
  }, [root, draft, service, zh, trusted, tool]);
  const formatting = useMemo(
    () =>
      docs.local && canFormat(path)
        ? Prec.highest(keymap.of([{ key: "Ctrl-Alt-l", run: format }]))
        : undefined,
    [docs.local, path, format],
  );
  useEditorExtension(docs.rendered ? null : draft, formatting);
  const run = useCallback(
    (cmd: CodeCommand, view: EditorView, at?: number) => {
      if (!service) return false;
      const ctx = { ...latest.current, service };
      void runCodeCommand(ctx, cmd, view, at).catch((e) => report(ctx, e));
      return true;
    },
    [service],
  );
  const extension = useMemo(
    () =>
      ready && service && language
        ? [
            service.client.plugin(fileUri(root, path), language.id),
            Prec.highest(
              keymap.of([
                ...commands.map(([cmd, key]) => ({ key, run: (view: EditorView) => run(cmd, view) })),
                ...signatureKeymap,
              ]),
            ),
            Prec.highest(
              EditorView.domEventHandlers({
                mousedown(e, view) {
                  if (e.button !== 0 || !(e.metaKey || e.ctrlKey) || e.altKey) return false;
                  const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
                  if (pos == null) return false;
                  e.preventDefault();
                  return run("definition", view, pos);
                },
              }),
            ),
          ]
        : undefined,
    [ready, service, language, root, path, run],
  );
  useEditorExtension(docs.rendered ? null : draft, extension);
  useEffect(() => {
    if (!draft || !extension) return;
    service?.restore(draft);
  }, [draft, extension, service, docs.rendered]);

  const issues = collectIssues(pool.values(), docs.drafts.values());
  const searchSymbols = useCallback((term: string) => symbols(pool.values(), term), [pool]);
  const issueLabel = zh ? "问题" : "Problems";
  const actions: Action[] = docs.local
    ? [
        { title: issueLabel, icon: CircleAlert, run: () => list(true) },
        {
          title: zh ? "语言服务" : "Language services",
          icon: Braces,
          run: () => configure(tool ?? "typescript"),
        },
        { title: zh ? "格式化代码" : "Reformat code", icon: Braces, shortcut: "Ctrl+Alt+L", run: format },
        ...commands.map(([cmd, key, cn, en, icon]) => ({
          title: zh ? cn : en,
          icon,
          shortcut: key.replace("Mod", "Ctrl").replaceAll("-", "+"),
          run: () => {
            if (draft?.view && ready) run(cmd, draft.view);
            else configure(tool ?? "typescript");
          },
        })),
      ]
    : [];
  const enable = zh ? "信任项目并启用" : "Trust and enable";
  const ServiceIcon =
    service?.state === "failed" || service?.notice ? CircleAlert : ready ? CircleCheck : LoaderCircle;
  return {
    ...trust,
    actions,
    issues,
    showProblems: () => list(true),
    inspection: draft && docs.local && (ready || draft.checked) && (
      <Inspections draft={draft} issues={issues} zh={zh} show={() => list(true)} />
    ),
    searchSymbols,
    configure,
    restart,
    banner: tool && !trusted && (
      <div className="ide-review">
        <ShieldCheck size={15} />
        <span>{zh ? "语言服务可能运行项目脚本" : "Language servers may run project scripts"}</span>
        <button onClick={() => trust.trust(true)}>{enable}</button>
      </div>
    ),
    status: docs.local && (
      <>
        <button
          className="ide-language"
          data-state={service?.state}
          onClick={() => configure(tool ?? "typescript")}
          aria-label={zh ? "语言服务" : "Language services"}
          title={
            service?.error ||
            service?.notice ||
            (tool && trusted ? servers[tool].command : zh ? "语言服务" : "Language services")
          }
        >
          {tool && trusted ? (
            <>
              <ServiceIcon size={13} className={service?.state === "starting" ? "animate-spin" : ""} />
              {servers[tool].name}
              {service?.state === "failed" ? (zh ? " · 配置" : " · Setup") : ""}
            </>
          ) : (
            <Braces size={15} />
          )}
        </button>
        <button
          className="ide-problems"
          aria-label={issueLabel}
          title={issueLabel}
          onClick={() => list(true)}
        >
          <CircleAlert
            size={13}
            color={issues.some((i) => i.diagnostic.severity === 1) ? "#e15755" : undefined}
          />
          {issues.length}
        </button>
      </>
    ),
    dialogs: (
      <>
        {settings && (
          <LanguageSettings
            root={root}
            zh={zh}
            selected={settings}
            pool={pool}
            {...trust}
            formatOnSave={onSave}
            values={overrides}
            restart={reset}
            close={() => configure(undefined)}
            apply={(id, next, enable) => {
              localStorage.setItem("ide.languages:" + root, JSON.stringify({ ...overrides, [id]: next }));
              localStorage.setItem("ide.format:" + root, String(enable));
              configure(undefined);
              reset();
            }}
          />
        )}
        {problems && <Problems root={root} zh={zh} issues={issues} close={() => list(false)} go={docs.go} />}
        {prompt && <LanguageDialog zh={zh} prompt={prompt} close={close} go={docs.go} />}
      </>
    ),
  };
}
