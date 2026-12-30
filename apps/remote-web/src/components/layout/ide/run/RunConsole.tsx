//! Renders the active process output, source links, exit status and optional standard input.
import { memo, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronRight, CircleCheck, CircleX, LoaderCircle, Minus, RotateCcw, Trash2 } from "lucide-react";
import { Divider } from "../../Divider";
import { parseLocation, type Profile } from "./profiles";
import { outputLines } from "./log";
import type { Task } from "./task";
import type { Location } from "../project/positions";
import { Repair } from "../agent/AgentActions";
import { failureContext } from "../agent/context";

const OutputRow = memo(function OutputRow({
  line,
  root,
  cwd,
  go,
}: {
  line: string;
  root: string;
  cwd?: string;
  go: (target: Location) => void;
}) {
  const link = useMemo(() => (line.length < 4096 ? parseLocation(root, line, cwd) : null), [line, root, cwd]);
  if (link)
    return (
      <button className="ide-run-link" title={link.path} onClick={() => go(link)}>
        {line}
      </button>
    );
  return <div data-command={line.startsWith("› ") || undefined}>{line || "\u00a0"}</div>;
});

export function Output({
  log,
  root,
  cwd,
  go,
}: {
  log: string;
  root: string;
  cwd?: string;
  go: (target: Location) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const rows = useMemo(() => outputLines(log), [log]);
  useLayoutEffect(() => {
    const node = container.current;
    if (node && follow.current) node.scrollTop = node.scrollHeight;
  }, [rows]);
  return (
    <div
      ref={container}
      className="ide-output"
      role="log"
      onScroll={(e) => {
        const el = e.currentTarget;
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
      }}
    >
      {rows.map((line, i) => (
        <OutputRow key={i} line={line} root={root} cwd={cwd} go={go} />
      ))}
    </div>
  );
}

export function RunConsole({
  zh,
  task,
  run,
  hide,
  go,
  extra,
}: {
  zh: boolean;
  task: Task;
  run: (profile: Profile) => void;
  hide: () => void;
  go: (target: Location) => void;
  extra?: ReactNode;
}) {
  const [text, setText] = useState("");
  const states = {
    idle: "",
    saving: zh ? "正在保存" : "Saving",
    building: zh ? "正在构建" : "Building",
    running: zh ? "正在运行" : "Running",
    stopping: zh ? "正在停止" : "Stopping",
    stopped: zh ? "已停止" : "Stopped",
    passed: zh ? "已完成" : "Finished",
    failed: zh ? "失败" : "Failed",
  };
  const profile = task.profile;
  return (
    <div data-ide-terminal="" className="ide-execution" data-state={task.state}>
      <Divider pane="terminal" label={zh ? "调整运行窗口高度" : "Resize Run window"} />
      <div className="ide-run-header">
        <strong>{profile?.kind === "test" ? (zh ? "测试" : "Tests") : zh ? "运行" : "Run"}</strong>
        <span className="ide-run-caption">{profile?.name}</span>
        <span role="status" className="inline-flex items-center gap-1 whitespace-nowrap text-xs">
          {task.busy ? (
            <LoaderCircle size={13} className="animate-spin" />
          ) : task.state === "passed" ? (
            <CircleCheck size={13} color="#379e65" />
          ) : task.state === "failed" ? (
            <CircleX size={13} color="#df4a52" />
          ) : null}
          {states[task.state]}
          {task.code != null ? " · " + task.code : ""}
        </span>
        <div className="flex ml-auto items-center gap-1">
          {extra}
          {task.state === "failed" && task.error !== "save" && (task.log || task.error) && (
            <Repair
              root={task.root}
              zh={zh}
              excerpt={() => failureContext(task.log, task.code, task.error, zh)}
            />
          )}
          <button
            className="ide-icon"
            aria-label={zh ? "重新运行" : "Rerun"}
            onClick={() => profile && run(profile)}
            disabled={task.busy}
          >
            <RotateCcw size={14} />
          </button>
          <button
            className="ide-icon"
            aria-label={zh ? "清空输出" : "Clear output"}
            onClick={() => task.clear()}
          >
            <Trash2 size={14} />
          </button>
          <button className="ide-icon" aria-label={zh ? "隐藏运行窗口" : "Hide Run window"} onClick={hide}>
            <Minus size={16} />
          </button>
        </div>
      </div>
      <Output log={task.log} root={task.root} cwd={profile?.cwd} go={go} />
      {task.error && (
        <p
          role="alert"
          className="text-destructive text-xs px-3 py-1 max-h-24 overflow-auto whitespace-pre-wrap"
        >
          {task.error === "save"
            ? zh
              ? "文件没有保存成功，已取消运行"
              : "Run cancelled because files could not be saved"
            : task.error}
        </p>
      )}
      {task.state === "running" && (
        <form
          className="ide-console-input"
          onSubmit={(e) => {
            e.preventDefault();
            task.input(text);
            setText("");
          }}
        >
          <ChevronRight size={14} />
          <input
            placeholder={zh ? "发送到标准输入，按 Enter 提交" : "Send to stdin with Enter"}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </form>
      )}
    </div>
  );
}
