//! T3 Code 52px Liquid Glass WorkspacePageHeader with WorkspaceBreadcrumb and action controls.
import { useEffect, useState } from "react";
import { CommentIndex, locateComment, useComments } from "../chat/ConversationComments";
import {
  MessagesSquare,
  MessageSquareQuoteIcon,
  ArrowRightLeftIcon,
  FolderGit2Icon,
  GitBranchIcon,
  GitCompareArrowsIcon,
  GitForkIcon,
  HistoryIcon,
  PanelLeftIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  SquarePenIcon,
  Trash2Icon,
} from "lucide-react";

import { AgentIcon } from "~/components/brand/AgentIcon";
import { SideChatPanel } from "~/components/chat/SideChatPanel";
import { InboxBanner } from "~/components/layout/InboxBanner";
import { MobileHeaderMenu } from "~/components/mobile/MobileHeaderMenu";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { Input, Spinner } from "~/components/ui/primitives";
import { getCopy } from "~/lib/i18n";
import { projectAgents, workspaceOfSession } from "~/lib/protocol";
import { cn, workspaceTitle } from "~/lib/utils";
import { isDesktopEmbed } from "~/transport/link";
import { useRemoteStore } from "~/transport/store";

function WorktreeQuickPopover({
  branchLabel,
  disabled,
}: {
  branchLabel: string | null;
  disabled: boolean;
}) {
  const locale = useRemoteStore((s) => s.locale);
  const worktrees = useRemoteStore((s) => s.worktrees);
  const loadingWorktrees = useRemoteStore((s) => s.loadingWorktrees);
  const listWorktrees = useRemoteStore((s) => s.listWorktrees);
  const createWorktree = useRemoteStore((s) => s.createWorktree);
  const removeWorktreeByPath = useRemoteStore((s) => s.removeWorktreeByPath);
  const startDraft = useRemoteStore((s) => s.startDraft);

  const copy = getCopy(locale);
  const [open, setOpen] = useState(false);
  const [branch, setBranch] = useState("");
  const [path, setPath] = useState("");
  const [creating, setCreating] = useState(false);
  const [removingPath, setRemovingPath] = useState<string | null>(null);

  useEffect(() => {
    const handleOpen = () => {
      setOpen(true);
      void listWorktrees();
    };
    window.addEventListener("workspace-open-worktrees", handleOpen);
    return () => window.removeEventListener("workspace-open-worktrees", handleOpen);
  }, [listWorktrees]);

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (next) {
      void listWorktrees();
    }
  };

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (creating || disabled) return;
    setCreating(true);
    try {
      const createdPath = await createWorktree(branch, path);
      if (createdPath) {
        setBranch("");
        setPath("");
      }
    } finally {
      setCreating(false);
    }
  };

  const handleRemove = async (targetPath: string) => {
    if (removingPath) return;
    setRemovingPath(targetPath);
    try {
      await removeWorktreeByPath(targetPath, false);
    } finally {
      setRemovingPath(null);
    }
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        render={
          <Button
            variant="ghost-muted"
            size="sm-pill"
            disabled={disabled}
            title={copy.workbench.worktrees}
            aria-label={copy.workbench.worktrees}
            className="h-6.5 max-w-[160px] px-2 font-mono text-[11px]"
          />
        }
      >
        {branchLabel ? (
          <GitBranchIcon className="size-3 shrink-0 opacity-80" />
        ) : (
          <FolderGit2Icon className="size-3.5 shrink-0 opacity-80" />
        )}
        <span className="hidden truncate sm:inline">{branchLabel || copy.workbench.worktree}</span>
      </PopoverTrigger>

      <PopoverPopup side="bottom" align="end" className="w-80 space-y-3 p-3 text-xs">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 font-semibold text-foreground">
            <FolderGit2Icon className="size-3.5 text-muted-foreground" />
            <span>{copy.workbench.worktrees}</span>
          </div>
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-sm-pill"
            title={copy.workbench.worktreeRefresh}
            aria-label={copy.workbench.worktreeRefresh}
            disabled={loadingWorktrees}
            onClick={() => void listWorktrees()}
            className="size-6"
          >
            <RefreshCwIcon className={cn("size-3", loadingWorktrees && "animate-spin")} />
          </Button>
        </div>

        <div className="max-h-48 space-y-1.5 overflow-y-auto">
          {loadingWorktrees && worktrees.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-4 text-muted-foreground">
              <Spinner className="size-3" />
              <span>{copy.workbench.loading}</span>
            </div>
          ) : worktrees.length === 0 ? (
            <p className="py-3 text-center text-muted-foreground">{copy.workbench.worktreeEmpty}</p>
          ) : (
            worktrees.map((wt) => (
              <div
                key={wt.path}
                className="flex items-center justify-between gap-2 rounded-[12px] border border-border bg-card/80 px-2.5 py-2"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <GitBranchIcon className="size-3 shrink-0 text-muted-foreground" />
                    <span className="truncate font-mono font-medium text-foreground">
                      {wt.branch || wt.head.slice(0, 7) || "HEAD"}
                    </span>
                    {wt.main ? (
                      <Badge variant="secondary" size="sm">
                        {copy.workbench.worktreeMain}
                      </Badge>
                    ) : null}
                  </div>
                  <p className="mt-0.5 truncate font-mono text-[10.5px] text-muted-foreground" title={wt.path}>
                    {wt.path}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="icon-sm-pill"
                    title={copy.workbench.worktreeStartThread}
                    aria-label={copy.workbench.worktreeStartThread}
                    onClick={() => {
                      setOpen(false);
                      startDraft(wt.path);
                    }}
                    className="size-6"
                  >
                    <SquarePenIcon className="size-3" />
                  </Button>
                  {!wt.main ? (
                    <Button
                      type="button"
                      variant="ghost-destructive"
                      size="icon-sm-pill"
                      title={copy.workbench.worktreeRemove}
                      aria-label={copy.workbench.worktreeRemove}
                      disabled={removingPath === wt.path}
                      onClick={() => void handleRemove(wt.path)}
                      className="size-6"
                    >
                      <Trash2Icon className="size-3" />
                    </Button>
                  ) : null}
                </div>
              </div>
            ))
          )}
        </div>

        <form onSubmit={(e) => void handleCreate(e)} className="space-y-2 border-t border-border pt-2.5">
          <Input
            value={branch}
            onChange={(e) => setBranch(e.target.value)}
            placeholder={copy.workbench.worktreeBranchPlaceholder}
            aria-label={copy.workbench.worktreeBranchPlaceholder}
            className="h-8 text-xs"
          />
          <Input
            value={path}
            onChange={(e) => setPath(e.target.value)}
            placeholder={copy.workbench.worktreePathPlaceholder}
            aria-label={copy.workbench.worktreePathPlaceholder}
            className="h-8 font-mono text-xs"
          />
          <Button
            type="submit"
            size="sm-pill"
            disabled={creating || disabled}
            className="w-full"
          >
            {creating ? <Spinner className="size-3" /> : <PlusIcon className="size-3.5" />}
            <span>{copy.workbench.worktreeCreate}</span>
          </Button>
        </form>
      </PopoverPopup>
    </Popover>
  );
}

export function WorkspaceHeader() {
  const overview = useRemoteStore((s) => s.overview);
  const place = useRemoteStore((s) => s.place);
  const chat = useRemoteStore((s) => s.chat);
  const checkpoints = useRemoteStore((s) => s.checkpoints);
  const gitStatus = useRemoteStore((s) => s.gitStatus);
  const sidebarOpen = useRemoteStore((s) => s.sidebarOpen);
  const diffPanelOpen = useRemoteStore((s) => s.diffPanelOpen);
  const sideChatOpen = useRemoteStore((s) => s.sideChatOpen);
  const online = useRemoteStore((s) => s.online);
  const locale = useRemoteStore((s) => s.locale);

  const setSidebarOpen = useRemoteStore((s) => s.setSidebarOpen);
  const setMobileSidebarOpen = useRemoteStore((s) => s.setMobileSidebarOpen);
  const setDiffPanelOpen = useRemoteStore((s) => s.setDiffPanelOpen);
  const setDiffTab = useRemoteStore((s) => s.setDiffTab);
  const setHandoffOpen = useRemoteStore((s) => s.setHandoffOpen);
  const setSideChatOpen = useRemoteStore((s) => s.setSideChatOpen);
  const forkSession = useRemoteStore((s) => s.forkSession);
  const setCommandPaletteOpen = useRemoteStore((s) => s.setCommandPaletteOpen);
  const setThreadFindOpen = useRemoteStore((s) => s.setThreadFindOpen);

  const [forking, setForking] = useState(false);

  const { notes } = useComments();
  const [review,setReview]=useState(false);
  useEffect(()=>{
    const close=()=>setReview(false);
    close();
    window.addEventListener("review-editor",close);
    window.addEventListener(locateComment,close);
    window.addEventListener("review-reply",close);
    return ()=>{
      window.removeEventListener("review-editor",close);
      window.removeEventListener(locateComment,close);
      window.removeEventListener("review-reply",close);
    };
  },[place]);
  const copy = getCopy(locale);
  const desktopEmbed = typeof window !== "undefined" && isDesktopEmbed();

  const workspace =
    place?.kind === "session"
      ? workspaceOfSession(overview, place.session) ??
        overview?.workspaces.find((w) => w.id === place.workspace) ??
        null
      : place?.kind === "draft"
        ? overview?.workspaces.find((w) => w.id === place.workspace) ?? null
        : null;

  const sessionSummary =
    place?.kind === "session"
      ? workspace?.chats.find((c) => c.id === place.session) ?? null
      : null;

  const activeAgent = chat?.agent ?? place?.agent ?? sessionSummary?.agent ?? null;
  const threadTitle =
    place?.kind === "draft"
      ? copy.newThread
      : sessionSummary?.label?.trim() || (place ? copy.untitled : "");

  const canHandoff =
    place?.kind === "session" && projectAgents(overview, workspace?.id).length > 1;

  const changedCount = gitStatus?.files?.length ?? 0;
  const totalAdded = gitStatus?.files?.reduce((acc, f) => acc + (f.additions), 0) ?? 0;
  const totalDeleted = gitStatus?.files?.reduce((acc, f) => acc + (f.deletions), 0) ?? 0;
  const branchLabel =
    gitStatus?.branch ||
    sessionSummary?.branch ||
    (place?.kind === "draft" && place.worktree ? place.branch || "worktree" : null);
  const isLocalWorkspace = Boolean(place?.workspace && !place.workspace.startsWith("ssh://"));
  const canFork = place?.kind === "session" && online;

  const handleOpenSideChat = () => {
    const picked = typeof window !== "undefined" ? window.getSelection?.()?.toString().trim() : "";
    setSideChatOpen(true, picked || undefined);
  };

  const handleFork = async () => {
    if (!canFork || forking) return;
    setForking(true);
    try {
      await forkSession();
    } finally {
      setForking(false);
    }
  };

  return (
    <>
    <header
      className={cn(
        "surface-glass sticky top-0 z-30 flex min-h-[var(--workspace-topbar-height)] shrink-0 items-center justify-between gap-1.5 border-b border-border/75 px-2.5 pt-[env(safe-area-inset-top)] sm:gap-3 sm:px-(--workspace-gutter-start)",
        desktopEmbed && !sidebarOpen && "md:pl-[136px]",
      )}
    >
      {/* Left: Sidebar trigger + T3 Code Breadcrumb */}
      <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2">
        <Button
          variant="ghost"
          size="icon-sm-pill"
          className="q-capsule md:hidden"
          aria-label={copy.toggleSidebar}
          onClick={() => setMobileSidebarOpen(true)}
        >
          <PanelLeftIcon className="size-4" />
        </Button>

        {!sidebarOpen ? (
          <Button
            variant="ghost"
            size="icon-sm-pill"
            className="q-capsule hidden md:inline-flex"
            aria-label={copy.toggleSidebar}
            onClick={() => setSidebarOpen(true)}
          >
            <PanelLeftIcon className="size-4" />
          </Button>
        ) : null}

        <nav aria-label="Breadcrumb" className="min-w-0 flex-1">
          <ol className="flex min-w-0 flex-col items-start text-sm sm:flex-row sm:items-center sm:gap-2">
            {workspace ? (
              <li className="flex min-w-0 max-w-full items-center text-[11px] font-medium text-muted-foreground sm:shrink-0 sm:text-sm">
                <span className="truncate sm:max-w-[200px]">
                  {workspaceTitle(workspace)}
                </span>
              </li>
            ) : null}
            {workspace && threadTitle ? (
              <li aria-hidden="true" className="hidden shrink-0 text-icon-muted/70 sm:block">
                /
              </li>
            ) : null}
            {threadTitle ? (
              <li className="flex min-w-0 max-w-full items-center gap-1.5 font-medium text-foreground">
                {activeAgent ? <AgentIcon agent={activeAgent} /> : null}
                <span className="truncate tracking-[-0.015em]">{threadTitle}</span>
              </li>
            ) : (
              <li className="truncate font-medium text-foreground">{copy.appTitle}</li>
            )}
          </ol>
        </nav>
      </div>

      {/* Right: Workbench quick triggers (Worktree, Fork, Side Q&A) + Liquid Glass Capsule Group */}
      <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
        {place ? (
          <div className="q-capsule-group flex items-center gap-0.5 p-0.5">
            {isLocalWorkspace ? (
              <WorktreeQuickPopover branchLabel={branchLabel} disabled={!online} />
            ) : branchLabel ? (
              <Badge variant="outline" className="hidden max-w-[140px] border-0 px-2 font-mono sm:inline-flex">
                <GitBranchIcon className="size-3 shrink-0 opacity-75" />
                <span className="truncate">{branchLabel}</span>
              </Badge>
            ) : null}

            {place.kind === "session" ? (
              <Button
                variant="ghost-muted"
                size="sm-pill"
                disabled={!canFork || forking}
                title={copy.workbench.forkTitle}
                aria-label={copy.workbench.forkTitle}
                onClick={() => void handleFork()}
                className="h-6.5 px-2"
              >
                {forking ? <Spinner className="size-3" /> : <GitForkIcon className="size-3.5" />}
                <span className="hidden lg:inline">{copy.workbench.fork}</span>
              </Button>
            ) : null}

            {place.kind === "session" ? (
              <Button
                variant={sideChatOpen ? "default" : "ghost-muted"}
                size="sm-pill"
                title={copy.sideChat.title}
                aria-label={copy.sideChat.title}
                onClick={handleOpenSideChat}
                className="h-6.5 px-2"
              >
                <MessageSquareQuoteIcon className="size-3.5" />
                <span className="hidden lg:inline">{copy.sideChat.title}</span>
              </Button>
            ) : null}
          </div>
        ) : null}

        {place ? (
          <div className="q-capsule-group flex items-center gap-0.5 p-0.5 md:hidden">
            {(place?.kind==="session" || notes.length>0) && (
              <Button
                variant="ghost-muted"
                size="icon-sm-pill"
                aria-label={copy.zh ? "收藏" : "Bookmarks"}
                aria-expanded={review}
                onClick={()=>setReview(!review)}
              >
                <MessagesSquare className="size-4" />
              </Button>
            )}
            {place.kind === "session" && checkpoints.length > 0 ? (
              <Button
                variant="ghost-muted"
                size="sm-pill"
                onClick={() => {
                  setDiffTab("checkpoints");
                  setDiffPanelOpen(true);
                }}
                className="hidden h-6.5 px-2.5 sm:inline-flex"
              >
                <HistoryIcon className="size-3.5" />
                <span className="tabular-nums">{checkpoints.length}</span>
              </Button>
            ) : null}

            {canHandoff ? (
              <Button
                variant="ghost-muted"
                size="sm-pill"
                title={copy.handoff.title}
                onClick={() => setHandoffOpen(true)}
                className="hidden h-6.5 px-2.5 sm:inline-flex"
              >
                <ArrowRightLeftIcon className="size-3.5" />
                <span className="hidden lg:inline">{copy.zh ? "接力" : "Handoff"}</span>
              </Button>
            ) : null}

            <Button
              variant="ghost-muted"
              size="icon-sm-pill"
              title={copy.find.open}
              aria-label={copy.find.open}
              onClick={() => setThreadFindOpen(true)}
              className="hidden size-6.5 sm:inline-flex"
            >
              <SearchIcon className="size-3.5" />
            </Button>

            <Button
              variant={diffPanelOpen ? "default" : "ghost-muted"}
              size="sm-pill"
              onClick={() => {
                setDiffTab("changes");
                setDiffPanelOpen(!diffPanelOpen);
              }}
              aria-label={`${copy.zh ? "变更" : "Changes"} (${changedCount})`}
              className="h-9 px-2 sm:h-6.5 sm:px-2.5"
            >
              <GitCompareArrowsIcon className="size-3.5" />
              {changedCount > 0 && <span className="text-xs tabular-nums sm:hidden">{changedCount > 99 ? "99+" : changedCount}</span>}
              {changedCount > 0 ? (
                <span className="hidden items-center gap-1 font-mono text-[11px] tabular-nums sm:inline-flex">
                  {totalAdded > 0 ? (
                    <span className={cn(!diffPanelOpen && "text-diff-addition-foreground")}>+{totalAdded}</span>
                  ) : null}
                  {totalDeleted > 0 ? (
                    <span className={cn(!diffPanelOpen && "text-diff-deletion-foreground")}>-{totalDeleted}</span>
                  ) : null}
                  {totalAdded === 0 && totalDeleted === 0 ? <span>{changedCount}</span> : null}
                </span>
              ) : (
                <span className="hidden sm:inline">{copy.zh ? "变更" : "Diff"}</span>
              )}
            </Button>
          </div>
        ) : null}

        <Button
          variant="ghost"
          size="icon-sm-pill"
          title={copy.searchShort}
          aria-label={copy.searchShort}
          onClick={() => setCommandPaletteOpen(true)}
          className="q-capsule sm:hidden"
        >
          <SearchIcon className="size-4" />
        </Button>

        <MobileHeaderMenu canHandoff={canHandoff} />
      </div>
    </header>
    <InboxBanner />
    <SideChatPanel />
    {review && (place?.kind==="session" || notes.length>0) && (
      <section className="shrink-0 px-2 text-sm md:hidden" aria-label={copy.zh ? "收藏" : "Bookmarks"}>
        <CommentIndex zh={copy.zh} />
      </section>
    )}
    </>
  );
}
