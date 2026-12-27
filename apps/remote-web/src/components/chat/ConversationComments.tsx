//! Keeps shared discussion threads beside the messages they reference.
import {
  passage,
  ReviewPopup,
  trackSelection,
} from "./SentenceReview";
import {
  Bookmark,
  MessageSquareQuote,
  CornerDownLeft,
  X,
  GitFork,
  Check,
  CornerDownRight,
  MessageSquarePlus,
  ChevronRight,
  Trash2,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRemoteStore, useWorkspaceApi } from "~/transport/store";

import { useSyncedComments } from "~/transport/comments";
import {
  formatComment,
  type Note,
} from "./commentModel";
import {
  hasCommentReply,
  showCommentReply,
  submitComments,
  insertQuote,
} from "./commentActions";
export { formatComment, type Note };
export const locateComment = "locate-conversation-comment";
const button =
  "inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs text-muted-foreground hover:bg-secondary hover:text-foreground cursor-pointer";

// Row keys locate the message; the offset distinguishes repeated phrases within it.
export function highlightSource(root: HTMLElement, note: Note) {
  if (!CSS.highlights) return;
  CSS.highlights.delete("comment-source");
  const range = sourceRange(root, note);
  if (range) CSS.highlights.set("comment-source", new Highlight(range));
}
function sourceRange(root: HTMLElement, note: Pick<Note, "offset" | "quote">) {
  const text = root.textContent ?? "";
  if (!note.quote) return;
  let start = note.offset ?? 0;
  if (!text.startsWith(note.quote, start)) {
    start = text.indexOf(note.quote);
    if (start < 0 || text.indexOf(note.quote, start + 1) >= 0) return;
  }
  const end = start + note.quote.length;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let pos = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const next = pos + (node.textContent?.length ?? 0);
    if (pos <= start && start < next) range.setStart(node, start - pos);
    if (end <= next) {
      range.setEnd(node, end - pos);
      return range;
    }
    pos = next;
  }
}

export function useComments() {
  return useSyncedComments<Note>();
}
type Discussion = ReturnType<typeof useComments>;

function ReplyLink({ note, zh }: { note: Note; zh: boolean }) {
  const api = useWorkspaceApi();
  const linked = useRemoteStore((s) => hasCommentReply(note, s.rows));
  return (
    <>
      {linked && (
        <button className={button} onClick={() => showCommentReply(note, api)}>
          {zh ? "查看回答" : "View answer"}
        </button>
      )}
      {note.forkSession && (
        <button
          className={button}
          onClick={() => {
            const state = api.getState();
            state.selectSession(note.forkSession!, state.place ?? undefined);
          }}
        >
          {zh ? "查看分支" : "Open fork"}
        </button>
      )}
    </>
  );
}

export function CommentIndex({
  zh,
  open = true,
  toggle,
}: {
  zh: boolean;
  open?: boolean;
  toggle?: () => void;
}) {
  const notes = useComments().notes.filter(n=>n.highlight);
  const insert = zh ? "插入对话" : "Insert into chat";
  return <div className="mb-2 max-h-[40vh] shrink-0 overflow-y-auto border-b pb-2">
    <button type="button" className="flex h-8 w-full items-center gap-2 rounded-lg px-2 text-[13px] hover:bg-secondary" aria-expanded={open} onClick={toggle} disabled={!toggle}>
      <Bookmark size={16}/>{zh?"收藏":"Bookmarks"}<span className="rounded-full bg-secondary px-1.5 text-xs">{notes.length}</span>
      {toggle && <ChevronRight size={13} className={open?"rotate-90":""}/>}
    </button>
    {open && notes.map(note=><div key={note.id} className="flex items-center rounded-lg hover:bg-secondary">
      <button className="flex min-w-0 flex-1 items-center gap-2 px-2 py-2 text-left" title={note.quote}
        onClick={()=>window.dispatchEvent(new CustomEvent(locateComment,{detail:note}))}>
        <Bookmark size={14} className="shrink-0 fill-current text-amber-500"/><span className="truncate">{note.quote}</span>
      </button>
      <button className={button} title={insert} aria-label={insert} onClick={()=>insertQuote(note.messages[0] || note.quote)}><CornerDownLeft size={16} className="text-blue-500"/></button>
    </div>)}
  </div>;
}
export function CommentedMessage({
  message = false,
  sourceOnly = false,
  children,
  group,
  discussion,
  zh,
}: {
  message?: boolean;
  sourceOnly?: boolean;
  children: ReactNode;
  group: string;
  discussion: Discussion;
  zh: boolean;
}) {
  const api = useWorkspaceApi();
  const [deleting, setDeleting] = useState<string>();
  const [editor, setEditor] = useState<{
    quote: string;
    offset?: number;
    reply?: string;
  } | null>(null);
  const [target, setTarget] = useState<{
    quote: string;
    offset: number;
    range: Range;
    rendered: string;
  }>();
  const [text, setText] = useState("");
  const { notes, save } = discussion;
  const source = useRef<HTMLDivElement>(null);
  const pins = useRef(new Map<string, HTMLButtonElement>());
  useEffect(() => {
    if (!pins.current.size || !CSS.highlights || !source.current) return;
    const root = source.current;
    const position = () => {
      let bottom = 0;
      const anchors = notes
        .filter((n) => pins.current.has(n.id))
        .sort((a, b) => (a.offset ?? 0) - (b.offset ?? 0));
      for (const note of anchors) {
        const rect = sourceRange(root, note)?.getClientRects()[0];
        const pin = pins.current.get(note.id)!;
        const top = Math.max(
          bottom,
          rect ? rect.top - root.getBoundingClientRect().top : 0,
        );
        pin.style.top = top + "px";
        bottom = top + 18;
      }
    };
    const observer = new ResizeObserver(position);
    observer.observe(root);
    const ranges = notes
      .filter((n) => n.group === group && n.highlight)
      .map((n) => sourceRange(root, n))
      .filter((range) => range !== undefined);
    if (!ranges.length) return () => observer.disconnect();
    const marks = CSS.highlights.get("saved-review") ?? new Highlight();
    ranges.forEach((r) => marks.add(r));
    CSS.highlights.set("saved-review", marks);
    return () => {
      observer.disconnect();
      ranges.forEach((r) => marks.delete(r));
    };
  }, [group, notes, children]);
  function close() {
    if (target) window.getSelection()?.removeAllRanges();
    setEditor(null);
    setText("");
    setTarget(undefined);
  }
  function choose() {
    if (!message || editor || !source.current) return;
    const picked = passage(source.current);
    if (!picked) return;
    const range = sourceRange(source.current,picked);
    if (!range) return;
    window.dispatchEvent(new Event("review-editor"));
    setTarget({...picked,range});
  }
  const form = editor && (
    <form
      className={
        editor.reply
          ? "my-2 rounded-xl border bg-card p-2"
          : "w-72 max-w-full p-1"
      }
      onSubmit={(e) => {
        e.preventDefault();
        const message = text.trim();
        if (!message) return;
        if (!editor.reply) {
          insertQuote(editor.quote,message,api);
          close();
          return;
        }
        if (save(all => all.map(n => n.id === editor.reply ? {...n,messages:[...n.messages,message]} : n))) close();
      }}
    >
      <textarea
        autoFocus
        rows={2}
        className="w-full resize-y p-2 text-sm outline-none"
        placeholder={
          editor.reply
            ? zh
              ? "写回复"
              : "Write a reply"
            : zh
              ? "写评论"
              : "Write a comment"
        }
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="flex justify-end gap-2">
        <button
          type="button"
          className={button}
          onClick={() => {
            close();
          }}
        >
          {zh ? "取消" : "Cancel"}
        </button>
        <button
          className="cursor-pointer rounded-md bg-foreground px-2.5 py-1 text-xs text-background disabled:opacity-40"
          disabled={!text.trim()}
        >
          {!editor.reply && <CornerDownLeft size={13} className="mr-1 inline" />}
          {editor.reply
            ? zh
              ? "回复"
              : "Post reply"
            : zh
              ? "插入对话"
              : "Insert into chat"}
        </button>
      </div>
    </form>
  );
  const add = zh ? "添加评论" : "Add comment";
  return (
    <div className="group/comment relative">
      <div
        ref={source}
        onTouchEnd={() => requestAnimationFrame(() => choose())}
        onMouseDown={(e) => {
          if (message && !editor && e.button === 0)
            trackSelection(e, () => choose());
        }}
        onMouseUp={() => choose()}
        onKeyUp={() => choose()}
      >
        {children}
      </div>
      {target && (
        <ReviewPopup range={target.range} close={close} label={add}>
          {editor ? (
            form
          ) : (
            <>
              <button
                className={button}
                onClick={() =>
                  setEditor({ quote: target.rendered, offset: target.offset })
                }
              >
                <MessageSquarePlus size={14} />
                {add}
              </button>
              <button
                className={button}
                onClick={() => {
                  const { quote, offset } = target;
                  if (
                    save((all) => [
                      ...all,
                      {
                        id: crypto.randomUUID(),
                        group,
                        quote,
                        offset,
                        messages: [target.rendered],
                        resolved: false,
                        highlight: true,
                      },
                    ])
                  )
                    close();
                }}
              >
                <Bookmark size={14} />
                {zh ? "高亮收藏" : "Highlight"}
              </button>
              <button
                className={button}
                aria-label={zh ? "取消选中" : "Clear selection"}
                onClick={close}
              >
                <X size={14} />
              </button>
            </>
          )}
        </ReviewPopup>
      )}
      {notes
        .filter((n) => n.group === group && !!n.source === sourceOnly)
        .map((n) =>
          n.highlight ? (
            <button
              key={n.id}
              ref={(pin) => {
                if (pin) pins.current.set(n.id, pin);
                else pins.current.delete(n.id);
              }}
              data-comment={n.id}
              className="absolute -left-4 top-0 cursor-pointer rounded p-0.5 text-amber-500 hover:bg-amber-400/15"
              aria-label={zh ? "取消收藏" : "Remove highlight"}
              title={n.quote}
              onClick={() =>
                save((all) => all.filter((item) => item.id !== n.id))
              }
            >
              <Bookmark size={14} fill="currentColor" />
            </button>
          ) : (
            <div
              key={n.id}
              data-comment={n.id}
              className="review-card my-1 rounded-2xl border bg-card px-3 py-2 text-[13px] focus:ring-2 focus:ring-blue-400 focus:outline-none"
              tabIndex={-1}
            >
              <div className="flex items-center gap-2">
                <blockquote
                  className="min-w-0 flex-1 truncate border-l-2 border-blue-400 pl-2 text-xs text-muted-foreground"
                  title={n.quote}
                >
                  {n.quote}
                </blockquote>
                <button
                  disabled={editor?.reply === n.id}
                  className={button}
                  onClick={() =>
                    save((all) =>
                      all.map((item) =>
                        item.id === n.id
                          ? { ...item, resolved: !item.resolved }
                          : item,
                      ),
                    )
                  }
                >
                  <Check size={13} />
                  {n.resolved
                    ? zh
                      ? "重新打开"
                      : "Reopen"
                    : zh
                      ? "解决"
                      : "Resolve"}
                </button>
              </div>
              <ReplyLink note={n} zh={zh} />
              {!n.resolved && (
                <>
                  {n.messages.map((m, i) => (
                    <p
                      key={i}
                      className="flex gap-1.5 py-1 whitespace-pre-wrap break-all"
                    >
                      {i > 0 && (
                        <CornerDownRight
                          size={14}
                          className="shrink-0 text-muted-foreground"
                        />
                      )}
                      {m}
                    </p>
                  ))}
                  <div className="flex flex-wrap gap-1">
                    <button
                      className={button}
                      disabled={!!editor}
                      onClick={() => setEditor({ quote: n.quote, reply: n.id })}
                    >
                      {zh ? "回复" : "Reply"}
                    </button>
                    <button
                      className={button}
                      onClick={() => submitComments([n], false, api)}
                    >
                      <MessageSquareQuote size={13} />
                      {zh ? "插入对话" : "Insert into chat"}
                    </button>
                    <button
                      className={button}
                      onClick={() => submitComments([n], true, api)}
                    >
                      <GitFork size={13} />
                      {zh ? "独立分支" : "Fork discussion"}
                    </button>
                    {deleting === n.id ? (
                      <div
                        className="ml-auto flex items-center gap-1"
                        onKeyDown={(e) => {
                          if (e.key === "Escape") setDeleting(undefined);
                        }}
                      >
                        <button
                          autoFocus
                          className={button}
                          onClick={() => setDeleting(undefined)}
                        >
                          {zh ? "取消" : "Cancel"}
                        </button>
                        <button
                          className={button + " text-destructive"}
                          onClick={() => {
                            if (
                              save((all) =>
                                all.filter((item) => item.id !== n.id),
                              )
                            ) {
                              setDeleting(undefined);
                              if (editor?.reply === n.id) close();
                            }
                          }}
                        >
                          {zh ? "确认删除" : "Confirm deletion"}
                        </button>
                      </div>
                    ) : (
                      <button
                        className={button + " ml-auto"}
                        aria-label={zh ? "删除评论" : "Delete comment"}
                        onClick={() => setDeleting(n.id)}
                      >
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>
                  {editor?.reply === n.id && form}
                </>
              )}
            </div>
          ),
        )}
    </div>
  );
}
