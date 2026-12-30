//! Configures local server executables and performs explicit, cancellable tool installations.
import { useEffect, useRef, useState } from "react";
import { Download, RotateCw } from "lucide-react";
import { ToolDialog } from "../project/ToolDialog";
import { launch, type Process } from "../project/native";
import { servers, type Tool, type Override } from "./tools";
import type { LanguageService } from "./client";

type Package = "node" | "python" | "rust" | "go" | "delve" | "jsDebug";

function CommandForm({
  zh,
  tool,
  value,
  apply,
}: {
  zh: boolean;
  tool: Tool;
  value?: Override;
  apply: (value: Override) => void;
}) {
  const [command, change] = useState(value?.program ?? "");
  const [args, edit] = useState(value?.args?.join("\n") ?? "");
  return (
    <>
      <label className="grid gap-1">
        {zh ? "语言服务可执行文件，留空自动查找" : "Language server executable, blank for auto-detection"}
        <input value={command} placeholder={servers[tool].command} onChange={(e) => change(e.target.value)} />
      </label>
      <label className="grid gap-1">
        {zh ? "启动参数，每行一个" : "Arguments, one per line"}
        <textarea
          rows={2}
          value={args}
          placeholder={
            tool === "typescript" || tool === "python" ? "--stdio" : zh ? "默认参数" : "Default arguments"
          }
          onChange={(e) => edit(e.target.value)}
        />
      </label>
      <div className="flex justify-end">
        <button
          data-primary
          onClick={() =>
            apply({
              program: command.trim() || undefined,
              args: args.trim() ? args.split("\n").filter(Boolean) : undefined,
            })
          }
        >
          <RotateCw size={14} />
          {zh ? "保存并重启" : "Save and restart"}
        </button>
      </div>
    </>
  );
}

export function LanguageSettings({
  root,
  zh,
  selected,
  pool,
  trusted,
  trust,
  values,
  apply,
  close,
  restart,
  formatOnSave,
}: {
  root: string;
  zh: boolean;
  selected: Tool;
  pool: Map<Tool, LanguageService>;
  trusted: boolean;
  trust: (value: boolean) => void;
  values: Partial<Record<Tool, Override>>;
  apply: (tool: Tool, next: Override, format: boolean) => void;
  formatOnSave: boolean;
  restart: () => void;
  close: () => void;
}) {
  const [tool, select] = useState(selected);
  const [format, setFormat] = useState(formatOnSave);
  const [log, write] = useState("");
  const [busy, working] = useState(false);
  const task = useRef<Process | null>(null);
  const active = pool.get(tool);
  const packages: [Package, string][] = [
    ["node", "TypeScript · tsx · Pyright · Prettier"],
    ["python", "Ruff · debugpy · pytest"],
    ["rust", "rustup · rust-analyzer · rustfmt"],
    ["go", "go install · gopls"],
    ["jsDebug", "JavaScript Debugger"],
    ["delve", "Go · Delve"],
  ];
  useEffect(() => () => task.current?.dispose(), []);
  function setup(packageName: Package) {
    working(true);
    write(zh ? "正在安装…\n" : "Installing…\n");
    const job = launch(root, { type: "setup", package: packageName }, (event) => {
      if (event.type === "exit") {
        working(false);
        const success = event.code === 0 && !event.stopped;
        write(
          (last) =>
            last +
            "\n" +
            (success
              ? zh
                ? "安装完成"
                : "Installed"
              : event.stopped
                ? zh
                  ? "已停止"
                  : "Stopped"
                : zh
                  ? "安装失败"
                  : "Installation failed"),
        );
        if (success) restart();
      } else if ("text" in event) write((last) => (last + event.text).slice(-4000));
    });
    task.current = job;
    job.ready.catch((err) => {
      working(false);
      write(String(err));
    });
  }
  return (
    <ToolDialog title={zh ? "语言服务" : "Language services"} zh={zh} close={close}>
      <div className="ide-filter-tabs">
        {(Object.keys(servers) as Tool[]).map((id) => (
          <button key={id} aria-pressed={id === tool} onClick={() => select(id)}>
            {servers[id].name}
          </button>
        ))}
      </div>
      <div className="grid gap-3 p-4 overflow-auto">
        {!trusted ? (
          <div className="grid gap-3">
            <p>
              {zh
                ? "工具可能执行此目录下的脚本，仅在信任项目时启用。"
                : "Tools may run scripts in this directory. Enable only for trusted projects."}
            </p>
            <code className="break-all">{root}</code>
            <button data-primary onClick={() => trust(true)}>
              {zh ? "信任项目并启用" : "Trust and enable"}
            </button>
          </div>
        ) : (
          <>
            {active?.error && (
              <pre
                role="alert"
                className="p-2 rounded-md bg-destructive/5 text-destructive overflow-auto max-h-28 whitespace-pre-wrap break-all"
              >
                {active.error}
              </pre>
            )}
            {!active?.error && active?.notice && (
              <pre
                role="status"
                className="p-2 rounded-md bg-muted overflow-auto max-h-28 whitespace-pre-wrap break-all"
              >
                {active.notice}
              </pre>
            )}
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={format} onChange={(event) => setFormat(event.target.checked)} />
              {zh ? "保存时格式化" : "Format on save"}
            </label>
            <CommandForm
              key={tool}
              zh={zh}
              tool={tool}
              value={values[tool]}
              apply={(next) => apply(tool, next, format)}
            />
            <section className="grid gap-1 border-t pt-2">
              <strong>{zh ? "安装本地工具" : "Install local tools"}</strong>
              <small>
                {zh
                  ? "按需安装到 QueryOne 的工具目录。请先准备 Node.js 和 npm、Python 或 Go。Rust 组件通过 rustup 加入当前工具链，C/C++ 调试需要 LLVM 的 clangd 和 lldb-dap。"
                  : "Tools install into QueryOne’s tools directory. Install Node.js with npm, Python or Go as needed. Rust components use your rustup toolchain. For C/C++, install clangd and lldb-dap from LLVM."}
              </small>
              <div className="flex flex-wrap gap-1">
                {packages.map(([id, name]) => (
                  <button key={id} disabled={busy} onClick={() => setup(id)}>
                    <Download size={14} />
                    {name}
                  </button>
                ))}
              </div>
              {log && (
                <pre
                  role="status"
                  className="p-2 rounded-md bg-muted overflow-auto max-h-28 whitespace-pre-wrap break-all text-xs"
                >
                  {log}
                </pre>
              )}
              {busy && (
                <button onClick={() => void task.current?.stop()}>
                  {zh ? "停止安装" : "Stop installation"}
                </button>
              )}
            </section>
          </>
        )}
      </div>
      <footer>
        <small className="truncate flex-1" title={root}>
          {root}
        </small>
        {trusted && (
          <button
            onClick={() => {
              trust(false);
              close();
            }}
          >
            {zh ? "撤销项目信任" : "Revoke trust"}
          </button>
        )}
      </footer>
    </ToolDialog>
  );
}
