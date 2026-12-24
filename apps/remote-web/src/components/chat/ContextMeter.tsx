//! Shows the agent's most recent context window and advertised capabilities.
import { useState } from "react";
import { ChevronRight } from "lucide-react";
import type { ChatPayload } from "~/lib/protocol";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { contextLabel, tokens } from "./context";

const colors = ["#3182e5", "#fa7537", "#0cb499", "#e8a300", "#969699", "#b297d6"];

export function ContextMeter({ data, zh }: { data: ChatPayload["context"]; zh: boolean }) {
  const [open, setOpen] = useState(false);
  const { used, limit } = data ?? {};
  const title = zh ? "上下文" : "Context";
  const known = used != null && !!limit;
  const summary = used == null && !limit ? (zh ? "暂无用量数据" : "Usage unavailable") : contextLabel(used, limit);
  const label = title + " " + summary;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger aria-label={label} className="group relative grid h-5 w-8 cursor-pointer place-items-center rounded-full hover:bg-foreground/5">
        <span className="h-1.5 w-6 overflow-hidden rounded-full bg-foreground/15">
          <span className="block h-full rounded-full bg-blue-500 transition-[width] duration-300 motion-reduce:transition-none"
            style={{ width: known ? Math.min(100, 100 * used / limit) + "%" : 0 }} />
        </span>
        {!open && <span role="tooltip" className="pointer-events-none absolute bottom-full right-0 z-20 mb-1 whitespace-nowrap rounded-lg bg-foreground px-2 py-1 text-xs text-background opacity-0 shadow-md transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">{label}</span>}
      </PopoverTrigger>
      <PopoverPopup side="top" align="end" aria-label={title} className="max-h-[min(80vh,36rem)] w-[22.5rem] overflow-y-auto rounded-xl bg-card p-4 text-[14px] tabular-nums">
        <ContextDetails data={data} zh={zh} />
      </PopoverPopup>
    </Popover>
  );
}

export function ContextDetails({ data, zh }: { data: ChatPayload["context"]; zh: boolean }) {
  const { used, limit, mcp, skills, categories, catalog } = data ?? {};
  const known = used != null && !!limit;
  const parts = categories?.length ? categories : used != null ? [[zh ? "已使用" : "Used", used] as const] : [];
  const labels: Record<string,string> = {
    "Cached input": "缓存输入", "New input": "新增输入", Output: categories?.some(([name]) => name === "Reasoning") ? "普通输出" : "输出", Reasoning: "推理输出",
    Other: "其他上下文", "Cache write": "缓存写入",
  };
  const lists = [
    {name: zh ? "MCP 工具" : "MCP tools", items: mcp, size: catalog?.tools},
    ...(catalog?.files.length ? [{
      name: zh ? "项目指令文件" : "Project instructions",
      items: catalog.files.map(([name,n]) => name + " · ≈" + tokens(n)),
      size: catalog.files.reduce((sum,[,n]) => sum+n,0),
    }] : []),
    {name: "Skills", items: skills, size: catalog?.skills},
  ];
  const percent = known ? Math.round(100 * used / limit) : null;
  const free = known ? Math.max(0, limit - used) : null;
  return (
    <>
      <h3 className="mb-3 font-medium">{zh ? "上下文" : "Context"}</h3>
      <div className="flex justify-between">
        <span>{percent == null ? (zh ? "已使用" : "Used") : zh ? `已使用 ${percent}%` : `${percent}% used`}</span>
        <span className="text-muted-foreground">{tokens(used) + " / " + tokens(limit || undefined)}</span>
      </div>
      {known && <div className="mt-1 flex h-1 overflow-hidden rounded-full bg-foreground/10">
        {parts.map(([name,n],i) => <span key={name} className="shrink-0 rounded-sm" style={{ width: 100*n/limit+"%", background: colors[i%colors.length] }} />)}
      </div>}
      {catalog && (catalog.compact || catalog.automatic) && (
        <div className="mt-2 flex justify-between">
          <span>{zh ? "自动压缩阈值" : "Auto-compact at"}</span>
          <span>{catalog.compact ? tokens(catalog.compact) : zh ? "由 Codex 管理" : "Managed by Codex"}</span>
        </div>
      )}
      <div className="my-4 grid gap-2">
        {[...parts, ...(free == null ? [] : [[zh ? "剩余空间" : "Free space",free] as const])].map(([name,n],i) =>
          <div key={name} className={`flex items-center gap-3 text-muted-foreground ${i === parts.length ? "mt-2" : ""}`}>
            <span className="size-2.5 shrink-0 rounded-[2px] bg-foreground/10" style={{background:i<parts.length?colors[i%colors.length]:undefined}}/>
            <span className="mr-auto">{zh ? labels[name] ?? name : name}</span>{tokens(n)}
            {!!limit && <span className="w-12 text-right text-foreground">{(100*n/limit).toFixed(1)}%</span>}
          </div>)}
      </div>
        {catalog && <p className="mb-2 text-xs leading-5 text-muted-foreground">
          {zh ? "以下为可用资源的估算大小，不计入上方合计。" : "Available resource estimates are separate from usage."}
        </p>}
        {lists.map(({name,items,size}) => <details key={name} className="group/list py-1 text-muted-foreground">
          <summary className="flex cursor-pointer list-none items-center gap-2 [&::-webkit-details-marker]:hidden">
            <ChevronRight size={14} className="transition-transform group-open/list:rotate-90"/>{name}
            <span className="ml-auto">{size != null ? "≈" + tokens(size) : ""}</span>
            <span className="w-12 text-right text-foreground">{items?.length ?? "—"}</span>
          </summary>
          <div className="mt-2 space-y-1 pl-5 text-xs text-muted-foreground [overflow-wrap:anywhere]">
            {items?.length ? items.map(item=><div key={item}>{item}</div>) : items ? (zh?"无":"None") : (zh?"Agent 未提供清单":"List unavailable from agent")}
          </div>
        </details>)}
    </>
  );
}
