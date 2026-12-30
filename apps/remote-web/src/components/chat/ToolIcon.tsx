//! Maps transcript actions to the same compact tool symbols in collapsed and expanded steps.
import mcp from "@lobehub/icons-static-svg/icons/mcp.svg?no-inline";
import {
  AppWindow, BookOpen, Bot, Brain, CircleHelp, FilePenLine, FileText, FolderTree, GitBranch,
  FileCheck2, Globe, Image, ListChecks, Search, Terminal, Trash2, Wrench,
} from "lucide-react";
import type { getCopy } from "~/lib/i18n";
import { isImagePreview } from "~/lib/utils";
import type { TranscriptRow } from "~/lib/protocol";

const icons = {
  read: FileText, edit: FilePenLine, list: FolderTree, remove: Trash2, terminal: Terminal,
  search: Search, web: Globe, browser: AppWindow, agent: Bot, plan: ListChecks,
  question: CircleHelp, thinking: Brain, image: Image, git: GitBranch, skill: BookOpen, tool: Wrench,
  diagnostics: FileCheck2,
};
export type ToolKind = keyof typeof icons | "mcp";
export type WorkCopy = ReturnType<typeof getCopy>["timeline"];

export function toolKind(row: TranscriptRow): ToolKind {
  if (row.kind === "thinking") return "thinking";
  const { kind, title = "", command } = row.tool ?? {};
  if (kind === "edit") return /^(delete|remove)$/i.test(title) ? "remove" : "edit";
  if (kind === "read") return row.tool?.path && isImagePreview(row.tool.path) ? "image" : "read";
  if (kind === "mcp" || (kind !== "run" && /^(?:mcp(?:__|[.: /_-]|resource|auth|$)|(?:call|get|list|read)_?mcp)/i.test(title))) return "mcp";
  if (/^(?:edit|apply_patch|strreplace|write|multiedit|editnotebook)$/i.test(title)) return "edit";
  if (/^(?:readlints|get_diagnostics|diagnostics)$/i.test(title)) return "diagnostics";
  if (kind === "web" || /^(?:web_?(?:search|fetch)|search the web|fetch)\b/i.test(title)) return "web";
  if (kind === "browser" || /^(?:browser|cdp|computeruse|navigate_page|take_screenshot|recordscreen)(?:[_.: ]|$)/i.test(title)) return "browser";
  if (/^(?:list|ls|listfiles|list_dir)$/i.test(title)) return "list";
  if (/^(?:read|readfile|read_file)$/i.test(title)) return "read";
  if (kind === "search" || /^(?:grep|glob|search|find|semanticsearch)$/i.test(title)) return "search";
  if (kind === "run" || command || /^(?:run|bash|shell|execute|exec_command|write_stdin|terminal)$/i.test(title)) return "terminal";
  if (/^(?:subagent|task|agent|spawn_agent|delegate)(?:[ :]|$)/i.test(title)) return "agent";
  if (/^(?:plan|todos?|todowrite|readtodos|update_plan|createplan|update_steps|enterplanmode|exitplanmode)$/i.test(title)) return "plan";
  if (/^(?:ask|question|askquestion|askuserquestion|request_user_input)$/i.test(title)) return "question";
  if (/^(?:view_image|generateimage|imagegen|image_generate)$/i.test(title)) return "image";
  if (/^git[_.: ]/i.test(title)) return "git";
  if (/^skill\b/i.test(title)) return "skill";
  return "tool";
}

export function ToolIcon({ kind, copy }: { kind: ToolKind; copy: WorkCopy }) {
  const label = copy.tools[kind];
  if (kind === "mcp") {
    return <span role="img" aria-label={label} title={label} className="tool-icon tool-mcp" style={{ maskImage: "url(" + mcp + ")" }} />;
  }
  const Icon = icons[kind];
  return <Icon role="img" aria-label={label} className="tool-icon" size={15} strokeWidth={1.7} />;
}
