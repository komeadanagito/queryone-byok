//! Displays stepping controls, stack frames, expandable variables, watches and the debug REPL.
import { useState } from "react";
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  ChevronDown,
  ChevronRight,
  CornerDownRight,
  Minus,
  Pause,
  Play,
  RotateCcw,
  X,
} from "lucide-react";
import { Divider } from "../../Divider";
import { Output } from "../run/RunConsole";
import { Repair } from "../agent/AgentActions";
import { failureContext } from "../agent/context";
import type { Location } from "../project/positions";
import type { DebugSession } from "./session";
import type { Inspection, Variable } from "./inspection";
import "./debug.css";

function Values({
  items,
  pause,
  depth = 0,
  remove,
}: {
  items?: Variable[];
  pause: Inspection;
  depth?: number;
  remove?: (name: string) => void;
}) {
  return items?.map(({ name, value, type, variablesReference: ref }, i) => {
    const expandable = ref > 0 && depth < 12;
    const expanded = expandable && pause.expanded.has(ref);
    return (
      <div key={name + i} style={{ paddingInlineStart: depth ? 13 : 0 }}>
        <div className="ide-variable">
          <button disabled={!expandable} onClick={() => void pause.toggle(ref)} title={name + " = " + value}>
            {!expandable ? (
              <span className="w-3 shrink-0" />
            ) : expanded ? (
              <ChevronDown size={12} />
            ) : (
              <ChevronRight size={12} />
            )}
            <span className="ide-var-name">{name}</span>
            <span className="text-muted-foreground">=</span>
            <span className="ide-var-value">{value}</span>
            {type && <small>{type}</small>}
          </button>
          {remove && (
            <button className="ide-icon" aria-label={"× " + name} onClick={() => remove(name)}>
              <X size={12} />
            </button>
          )}
        </div>
        {expanded && <Values pause={pause} items={pause.variables.get(ref)} depth={depth + 1} />}
      </div>
    );
  });
}

export function DebugPanel({
  session,
  zh,
  hide,
  go,
  setup,
  rerun,
}: {
  session: DebugSession;
  zh: boolean;
  hide: () => void;
  go: (target: Location) => void;
  setup: () => void;
  rerun: () => void;
}) {
  const [repl, showConsole] = useState(false);
  const [watch, setWatch] = useState("");
  const [expression, type] = useState("");
  const pause = session.inspection;
  const stopped = session.state === "paused";
  const active = session.state === "running";
  const showOutput = repl || !pause;
  const controls = [
    stopped
      ? (["continue", zh ? "继续执行" : "Resume", Play, "F5"] as const)
      : (["pause", zh ? "暂停执行" : "Pause", Pause, ""] as const),
    ["next", zh ? "单步跳过" : "Step over", CornerDownRight, "F10"],
    ["stepIn", zh ? "单步进入" : "Step into", ArrowDownToLine, "F11"],
    ["stepOut", zh ? "单步跳出" : "Step out", ArrowUpFromLine, "Shift+F11"],
  ] as const;
  const states = {
    idle: "",
    building: zh ? "正在构建" : "Building",
    starting: zh ? "正在启动" : "Starting",
    running: zh ? "正在运行" : "Running",
    paused: zh ? "已暂停" : "Paused",
    finished: zh ? "调试结束" : "Finished",
    failed: zh ? "调试失败" : "Failed",
  };
  return (
    <div data-ide-terminal="" className="ide-execution ide-debug" data-state={session.state}>
      <Divider pane="terminal" label={zh ? "调整调试窗口高度" : "Resize Debug window"} />
      <div className="ide-run-header">
        <strong>{zh ? "调试" : "Debug"}</strong>
        <button
          className={!showOutput ? "ide-run-caption" : ""}
          disabled={!pause}
          onClick={() => showConsole(false)}
        >
          {zh ? "调试器" : "Debugger"}
        </button>
        <button className={showOutput ? "ide-run-caption" : ""} onClick={() => showConsole(true)}>
          {zh ? "调试控制台" : "Debug console"}
        </button>
        <div className="flex items-center">
          {!session.busy && session.profile && (
            <button
              className="ide-icon"
              aria-label={zh ? "重新调试" : "Rerun debugger"}
              title={(zh ? "重新调试 " : "Rerun ") + session.profile.name}
              onClick={() => {
                showConsole(false);
                rerun();
              }}
            >
              <RotateCcw size={15} />
            </button>
          )}
          {controls.map(([action, label, Icon, shortcut]) => (
            <button
              key={action}
              className="ide-icon"
              aria-label={label}
              title={label + " " + shortcut}
              disabled={action === "pause" ? !active : !stopped}
              onClick={() => void session.control(action)}
            >
              <Icon size={15} color={action === "continue" ? "#3baa67" : undefined} />
            </button>
          ))}
        </div>
        <small role="status" className="ml-auto text-xs truncate">
          {states[session.state]}
          {session.exitCode != null ? " · " + session.exitCode : ""}
        </small>
        <button className="ide-icon" aria-label={zh ? "隐藏调试窗口" : "Hide Debug window"} onClick={hide}>
          <Minus size={16} />
        </button>
      </div>
      {showOutput ? (
        <>
          <Output log={session.log} root={session.root} cwd={session.profile?.cwd} go={go} />
          {(session.error || session.failure === "program") && (
            <div className="ide-review" role="alert">
              <span className="truncate" title={session.error}>
                {session.error || (zh ? "程序异常退出" : "Program exited with an error")}
              </span>
              {session.failure === "adapter" && (
                <button onClick={setup}>{zh ? "安装调试工具" : "Install debugger"}</button>
              )}
              {(session.failure === "build" || session.failure === "program") && (
                <Repair
                  root={session.root}
                  zh={zh}
                  excerpt={() => failureContext(session.log, session.exitCode ?? null, session.error, zh)}
                />
              )}
            </div>
          )}
          {pause && (
            <form
              className="ide-console-input"
              onSubmit={(e) => {
                e.preventDefault();
                void session.evaluate(expression);
                type("");
              }}
            >
              <ChevronRight size={14} />
              <input
                value={expression}
                onChange={(e) => type(e.target.value)}
                placeholder={zh ? "求值或执行表达式" : "Evaluate an expression"}
              />
            </form>
          )}
        </>
      ) : (
        <div className="ide-inspect">
          <div className="ide-frames">
            <h4>{zh ? "调用栈" : "Call stack"}</h4>
            {pause.frames.map((frame) => (
              <button
                key={frame.id}
                aria-pressed={frame === pause.frame}
                onClick={() => void pause.select(frame)}
                title={frame.source?.path}
              >
                <span className="truncate">{frame.name}</span>
                <small className="truncate">
                  {frame.source?.name ?? frame.source?.path?.split(/[\\/]/).pop()}:{frame.line}
                </small>
              </button>
            ))}
          </div>
          <div className="ide-variables">
            <h4>{zh ? "变量" : "Variables"}</h4>
            {pause.error && (
              <p role="alert" className="text-destructive break-words">
                {pause.error}
              </p>
            )}
            {pause.scopes.map(({ name, variablesReference: ref }) => (
              <div key={ref + name}>
                <button className="ide-scope" onClick={() => void pause.toggle(ref)}>
                  {pause.expanded.has(ref) ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                  {name}
                </button>
                {pause.expanded.has(ref) && <Values pause={pause} items={pause.variables.get(ref)} />}
              </div>
            ))}
          </div>
          <div className="ide-watches">
            <h4>{zh ? "监视" : "Watches"}</h4>
            <form
              className="ide-console-input"
              onSubmit={(e) => {
                e.preventDefault();
                session.watch([...session.watches, watch]);
                setWatch("");
              }}
            >
              <input
                placeholder={zh ? "添加监视表达式" : "Add watch expression"}
                value={watch}
                onChange={(e) => setWatch(e.target.value)}
              />
            </form>
            <Values
              pause={pause}
              items={pause.watched}
              remove={(name) => session.watch(session.watches.filter((w) => w !== name))}
            />
          </div>
        </div>
      )}
    </div>
  );
}
