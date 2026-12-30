//! Shows declared project dependencies and explicit install, add and remove commands.
import { useState } from "react";
import { Package, Plus, Trash2 } from "lucide-react";
import { ToolDialog } from "../project/ToolDialog";
import type { Profile, ProjectInfo } from "./profiles";
import { packageArgs } from "./packages";

export function Dependencies({
  zh,
  info,
  install,
  close,
  run,
}: {
  zh: boolean;
  info: ProjectInfo;
  install: Profile[];
  close: () => void;
  run: (profile: Profile) => void;
}) {
  const [selected, select] = useState(0);
  const [input, change] = useState("");
  const [dev, setDev] = useState(false);
  const [pending, confirm] = useState<Profile>();
  const active = install[selected];
  const node = ["npm", "yarn", "pnpm", "bun"].includes(active?.program);
  const pkg = info.package;
  const rows = node
    ? [
        ...Object.entries(pkg?.dependencies ?? {}).map(([name, version]) => ({
          name,
          version,
          development: false,
        })),
        ...Object.entries(pkg?.devDependencies ?? {}).map(([name, version]) => ({
          name,
          version,
          development: true,
        })),
      ]
    : (info.dependencies?.filter(
        (row) => row.tool === (active?.program === "uv" ? "python" : active?.program),
      ) ?? []);
  function command(args: string[]): Profile {
    return { ...active, args, name: [active.program, ...args].join(" ") };
  }
  const adding = active && packageArgs(active.program, input.trim(), "add", dev);
  return (
    <ToolDialog zh={zh} title={zh ? "项目依赖" : "Project dependencies"} close={close}>
      <div className="p-3 grid gap-2 overflow-auto">
        {info.cwd && <small className="text-muted-foreground truncate">{info.cwd}</small>}
        {install.map((item, i) => (
          <div className="flex items-center gap-2" key={item.name}>
            <button
              aria-pressed={i === selected}
              onClick={() => {
                select(i);
                setDev(false);
                confirm(undefined);
                change("");
              }}
            >
              <Package size={14} />
              {item.program}
            </button>
            <code className="mr-auto truncate">{item.name}</code>
            <button onClick={() => run(item)}>{zh ? "安装项目依赖" : "Install project dependencies"}</button>
          </div>
        ))}
        {!active && (
          <p className="text-muted-foreground py-4">
            {zh ? "项目目录中没有找到支持的依赖清单" : "No supported dependency manifest in this project"}
          </p>
        )}
        {active && (
          <>
            <div className="flex gap-2 items-center border-t pt-3">
              <input
                className="flex-1"
                placeholder={zh ? "软件包名称，可包含版本" : "Package name and optional version"}
                value={input}
                onChange={(e) => change(e.target.value)}
              />
              {(node || active.program === "cargo" || active.program === "uv") && (
                <label className="inline-flex gap-1">
                  <input type="checkbox" checked={dev} onChange={(e) => setDev(e.target.checked)} />
                  {zh ? "开发依赖" : "Dev"}
                </label>
              )}
              <button
                data-primary
                disabled={!adding || !!pending}
                onClick={() => adding && run(command(adding))}
              >
                <Plus size={14} />
                {zh ? "添加" : "Add"}
              </button>
            </div>
            {adding && <code className="break-all">{command(adding).name}</code>}
            <small>
              {zh
                ? "安装时可能执行项目和依赖脚本。命令及结果将显示在运行窗口。"
                : "Installation may run project and dependency scripts. Commands appear in the Run window."}
            </small>
            {active.program === "python" && (
              <small>
                {zh
                  ? "pip 的添加和移除只更改当前 Python 环境，依赖声明需手动更新。"
                  : "pip changes only the current Python environment. Update dependency declarations separately."}
              </small>
            )}
            {pending && (
              <div className="flex gap-2 items-center border-t pt-2">
                <code className="flex-1 break-all">{pending.name}</code>
                <button onClick={() => confirm(undefined)}>{zh ? "取消移除" : "Cancel removal"}</button>
                <button className="text-destructive" onClick={() => run(pending)}>
                  {zh ? "确认移除" : "Confirm removal"}
                </button>
              </div>
            )}
            {rows.map(({ name, version, development }, i) => {
              const args = packageArgs(active.program, name, "remove", development);
              return (
                <div className="flex gap-2 items-center border-t pt-1" key={name + i}>
                  <Package size={14} />
                  <span className="truncate" title={name}>
                    {name}
                  </span>
                  {development && <small>dev</small>}
                  <code className="ml-auto truncate">{String(version)}</code>
                  <button
                    disabled={!args}
                    aria-label={(zh ? "移除 " : "Remove ") + name}
                    onClick={() => args && confirm(command(args))}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              );
            })}
          </>
        )}
      </div>
    </ToolDialog>
  );
}
