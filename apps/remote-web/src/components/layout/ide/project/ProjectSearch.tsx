//! Finds text across the working tree and dirty tabs, with a separate review step for replacement.
import { useEffect, useRef, useState } from "react";
import { CaseSensitive, Regex, WholeWord, Search, Replace } from "lucide-react";
import { IdeFile } from "../../IdeFile";
import type { DocumentsModel } from "../useDocuments";
import { invokeIde } from "./native";
import { rangeAt } from "./positions";
import { ToolDialog } from "./ToolDialog";
import type { Preview } from "./PreviewEdits";

type Hit = { path: string; line: number; column: number; end: number; text: string; replacement?: string };
type Results = { hits: Hit[]; truncated: boolean };
const location = (hit: Hit) => ({ path: hit.path, range: rangeAt(hit.line, hit.column, hit.end) });
const empty = { hits: [], truncated: false };

export function ProjectSearch({
  root,
  zh,
  docs,
  replace,
  close,
  preview,
}: {
  root: string;
  zh: boolean;
  docs: DocumentsModel;
  replace: boolean;
  close: () => void;
  preview: (next: Preview) => void;
}) {
  const [query, setQuery] = useState(() => {
    const state = docs.editing?.state;
    const selection = state?.selection.main;
    return state && selection && selection.to - selection.from < 256
      ? state.sliceDoc(selection.from, selection.to).split("\n")[0]
      : "";
  });
  const [replacement, setReplacement] = useState("");
  const [mode, setMode] = useState(replace);
  const [flags, setFlags] = useState({ caseSensitive: false, regex: false, wholeWord: false });
  const [index, select] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<Results>(empty);
  const input = useRef<HTMLInputElement>(null);
  const rows = useRef<HTMLDivElement>(null);
  const currentSearch = useRef<AbortSignal | undefined>(undefined);
  const { drafts, prepare } = docs;
  const controls = [
    ["caseSensitive", zh ? "区分大小写" : "Match case", CaseSensitive],
    ["wholeWord", zh ? "全字匹配" : "Whole words", WholeWord],
    ["regex", zh ? "正则表达式" : "Regular expression", Regex],
  ] as const;
  useEffect(() => {
    const signal = new AbortController();
    currentSearch.current = signal.signal;
    setError("");
    setResult(empty);
    select(0);
    setPending(!!query);
    if (!query) return () => signal.abort();
    const timer = setTimeout(() => {
      const buffers: Record<string, string> = Object.create(null);
      for (const [path, draft] of drafts) if (draft?.dirty) buffers[path] = draft.state.doc.toString();
      void invokeIde<Results>(
        root,
        { type: "search", query: { query, ...flags, replacement: mode ? replacement : undefined, buffers } },
        signal.signal,
      )
        .then((results) => {
          if (!signal.signal.aborted) setResult(results);
        })
        .catch((err) => {
          if (!signal.signal.aborted) setError(err.message);
        })
        .finally(() => {
          if (!signal.signal.aborted) setPending(false);
        });
    }, 150);
    return () => {
      clearTimeout(timer);
      signal.abort();
    };
  }, [root, query, flags, mode, replacement, drafts]);
  useEffect(() => {
    rows.current?.children[index]?.scrollIntoView({ block: "nearest" });
  }, [index, result]);
  function choose(hit: Hit) {
    close();
    docs.go(location(hit));
  }
  async function replaceMatches() {
    const signal = currentSearch.current;
    setPending(true);
    try {
      const patches = await prepare(
        result.hits.map((hit) => ({ ...location(hit), text: hit.replacement ?? "", expected: hit.text })),
        signal,
      );
      if (!signal?.aborted) preview({ title: zh ? "替换预览" : "Replace preview", patches });
    } catch (e) {
      if (!signal?.aborted)
        setError((zh ? "无法预览修改，请重新搜索 " : "Cannot preview changes. Search again. ") + String(e));
    } finally {
      if (!signal?.aborted) setPending(false);
    }
  }
  const findLabel = zh ? "在项目中查找" : "Find in project";
  const replaceLabel = zh ? "在项目中替换" : "Replace in project";
  const { hits, truncated } = result;
  return (
    <ToolDialog
      title={mode ? replaceLabel : findLabel}
      zh={zh}
      focus={input}
      close={close}
      actions={
        <button aria-label={replaceLabel} aria-pressed={mode} onClick={() => setMode(!mode)}>
          <Replace size={16} />
        </button>
      }
    >
      <div className="ide-search-row">
        <Search size={16} />
        <input
          autoComplete="off"
          ref={input}
          className="flex-1"
          value={query}
          aria-label={findLabel}
          placeholder={findLabel}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || !hits.length) return;
            if (e.key === "Enter") {
              e.preventDefault();
              choose(hits[index]);
            }
            if (["ArrowDown", "ArrowUp"].includes(e.key)) {
              e.preventDefault();
              select((index + (e.key === "ArrowDown" ? 1 : -1) + hits.length) % hits.length);
            }
          }}
        />
        {controls.map(([key, title, Icon]) => (
          <button
            key={key}
            title={title}
            aria-label={title}
            aria-pressed={flags[key]}
            onClick={() => setFlags({ ...flags, [key]: !flags[key] })}
          >
            <Icon size={16} />
          </button>
        ))}
      </div>
      {mode && (
        <div className="ide-search-row" style={{ paddingTop: 0 }}>
          <Replace size={16} />
          <input
            className="flex-1"
            placeholder={zh ? "替换为" : "Replace with"}
            value={replacement}
            onChange={(e) => setReplacement(e.target.value)}
          />
          <button
            data-primary
            onClick={replaceMatches}
            disabled={pending || !hits.length || truncated || !!error}
          >
            {zh ? "预览修改" : "Preview changes"}
          </button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="ide-result-list" ref={rows} role="listbox">
        {hits.map((hit, i) => (
          <button
            role="option"
            key={i}
            aria-selected={index === i}
            title={hit.path}
            onClick={() => choose(hit)}
          >
            <IdeFile path={hit.path} />
            <span className="w-40 truncate">
              {hit.path}:{hit.line + 1}
            </span>
            <code className="min-w-0 flex-1 truncate text-left">
              {hit.text.slice(Math.max(0, hit.column - 25), hit.column)}
              <mark>{hit.text.slice(hit.column, hit.end)}</mark>
              {hit.text.slice(hit.end, hit.end + 140)}
            </code>
          </button>
        ))}
      </div>
      <footer>
        <small role="status">
          {pending
            ? zh
              ? "正在搜索…"
              : "Searching…"
            : truncated
              ? zh
                ? "匹配过多，请缩小搜索范围"
                : "Too many matches. Narrow your search."
              : hits.length +
                (zh ? " 处匹配 · " : " matches · ") +
                new Set(hits.map((h) => h.path)).size +
                (zh ? " 个文件" : " files")}
        </small>
      </footer>
    </ToolDialog>
  );
}
