//! Keeps the visible conversation stable during streaming, resizing and virtual row measurement.
import { useWorkspaceApi } from "~/transport/store";
import { visibleTimer } from "~/lib/visibleTimer";
import { observeElementRect, useVirtualizer } from "@tanstack/react-virtual";
import { timelineCache } from "~/lib/timelineCache";
import { atTimelineEnd, keepFollowing } from "./timelineScroll";
import {contextDivider} from "~/lib/conversation";
import {CommentedMessage,highlightSource,locateComment,useComments} from "./ConversationComments";
import { UserText } from "./ElementTag";
import {
  ArrowDownIcon,
  ListChecksIcon,
  ChevronRightIcon,
  CheckIcon,
  ClockIcon,
  CopyIcon,
  RotateCcwIcon,
  XIcon,
} from "lucide-react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { AssistantBlocks } from "~/components/chat/AssistantBlocks";
import { ThreadFindBar } from "~/components/chat/ThreadFindBar";
import { WorkLogGroup } from "~/components/chat/WorkLog";
import type { OpenChange } from "./ChangeCard";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/primitives";
import { getCopy } from "~/lib/i18n";
import {
  matchCheckpointsToGroups,
  type CheckpointItem,
  type GroupedTimelineItem,
  type TranscriptRow,
} from "~/lib/protocol";
import { cn } from "~/lib/utils";
import { isDesktopEmbed } from "~/transport/link";

import { placeKey, useRemoteStore } from "~/transport/store";


function ImagePreview({ id, label }: { id: string; label: string }) {
  const read = useRemoteStore((s) => s.preview);
  const [preview, setPreview] = useState<Blob | null>(null);
  const [src, setSrc] = useState("");
  const [loading, setLoading] = useState(() =>
    typeof window !== "undefined" && isDesktopEmbed() && typeof IntersectionObserver === "undefined"
  );
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const node = button.current;
    if (!node || !isDesktopEmbed()) return;
    if (typeof IntersectionObserver === "undefined") {
      setLoading(true);
      return;
    }
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      setLoading(true);
    }, {rootMargin: "160px"});
    observer.observe(node);
    return () => observer.disconnect();
  }, [id, read]);

  useEffect(() => {
    if (!preview) {
      setSrc("");
      return;
    }
    const url = URL.createObjectURL(preview);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [preview]);

  useEffect(() => {
    if (!loading) return;
    let active = true;
    void read(id).then(blob => {
      if (active) setPreview(blob);
    }, () => { if (active) setPreview(null); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [loading, read, id]);

  return (
    <button
      type="button"
      ref={button}
      aria-busy={loading}
      disabled={loading}
      className="min-h-10 cursor-pointer text-xs underline underline-offset-2"
      onClick={() => src ? setPreview(null) : setLoading(true)}
    >
      {src ? (
        <img loading="lazy" decoding="async" src={src} alt={label} className="max-h-[65vh] max-w-full rounded-xl object-contain" />
      ) : loading ? <Spinner /> : label}
    </button>
  );
}

const UserBubble = memo(function UserBubble({
  row,
  checkpoint,
  onViewDiff,
  onRevert,
}: {
  row: TranscriptRow;
  checkpoint?: CheckpointItem;
  onViewDiff: (cp: CheckpointItem) => void;
  onRevert: (cp: CheckpointItem) => void;
}) {
  const locale = useRemoteStore((s) => s.locale);
  const copy = getCopy(locale);
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    if (!row.text) return;
    try {
      await navigator.clipboard.writeText(row.text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      // Ignore clipboard failures.
    }
  };

  const [message,...context]=(row.text??"").split(contextDivider);
  const adds = checkpoint?.additions ?? checkpoint?.insertions ?? 0;
  const dels = checkpoint?.deletions ?? 0;
  const cpStat = checkpoint
    ? !checkpoint.afterRef
      ? copy.checkpoints.inProgress
      : checkpoint.filesChanged > 0
        ? copy.checkpoints.stats(checkpoint.filesChanged, adds, dels)
        : copy.checkpoints.noChanges
    : null;

  return (
    <div className="group/user flex min-w-0 flex-col gap-1.5 py-1.5">
      <div
        className={cn(
          "relative w-full min-w-0 rounded-[13px] border border-input bg-card py-2 ps-3 text-[14.5px] leading-relaxed text-message-foreground whitespace-pre-wrap [overflow-wrap:anywhere] select-text",
          checkpoint ? "pe-[68px]" : "pe-10",
          row.status === "sending" && "opacity-75",
        )}
      >
        {row.images ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs">{copy.queue.imagesCount(row.images)}</span>
            {row.imageIds?.map((id, index) => (
              <ImagePreview key={id} id={id} label={`${copy.composer.previewImage} ${index + 1}`} />
            ))}
          </div>
        ) : null}
        <UserText text={message}/>
        {context.length>0&&<details className="mt-1 text-xs"><summary className="cursor-pointer text-muted-foreground">{copy.zh?"分支上下文":"Branch context"}</summary>{context.join(contextDivider)}</details>}
        <div className="absolute end-1.5 top-1.5 flex items-center text-muted-foreground select-none">
        {row.text ? (
          <button
            type="button"
            title={copied ? copy.timeline.copied : copy.timeline.copy}
            aria-label={copied ? copy.timeline.copied : copy.timeline.copy}
            onClick={() => void handleCopy()}
            className="grid size-7 cursor-pointer place-items-center rounded-md transition-colors hover:bg-accent hover:text-foreground"
          >
            {copied ? <CheckIcon className="size-3.5 text-success" /> : <CopyIcon className="size-3.5" />}
          </button>
        ) : null}
        {checkpoint && (
            <button
              type="button"
              title={copy.checkpoints.revert}
              aria-label={copy.checkpoints.revert}
              onClick={() => onRevert(checkpoint)}
              className="grid size-7 cursor-pointer place-items-center rounded-md hover:bg-accent hover:text-foreground"
            >
              <RotateCcwIcon className="size-3.5" />
            </button>
        )}
        </div>
      </div>
      {checkpoint && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-1 text-xs text-muted-foreground tabular-nums">
          <ClockIcon className="size-3.5" />
          <span>{copy.checkpoints.turn(checkpoint.seq)} · {cpStat}</span>
          <button type="button" onClick={() => onViewDiff(checkpoint)}
            className="cursor-pointer font-medium text-secondary-label underline-offset-2 hover:underline">
            {copy.checkpoints.viewDiff}
          </button>
        </div>
      )}
    </div>
  );
});

const TodosCard = memo(function TodosCard({ row }: { row: TranscriptRow }) {
  const locale = useRemoteStore((s) => s.locale);
  const copy = getCopy(locale);
  const todos = row.todos ?? [];
  const done = todos.filter((t) => t.state === "completed").length;

  return (
    <details open className="my-2 rounded-[16px] border border-border bg-card px-4 py-3">
      <summary className="group flex cursor-pointer list-none items-center gap-2 text-xs font-medium tabular-nums [&::-webkit-details-marker]:hidden">
        <ListChecksIcon className="size-4 text-muted-foreground" />
        {copy.timeline.todos(done, todos.length)}
        <span className="ml-auto h-1 w-16 overflow-hidden rounded-full bg-secondary">
          <span className="block h-full origin-left rounded-full bg-info motion-safe:transition-transform" style={{ transform: `scaleX(${done / (todos.length || 1)})` }} />
        </span>
        <ChevronRightIcon className="rail-chevron size-3.5 text-muted-foreground group-open:rotate-90" />
      </summary>
      <ul className="mt-2 space-y-1.5">
        {todos.map((todo, idx) => {
          const isDone = todo.state === "completed";
          const active = todo.state === "running" || todo.state === "in_progress";
          const isCancelled = todo.state === "cancelled";
          return (
            <li
              key={idx}
              className={cn(
                "flex items-start gap-2 text-[13px] leading-snug",
                active && "font-medium text-info",
                (isDone || isCancelled) && "text-muted-foreground line-through",
              )}
            >
              {active ? <span className="mt-0.5 grid size-4 shrink-0 place-items-center rounded-full bg-info/15"><span className="size-2 rounded-full bg-info" /></span> : <span
                className={cn(
                  "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border",
                  isDone
                    ? "border-success bg-success/15 text-success"
                    : isCancelled
                      ? "border-border bg-muted text-muted-foreground"
                      : "border-input bg-background",
                )}
              >
                {isDone ? <CheckIcon className="size-2.5 stroke-[2.5]" /> : null}
                {isCancelled ? <XIcon className="size-2.5" /> : null}
              </span>}
              <span className="min-w-0 flex-1">{todo.text}</span>
            </li>
          );
        })}
      </ul>
    </details>
  );
});

const TimelineGroupRow = memo(function TimelineGroupRow({
  group,
  checkpoint,
  isMatched,
  isActiveMatch,
  onViewDiff,
  onRevert,
  onPreviewFile,
}: {
  group: GroupedTimelineItem;
  checkpoint?: CheckpointItem;
  isMatched: boolean;
  isActiveMatch: boolean;
  onViewDiff: (cp: CheckpointItem) => void;
  onRevert: (cp: CheckpointItem) => void;
  onPreviewFile: OpenChange;
}) {
  const wrapClass = cn(
    "rounded-[16px] transition-[background-color,box-shadow] duration-150",
    isActiveMatch
      ? "bg-warning/10 ring-1 ring-warning/50 px-2 -mx-2"
      : isMatched
        ? "bg-warning/5 px-2 -mx-2"
        : undefined,
  );

  if (group.kind === "human") {
    return (
      <div data-group-key={group.key} className={wrapClass}>
        <UserBubble
          row={group.rows[0]}
          checkpoint={checkpoint}
          onViewDiff={onViewDiff}
          onRevert={onRevert}
        />
      </div>
    );
  }
  if (group.kind === "assistant") {
    const blocks = group.rows[0]?.blocks ?? [];
    if (!blocks.length) return null;
    return (
      <div data-group-key={group.key} className={cn("px-1 py-2", wrapClass)}>
        <AssistantBlocks blocks={blocks} />
      </div>
    );
  }
  if (group.kind === "todos") {
    return (
      <div data-group-key={group.key} className={wrapClass}>
        <TodosCard row={group.rows[0]} />
      </div>
    );
  }
  return (
    <div data-group-key={group.key} className={cn(wrapClass, "select-none")}>
      <WorkLogGroup rows={group.rows} onPreviewFile={onPreviewFile} />
    </div>
  );
});

function WorkingTimerRow({ running }: { running: boolean }) {
  const locale = useRemoteStore((s) => s.locale);
  const copy = getCopy(locale);
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (!running) {
      setElapsed(0);
      return;
    }
    return visibleTimer(document, setElapsed);
  }, [running]);

  if (!running) return null;

  return (
    <div className="select-none flex items-center gap-2 py-2 text-[13px] tabular-nums">
      <span className="live-tool-shine select-none font-medium">
        {copy.timeline.working(elapsed > 0 ? elapsed : undefined)}
      </span>
    </div>
  );
}

export function MessagesTimeline() {
  const workspaceApi = useWorkspaceApi();
  const place = useRemoteStore((s) => s.place);
  const rows = useRemoteStore((s) => s.rows);
  const running = useRemoteStore((s) => Boolean(s.chat?.running));
  const checkpointThrough = useRemoteStore((s) => s.chat?.checkpointThrough);
  const loadingThread = useRemoteStore((s) => s.loadingThread);
  const checkpoints = useRemoteStore((s) => s.checkpoints);
  const locale = useRemoteStore((s) => s.locale);
  const threadFindQuery = useRemoteStore((s) => s.threadFindQuery);
  const threadFindIndex = useRemoteStore((s) => s.threadFindIndex);
  const setPreviewFilePath = useRemoteStore((s) => s.setPreviewFilePath);
  const openCheckpointDiff = useRemoteStore((s) => s.openCheckpointDiff);
  const setCheckpointRevertTarget = useRemoteStore((s) => s.setCheckpointRevertTarget);

  const copy = getCopy(locale);
  const threadKey = placeKey(place);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const previousTop = useRef(0);
  const previousHeight = useRef(0);
  const followRef = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const groupRows = useMemo(timelineCache, [threadKey]);
  const groups = useMemo(() => groupRows(rows), [groupRows, rows]);
  const virtual = groups.length > 48;
  const viewport = useVirtualizer({
    // Measure short threads too so switching to a windowed list keeps the reader's anchor.
    count: groups.length,
    getScrollElement: () => scrollerRef.current,
    getItemKey: useCallback((index: number) => threadKey + ":" + groups[index].key, [groups, threadKey]),
    // Overestimating short rows shortens a scrollbar drag as unvisited history is measured.
    estimateSize: (index) => {
      const {kind, rows} = groups[index];
      if (kind === "steps") return 36;
      if (kind === "human" && !rows[0]?.images) return 76;
      const blocks = rows[0]?.blocks;
      if (blocks?.length === 1 && blocks[0].kind === "paragraph") return 66;
      return 120;
    },
    // A hidden IDE pane reports zero for every size. Keep the last visible layout
    // so reopening the pane does not remove all its rows or reset the scroll offset.
    observeElementRect: (list, update) => observeElementRect(list, (rect) => {
      if (rect.height) update(rect);
    }),
    measureElement: (node, entry, list) => {
      const height = entry?.borderBoxSize?.[0]?.blockSize ?? node.getBoundingClientRect().height;
      if (height || list.scrollElement?.clientHeight) return height;
      const index = list.indexFromElement(node);
      return list.itemSizeCache.get(list.options.getItemKey(index)) ?? list.options.estimateSize(index);
    },
    overscan: 6,
    gap: 4,
  });
  viewport.shouldAdjustScrollPositionOnItemSizeChange = (item, _, instance) =>
    !followRef.current && item.end < (instance.scrollOffset ?? 0);
  const items = viewport.getVirtualItems();
  const start = virtual ? (items[0]?.index ?? 0) : 0;
  const last = items.at(-1);
  const visibleGroups = virtual ? groups.slice(start, last ? last.index + 1 : 0) : groups;
  const followTail = useCallback(() => {
    const el = scrollerRef.current;
    if (!el || !followRef.current || !el.clientHeight) return;
    if (!atTimelineEnd(el)) el.scrollTop = el.scrollHeight;
    previousTop.current = el.scrollTop;
    previousHeight.current = el.scrollHeight;
  }, []);
  useLayoutEffect(() => {
    previousTop.current = 0;
    followRef.current = true;
    setShowJump(false);
    const el = scrollerRef.current;
    if (!el?.firstElementChild) return;
    // A deferred scroll would paint the old offset for a frame after a reflow.
    const observer = new ResizeObserver(followTail);
    observer.observe(el);
    observer.observe(el.firstElementChild);
    followTail();
    return () => observer.disconnect();
  }, [threadKey, followTail]);

  const discussion = useComments();
  const byGroup = useMemo(() => {
    const index = new Map<string, typeof discussion.notes>();
    for (const note of discussion.notes) {
      const list = index.get(note.group);
      if (list) list.push(note);
      else index.set(note.group, [note]);
    }
    return index;
  }, [discussion.notes]);
  useEffect(()=>()=>{CSS.highlights?.delete("comment-source")},[threadKey]);
  useEffect(() => {
    const jump = (event: Event) => {
      const {id,group} = (event as CustomEvent).detail;
      const index = groups.findIndex(g => g.key === group);
      if (index < 0) {
        workspaceApi.getState().toast(copy.zh ? "未找到原消息" : "Original message unavailable", "error");
        return;
      }
      followRef.current = false;
      if (virtual) viewport.scrollToIndex(index, { align: "center" });
      requestAnimationFrame(() => {
        const card = scrollerRef.current?.querySelector<HTMLElement>(`[data-comment="${CSS.escape(id)}"]`);
        const source=card?.parentElement?.querySelector<HTMLElement>("[data-group-key]");
        if(source)highlightSource(source,(event as CustomEvent).detail);
        card?.focus({preventScroll:true});
        card?.scrollIntoView({block:"center"});
      });
    };
    const reply = (event: Event) => {
      const group = (event as CustomEvent<string>).detail;
      const index = groups.findIndex(g => g.key === group);
      if (index < 0) return;
      followRef.current = false;
      if (virtual) viewport.scrollToIndex(index, { align: "center" });
      requestAnimationFrame(() => {
        const row = scrollerRef.current?.querySelector<HTMLElement>(`[data-group-key="${CSS.escape(group)}"]`);
        row?.scrollIntoView({block:"center"});
        row?.animate([{ backgroundColor:"rgba(70,145,255,.22)" },{ backgroundColor:"transparent" }], 1500);
      });
    };
    window.addEventListener("review-reply", reply);
    window.addEventListener(locateComment, jump);
    return () => {
      window.removeEventListener("review-reply", reply);
      window.removeEventListener(locateComment, jump);
    };
  }, [groups, copy.zh]);
  const cpMap = useMemo(
    () => matchCheckpointsToGroups(
      groups, checkpoints.filter((cp) => cp.seq <= (checkpointThrough ?? Infinity)),
    ),
    [groups, checkpoints, checkpointThrough],
  );

  const requestFind = useRemoteStore(s => s.requestFind);
  const result = useRemoteStore(s => s.findResult);
  const session = place?.kind === "session" ? place.session : null;
  const query = threadFindQuery.trim();
  const online = useRemoteStore(s => s.online);
  useEffect(() => {
    if (!session || !query || !online) return;
    const timer = window.setTimeout(() => requestFind(session, query), 110);
    return () => window.clearTimeout(timer);
  }, [session, query, online, requestFind]);
  const lastSearch = useRef(0);
  useEffect(() => {
    if (!query || !session || !online || !result || result.session !== session || result.query !== query) return;
    const timer = window.setTimeout(() => {
      lastSearch.current = Date.now();
      requestFind(session, query);
    }, Math.max(300, 1000 - (Date.now() - lastSearch.current)));
    return () => window.clearTimeout(timer);
  }, [rows, session, query, online, requestFind]);
  const matchedKeys = useMemo(() => {
    if (!query || !result || result.query !== query || result.session !== session) return [];
    const hits = new Set(result.keys);
    return groups.filter(g => g.rows.some(r => hits.has(r.key))).map(g => g.key);
  }, [groups, query, result, session]);

  const matchedSet = useMemo(() => new Set(matchedKeys), [matchedKeys]);
  const activeMatchKey =
    matchedKeys.length > 0 ? matchedKeys[Math.min(threadFindIndex, matchedKeys.length - 1)] : null;

  useLayoutEffect(() => {
    if (!activeMatchKey) return;
    followRef.current = false;
    const index = groups.findIndex(group => group.key === activeMatchKey);
    if (virtual && index >= 0) viewport.scrollToIndex(index, { align: "center" });
    else scrollerRef.current?.querySelector<HTMLElement>(
      `[data-group-key="${CSS.escape(activeMatchKey)}"]`,
    )?.scrollIntoView({ block: "center" });
  }, [activeMatchKey, threadFindIndex, virtual, viewport]);

  useLayoutEffect(followTail, [groups, running, items, followTail]);

  const handleViewDiff = useCallback(
    (cp: CheckpointItem) => {
      void openCheckpointDiff(cp);
    },
    [openCheckpointDiff],
  );

  const handleRevert = useCallback(
    (cp: CheckpointItem) => {
      setCheckpointRevertTarget(cp);
    },
    [setCheckpointRevertTarget],
  );

  const handlePreviewFile = useCallback<OpenChange>(
    (path, line, change) => {
      if (window.matchMedia("(min-width:768px)").matches) {
        const link = new CustomEvent("workspace-link", { detail: { file: path, line, change }, cancelable: true });
        if (!window.dispatchEvent(link)) return;
      }
      setPreviewFilePath(path);
    },
    [setPreviewFilePath],
  );

  const handleScroll = () => {
    const el = scrollerRef.current;
    if (!el?.clientHeight) return;
    const layoutChanged = previousHeight.current !== el.scrollHeight;
    previousHeight.current = el.scrollHeight;
    const nearBottom = keepFollowing(followRef.current, layoutChanged ? 0 : previousTop.current, el);
    previousTop.current = el.scrollTop;
    followRef.current = nearBottom;
    setShowJump(!nearBottom && rows.length > 0);
  };

  const jumpToBottom = () => {
    const el = scrollerRef.current;
    if (!el) return;
    followRef.current = true;
    setShowJump(false);
    el.scrollTop = el.scrollHeight;
  };

  return (
    <div className="relative min-h-0 flex-1 overflow-hidden">
      <ThreadFindBar totalMatches={matchedKeys.length} />
      <div
        ref={scrollerRef}
        onScroll={handleScroll}
        onTouchMove={() => { followRef.current = false; }}
        onWheel={(event) => {
          // WebKit may deliver the next animation frame before the scroll event.
          if (event.deltaY < 0) followRef.current = false;
        }}
        className="topbar-scroll-fade h-full overflow-y-auto [overflow-anchor:none] px-(--workspace-gutter-start) pt-5 pb-6"
      >
        <div className="chat-content-lane space-y-1"
          onClickCapture={e => {
            if (!(e.target instanceof Element && e.target.closest(".work-log :is(button[aria-expanded],summary)"))) return;
            // Expanding a step is an explicit request to read here, even when the thread was following the tail.
            followRef.current = false;
            requestAnimationFrame(() => {
              const el = scrollerRef.current;
              if (!el?.clientHeight) return;
              followRef.current = atTimelineEnd(el);
              setShowJump(!followRef.current);
            });
          }}
          onMouseDown={(e) => {
            // WebKit can start a drag in a non-selectable row and extend into the next message.
            if (e.target === e.currentTarget ||
                (e.target instanceof Element && e.target.closest(".select-none,.select-text")?.classList.contains("select-none"))) {
              e.preventDefault();
            }
          }}
        >
          {loadingThread && groups.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
              <Spinner className="size-3.5" />
              <span>{copy.timeline.loadingThread}</span>
            </div>
          ) : groups.length === 0 && !running ? (
            <div className="py-16 text-center text-sm text-muted-foreground">
              {copy.timeline.emptyConversation}
            </div>
          ) : null}

          {virtual && start > 0 && <div style={{height: items[0].start - 4}} />}
          {visibleGroups.map((group, offset) => {
            const row = (
            <TimelineGroupRow
              group={group}
              checkpoint={cpMap.get(group.key)}
              isMatched={matchedSet.has(group.key)}
              isActiveMatch={activeMatchKey === group.key}
              onViewDiff={handleViewDiff}
              onRevert={handleRevert}
              onPreviewFile={handlePreviewFile}
            />
            );
            const content = place?.kind === "session" && (group.kind === "human" || group.kind === "assistant") && group.rows[0]?.status !== "sending" ? (
              <CommentedMessage message group={group.key} discussion={{save: discussion.save, notes: byGroup.get(group.key) ?? []}} zh={copy.zh}>
                {row}
              </CommentedMessage>
            ) : row;
            return <div key={threadKey + ":" + group.key} ref={viewport.measureElement} data-index={start + offset}>{content}</div>;
          })}
          {virtual && last && last.index < groups.length - 1 &&
            <div style={{height: Math.max(0, viewport.getTotalSize() - last.end - 4)}} />}

          <WorkingTimerRow running={running} />
        </div>
      </div>

      {/* Floating Liquid Glass "Jump to latest" pill */}
      {showJump ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
          <Button
            variant="glass"
            size="sm-pill"
            onClick={jumpToBottom}
            className="pointer-events-auto shadow-md"
          >
            <ArrowDownIcon className="size-3.5" />
            <span>{copy.timeline.latest}</span>
          </Button>
        </div>
      ) : null}
    </div>
  );
}
