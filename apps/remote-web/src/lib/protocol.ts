//! Cursor BYOK remote protocol types, incremental row splicing, step folding, and checkpoint alignment.

export interface AgentStatus {
  id: string;
  available: boolean;
}

export interface ChatSummary {
  id: string;
  label?: string | null;
  state?: "idle" | "running" | "waiting" | string;
  updatedAt?: number;
  agent?: string | null;
  worktree?: boolean;
  branch?: string | null;
}

export interface WorkspaceSummary {
  id: string;
  title?: string | null;
  host?: string | null;
  cursor?: boolean;
  chats: ChatSummary[];
}

export interface OverviewPayload {
  phases?: Record<string,string>;
  quotas?: Record<string,{windows:{label:string; remaining:number; reset_at?:string|null}[]}>;
  type: "overview";
  reachable: boolean;
  cursor?: boolean;
  agents?: AgentStatus[];
  workspaces: WorkspaceSummary[];
}

export interface ProseRun {
  href?: string;
  text: string;
  style?: "code" | "strong" | "em";
}

export interface ProseBlock {
  kind?: "paragraph" | "heading" | "quote" | "item" | "code" | "table" | string;
  type?: string;
  runs?: ProseRun[];
  text?: string;
  info?: string;
  depth?: number;
  marker?: string;
  rows?: string[][];
}

export interface FileChange {
  path: string;
  diff: string;
  fragment?: boolean;
  truncated?: boolean;
}

export interface ToolInfo {
  kind?: "read" | "edit" | "run" | "search" | "mcp" | "tool" | string;
  title?: string;
  detail?: string;
  command?: string;
  output?: string;
  path?: string;
  added?: number;
  removed?: number;
  changes?: FileChange[];
  omitted?: number;
}

export interface TodoItem {
  state: "completed" | "in_progress" | "pending" | "cancelled" | string;
  text: string;
}

export interface TranscriptRow {
  key: string;
  index?: number;
  kind: "human" | "assistant" | "thinking" | "tool" | "todos" | string;
  status?: "done" | "loading" | "error" | "sending" | "completed" | string;
  text?: string;
  images?: number;
  imageIds?: string[];
  seconds?: number;
  workSeconds?: number;
  wait?: string;
  blocks?: ProseBlock[];
  tool?: ToolInfo;
  todos?: TodoItem[];
}

export interface TuningOption {
  id: string;
  label?: string;
}

export interface TuningGroup {
  usual?: string;
  now?: string;
  value?: string;
  label?: string;
  items: (TuningOption | string)[];
}

export interface ChatTuning {
  effort?: TuningGroup;
  context?: TuningGroup;
}

export interface QuestionOption {
  id: string;
  label: string;
}

export interface AskedQuestion {
  id: string;
  text: string;
  multiple?: boolean;
  options: QuestionOption[];
}

export interface AskedItem {
  id: string;
  kind: string;
  subject?: string | null;
  why?: string | null;
  list?: AskedQuestion[];
}

export interface QueuedItem {
  id: string;
  text: string;
  images?: number;
}

export interface ProjectFileEntry {
  path: string;
  kind?: "file" | "directory" | string;
}

export interface ChatPayload {
  context?: { used?: number; limit?: number; mcp?: string[]; skills?: string[]; categories?: [string,number][]; catalog?: { tools?: number; skills?: number; files: [string,number][]; compact?: number; automatic?: boolean } };
  type: "chat";
  session?: string | null;
  draft?: string | null;
  open?: boolean;
  agent?: string | null;
  mode?: string | null;
  model?: string | null;
  modelName?: string | null;
  modelId?: string | null;
  tuning?: ChatTuning | null;
  running?: boolean;
  externalRunning?: boolean;
  externalTurnId?: string;
  asked?: AskedItem[];
  queued?: QueuedItem[];
  codexQueue?: QueuedItem[];
  queuePaused?: boolean;
  error?: string | null;
  readOnly?: boolean;
  canSendText?: boolean;
  checkpointRev?: number;
  checkpointThrough?: number;
  retry?: { attempt?: number; seconds?: number } | null;
  from?: number;
  rows?: TranscriptRow[];
}

export interface MenuItemOption {
  provider?: string;
  id: string;
  name?: string;
  label?: string;
}

export interface GitFileStatus {
  path: string;
  status: string;
  additions: number;
  deletions: number;
}

export interface GitStatusInfo {
  isRepo: boolean;
  root?: string | null;
  branch?: string | null;
  ahead?: number;
  behind?: number;
  isWorktree?: boolean;
  files: GitFileStatus[];
}

export interface PullRequest {
  number: number;
  title: string;
  author: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  draft: boolean;
  review?: string;
  labels: string[];
}

export interface CheckpointItem {
  id: string;
  seq: number;
  prompt?: string | null;
  filesChanged: number;
  additions?: number;
  deletions?: number;
  insertions?: number;
  afterRef?: string | null;
}

export type ActivePlace =
  | { kind: "session"; session: string; workspace?: string; agent?: string | null }
  | {
      kind: "draft";
      conversation?: {commentId?:string;source:string;title:string;text:string;rows:TranscriptRow[]};
      workspace: string;
      agent: string;
      worktree?: boolean;
      branch?: string | null;
    };

export interface SideChatEntry {
  id: string;
  session: string;
  question: string;
  selection?: string | null;
  answer: string;
  model?: string;
  createdAtMs?: number;
}

export interface WorktreeInfo {
  path: string;
  head: string;
  branch?: string | null;
  main: boolean;
  bare: boolean;
  detached: boolean;
  prunable: boolean;
}

export interface DirectoryPage {
  type: "directories";
  path: string;
  separator: string;
  roots: string[];
  names: string[];
  next: string | null;
}

export type CommandReply =
  | {type:"comments";revision:number;saved?:boolean;notes?:unknown[]}
  | DirectoryPage
  | { type: "done"; screen?: string | null; sessionOutput?: string | null; draftImages?: string[] | null; terminal?: boolean; queued?: boolean; session?: string | null; workspace?: string }
  | { type: "refused"; code?: string; message?: string }
  | { type: "menu"; items: MenuItemOption[] }
  | { type: "image_preview"; bodyBase64: string }
  | { type: "git_status"; status: GitStatusInfo }
  | {
      type: "git_pull_requests";
      provider?: "github" | "codeup";
      repo?: string;
      items?: PullRequest[];
      problem?: "no_remote" | "unsupported_remote" | "missing_cli" | "login" | "failed";
    }
  | { type: "git_diff"; path?: string | null; diff: string; truncated?: boolean }
  | { type: "git_commit"; hash: string; pushed?: boolean }
  | {
      type: "side_chat_reply";
      session: string;
      id: string;
      question: string;
      selection?: string | null;
      answer: string;
      model?: string;
      createdAtMs?: number;
    }
  | {
      type: "forked";
      sourceSession: string;
      session?: string | null;
      draft?: string | null;
      workspace: string;
      agent: string;
      turn: number;
      totalTurns: number;
      prompt?: string | null;
      native: boolean;
    }
  | {
      type: "worktree_list";
      repoRoot: string;
      worktrees: WorktreeInfo[];
      session?: string | null;
    }
  | {
      type: "worktree_created";
      path: string;
      branch: string;
      repoRoot: string;
      worktree?: { path: string; branch: string; repoRoot: string };
      session?: string | null;
    }
  | { type: "worktree_removed"; workspace?: string; path?: string; session?: string | null }
  | { type: "checkpoints"; items: CheckpointItem[] }
  | { type: "checkpoint_diff"; id: string; diff: string; truncated?: boolean }
  | { type: "checkpoint_reverted"; session: string; id: string; prompt?: string }
  | { type: "handoff_prepared"; workspace: string; agent: string; prompt?: string }
  | { type: "handoff_done"; session: string; agent: string }
  | { type: "project_files"; entries: ProjectFileEntry[]; truncated: boolean }
  | {
      type: "project_preview";
      path: string;
      contentType: string;
      bodyBase64: string;
      truncated?: boolean;
    };

/** Applies a server `chat` delta (`from` + `rows`) without dropping earlier transcript rows. */
// A frame replaces the entire suffix. Keep only the final value of overlapping edits.
export function enqueueTail(batch: ChatPayload[], next: ChatPayload) {
  const prev = batch.at(-1);
  if (!prev?.rows || !next.rows || !next.session || prev.session !== next.session ||
      prev.agent !== next.agent || prev.draft !== next.draft) {
    batch.push(next);
    return;
  }
  const offset = (next.from ?? 0) - (prev.from ?? 0);
  if (offset > prev.rows.length) batch.push(next);
  else if (offset <= 0) batch[batch.length - 1] = next;
  else batch[batch.length - 1] = {
    ...next, from: prev.from, rows: prev.rows.slice(0, offset).concat(next.rows),
  };
}

export function spliceRows(
  existing: TranscriptRow[],
  from: number | undefined,
  incoming: readonly TranscriptRow[] | undefined,
): TranscriptRow[] {
  if (!incoming || (!incoming.length && from === existing.length)) return existing;
  const start = typeof from === "number" && from >= 0 ? from : 0;
  // Server offsets never count terminal submissions awaiting their history echo.
  let end = existing.length;
  while (end && existing[end - 1].status === "terminal-pending") end--;
  const rows = existing.slice(0, Math.min(start, end)).concat(incoming);
  if (end === existing.length) return rows;
  const echoes = rows.slice(end).filter(r => r.kind === "human");
  for (const pending of existing.slice(end)) {
    const match = echoes.findIndex(r => (r.text ?? "").trim() === pending.text);
    if (match >= 0) echoes.splice(match, 1);
    else rows.push(pending);
  }
  return rows;
}

export interface GroupedTimelineItem {
  key: string;
  kind: "human" | "assistant" | "todos" | "steps";
  rows: TranscriptRow[];
}

/** Groups consecutive thinking/tool rows into a single T3 Code WorkLog section. */
export function groupTimelineRows(rows: readonly TranscriptRow[]): GroupedTimelineItem[] {
  const groups: GroupedTimelineItem[] = [];
  // Each update_steps call replaces the plan for the current user turn.
  const plans = new Set<TranscriptRow>();
  let found = false;
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (row.kind === "human") found = false;
    if (!found && row.todos?.length) {
      plans.add(row);
      found = true;
    }
  }
  for (const row of rows) {
    if (plans.has(row)) {
      groups.push({ key: row.key, kind: "todos", rows: [row] });
    } else if (row.kind === "human" || row.kind === "assistant") {
      groups.push({ key: row.key, kind: row.kind, rows: [row] });
    } else {
      const prev = groups.at(-1);
      if (prev && prev.kind === "steps") {
        prev.rows.push(row);
      } else {
        groups.push({ key: `steps:${row.key}`, kind: "steps", rows: [row] });
      }
    }
  }
  return groups;
}

/** Aligns chronologically recorded turn checkpoints to matching human message groups. */
export function matchCheckpointsToGroups(
  groups: readonly GroupedTimelineItem[],
  checkpoints: readonly CheckpointItem[],
): Map<string, CheckpointItem> {
  const byKey = new Map<string, CheckpointItem>();
  if (!checkpoints.length) return byKey;
  const humanGroups = groups.filter((g) => g.kind === "human" && g.rows[0]?.status !== "sending");
  let cursor = humanGroups.length;
  // Imported history predates local checkpoints, even when prompts repeat.
  for (const cp of [...checkpoints].reverse()) {
    const prefix = (cp.prompt ?? "").replace(/…$/, "").trim();
    for (let i = cursor - 1; i >= 0; i--) {
      const text = (humanGroups[i].rows[0]?.text ?? "").trim();
      if (prefix ? text.startsWith(prefix) : !text) {
        byKey.set(humanGroups[i].key, cp);
        cursor = i;
        break;
      }
    }
  }
  return byKey;
}

/** Normalizes both `{ id, label }` and plain string tuning entries into `{ id, label }`. */
export function normalizeTuningGroup(group: TuningGroup | undefined | null): {
  now: string;
  label: string;
  items: { id: string; label: string }[];
} | null {
  if (!group || !group.items?.length) return null;
  const items = group.items.map((item) =>
    typeof item === "string"
      ? { id: item, label: item }
      : { id: item.id, label: item.label ?? item.id },
  );
  const now = group.now ?? group.value ?? group.usual ?? "";
  const matched = items.find((i) => i.id === now);
  return {
    now,
    label: group.label ?? matched?.label ?? now,
    items,
  };
}

/** Returns available agents for a given workspace. */
export function projectAgents(
  overview: OverviewPayload | null,
  workspaceId?: string | null,
): string[] {
  const list: string[] = [];
  const ws = workspaceId ? overview?.workspaces.find((w) => w.id === workspaceId) : null;
  if (overview?.cursor && (ws ? ws.cursor !== false : true)) {
    list.push("cursor");
  }
  for (const agent of overview?.agents ?? []) {
    if (agent.available && !list.includes(agent.id)) {
      list.push(agent.id);
    }
  }
  if (!list.length && overview?.cursor) {
    list.push("cursor");
  }
  return list;
}

/** Finds which workspace owns a given session ID. */
export function workspaceOfSession(
  overview: OverviewPayload | null,
  sessionId: string | null | undefined,
): WorkspaceSummary | null {
  if (!overview || !sessionId) return null;
  return overview.workspaces.find((w) => w.chats.some((c) => c.id === sessionId)) ?? null;
}
