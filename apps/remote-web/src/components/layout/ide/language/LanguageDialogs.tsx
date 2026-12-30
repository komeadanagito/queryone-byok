//! Presents symbol locations, compiler fixes and confirmed project renames.
import { useRef, useState } from "react";
import { Braces, FileCode2, FunctionSquare, Lightbulb, Search, Variable } from "lucide-react";
import { ToolDialog } from "../project/ToolDialog";
import type { Target } from "./locations";

export type Prompt =
  | { type: "rename"; word: string; submit: (name: string) => void }
  | { type: "targets"; title: string; rows: Target[] }
  | { type: "fixes"; items: { title: string; run: () => void }[] }
  | { type: "message"; title: string; body: string };

export function SymbolIcon({ kind }: { kind?: number }) {
  const Icon =
    kind === 5 || kind === 11
      ? Braces
      : kind === 6 || kind === 12
        ? FunctionSquare
        : kind === 13 || kind === 7
          ? Variable
          : FileCode2;
  return (
    <Icon size={15} color={kind === 5 ? "#ac76da" : kind === 6 || kind === 12 ? "#42946c" : "#5290db"} />
  );
}

export function LanguageDialog({
  prompt,
  zh,
  close,
  go,
}: {
  prompt: Prompt;
  zh: boolean;
  close: () => void;
  go: (target: Target) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(prompt.type === "rename" ? prompt.word : "");
  const [chosen, choose] = useState(0);
  if (prompt.type === "rename") {
    const submit = () => {
      if (value.trim() && value !== prompt.word) {
        close();
        prompt.submit(value.trim());
      }
    };
    return (
      <ToolDialog title={zh ? "重命名符号" : "Rename symbol"} zh={zh} close={close} focus={input}>
        <div className="ide-search-row">
          <Variable size={15} />
          <input
            ref={input}
            className="flex-1"
            value={value}
            placeholder={zh ? "新名称" : "New name"}
            onFocus={(e) => e.target.select()}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) submit();
            }}
          />
          <button data-primary disabled={!value.trim() || value === prompt.word} onClick={submit}>
            {zh ? "预览修改" : "Preview changes"}
          </button>
        </div>
      </ToolDialog>
    );
  }
  if (prompt.type === "message")
    return (
      <ToolDialog title={prompt.title} zh={zh} close={close}>
        <p role="status" className="break-words whitespace-pre-wrap overflow-auto px-4 py-5">
          {prompt.body}
        </p>
      </ToolDialog>
    );
  if (prompt.type === "fixes")
    return (
      <ToolDialog title={zh ? "快速修复" : "Quick fixes"} zh={zh} close={close}>
        <div className="ide-result-list">
          {prompt.items.map(({ title, run }, i) => (
            <button
              key={i}
              className="flex w-full"
              onClick={() => {
                close();
                run();
              }}
            >
              <Lightbulb size={15} color="#cb9232" />
              <span className="flex-1 truncate text-left">{title}</span>
            </button>
          ))}
          {!prompt.items.length && (
            <p className="p-4 text-muted-foreground">
              {zh ? "光标位置没有可用的修复" : "No quick fixes at the cursor"}
            </p>
          )}
        </div>
      </ToolDialog>
    );
  const rows = prompt.rows.filter((row) => row.label.toLowerCase().includes(value.toLowerCase()));
  const select = (target: Target) => {
    close();
    go(target);
  };
  return (
    <ToolDialog title={prompt.title} zh={zh} close={close} focus={input}>
      <div className="ide-search-row">
        <Search size={15} />
        <input
          ref={input}
          className="flex-1"
          value={value}
          placeholder={zh ? "筛选结果" : "Filter results"}
          onChange={(e) => {
            setValue(e.target.value);
            choose(0);
          }}
          onKeyDown={(e) => {
            if (!rows.length || e.nativeEvent.isComposing) return;
            if (e.key === "Enter") select(rows[chosen]);
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              const next = (chosen + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
              choose(next);
              e.currentTarget
                .closest('[role="dialog"]')
                ?.querySelectorAll('[role="option"]')
                [next]?.scrollIntoView({ block: "nearest" });
            }
          }}
        />
      </div>
      <div className="ide-result-list" role="listbox">
        {rows.map((target, i) => (
          <button
            role="option"
            key={i}
            aria-selected={chosen === i}
            onClick={() => select(target)}
            style={{ paddingInlineStart: 8 + 14 * (target.level ?? 0) }}
          >
            <SymbolIcon kind={target.kind} />
            <span className="truncate">{target.label}</span>
            {target.detail && <small className="truncate">{target.detail}</small>}
            {target.kind && target.range && <small className="ml-auto">{target.range.start.line + 1}</small>}
          </button>
        ))}
        {!rows.length && (
          <p className="p-4 text-muted-foreground">{zh ? "项目内没有匹配项" : "No project matches"}</p>
        )}
      </div>
    </ToolDialog>
  );
}
