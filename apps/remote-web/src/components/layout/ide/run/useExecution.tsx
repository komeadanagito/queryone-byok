//! Coordinates project targets, keyboard shortcuts and the lifetime of a running process.
import { useEffect, useMemo, useReducer, useState } from "react";
import { Bug, FlaskConical, Package, Play, Settings2 } from "lucide-react";
import { DebugPanel } from "../debug/DebugPanel";
import { DebugSession } from "../debug/session";
import { useBreakpoints } from "../debug/breakpoints";
import type { DocumentsModel } from "../useDocuments";
import type { Action } from "../Navigation";
import type { useLanguage } from "../language/useLanguage";
import { invokeIde } from "../project/native";
import { Configuration } from "./Configuration";
import { Dependencies } from "./Dependencies";
import { RunConsole } from "./RunConsole";
import { RunToolbar } from "./RunToolbar";
import { Task } from "./task";
import { profiles, instantiate, type ProjectInfo, type Profile } from "./profiles";
import "./run.css";

const empty: ProjectInfo = { manifests: [], binary: "" };
type Saved = { selected?: string; custom: Profile[] };
const storage = (root: string) => "ide.run:" + root;
function settings(root: string): Saved {
  try {
    const data = JSON.parse(localStorage.getItem(storage(root)) ?? "null");
    if (Array.isArray(data?.custom)) return data;
  } catch {
    /* Local run profiles are optional. */
  }
  return { custom: [] };
}

export function useExecution(
  root: string,
  docs: DocumentsModel,
  code: ReturnType<typeof useLanguage>,
  zh: boolean,
  hideTerminal: () => void,
) {
  const directory =
    docs.path.includes("/") && !docs.editing?.state.readOnly
      ? docs.path.slice(0, docs.path.lastIndexOf("/"))
      : "";
  const [project, setProject] = useState<{ root: string; directory: string; info: ProjectInfo }>();
  const loading = project?.root !== root || project.directory !== directory;
  const info = loading ? empty : project.info;
  const [dialog, show] = useState<"config" | "dependencies">();
  const [editing, edit] = useState<Profile>();
  const [visible, display] = useState(false);
  const [debugging, setDebugging] = useState(false);
  const [, refresh] = useReducer((v: number) => v + 1, 0);
  const [revision, update] = useReducer((v: number) => v + 1, 0);
  const saved = useMemo(() => settings(root), [root, revision]);
  // Revoking trust ends the entire execution lifetime, including a build waiting on save.
  const task = useMemo(() => new Task(root, refresh), [root, code.trusted]);
  const debug = useMemo(() => new DebugSession(root, refresh, docs.go), [root, docs.go, code.trusted]);
  useBreakpoints(debug, docs, zh);
  useEffect(() => {
    display(false);
    setDebugging(false);
    show(undefined);
    return () => {
      task.dispose();
      debug.dispose();
    };
  }, [task, debug]);
  useEffect(() => {
    if (!docs.local) return;
    let active = true;
    void invokeIde<ProjectInfo>(root, { type: "project", directory }).then(
      (data) => {
        if (active) setProject({ root, directory, info: data ?? empty });
      },
      () => {
        if (active) setProject({ root, directory, info: empty });
      },
    );
    return () => {
      active = false;
    };
  }, [root, directory, docs.local, docs.manifests, code.restart]);
  const all = useMemo(() => profiles(info, docs.path, zh), [info, docs.path, zh]);
  const choices = [...saved.custom, ...all.filter((p) => p.kind !== "install")];
  const active =
    choices.find((p) => p.name === saved.selected) ?? all.find((p) => p.kind === "run") ?? choices[0];
  const testProfile = active?.kind === "test" ? active : choices.find((p) => p.kind === "test");
  function store(next: Saved) {
    localStorage.setItem(storage(root), JSON.stringify(next));
    update();
  }
  function configure(existing?: Profile) {
    edit(existing);
    show("config");
  }
  function reveal() {
    hideTerminal();
    display(true);
  }
  function run(profile?: Profile) {
    show(undefined);
    if (!code.trusted) {
      code.configure("typescript");
      return;
    }
    if (loading) return;
    if (!profile) {
      configure();
      return;
    }
    reveal();
    if (task.busy || debug.busy) return;
    setDebugging(false);
    void task.start(instantiate(profile, root, docs.path), docs.saveAll);
  }
  function tests() {
    run(testProfile);
  }
  function start() {
    run(active);
  }
  function stop() {
    if (debug.busy) void debug.stop();
    else void task.stop();
  }
  function startDebug() {
    if (!code.trusted) {
      code.configure("typescript");
      return;
    }
    if (loading) return;
    if (debug.state === "paused") {
      void debug.control("continue");
      return;
    }
    if (debug.busy || task.busy) return;
    if (!active?.adapter) {
      configure(active?.custom ? active : undefined);
      return;
    }
    reveal();
    setDebugging(true);
    void debug.start(instantiate(active, root, docs.path), docs.saveAll, zh);
  }
  const dependencies = () => show("dependencies");
  const close = () => show(undefined);
  const hide = () => display(false);
  useEffect(() => {
    if (!docs.local) return;
    function keyboard(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.repeat ||
        document.querySelector('[role="dialog"]') ||
        (e.target as Element)?.closest?.("main,.xterm,input,textarea,select")
      )
        return;
      if (e.key === "F5") (e.ctrlKey || e.metaKey ? start : startDebug)();
      else if (e.key === "F10" && e.shiftKey) (e.ctrlKey || e.metaKey ? tests : start)();
      else if (e.key === "F10" && debug.state === "paused") void debug.control("next");
      else if (e.key === "F11" && debug.state === "paused")
        void debug.control(e.shiftKey ? "stepOut" : "stepIn");
      else if (e.key === "F2" && (e.ctrlKey || e.metaKey)) stop();
      else return;
      e.preventDefault();
      e.stopPropagation();
    }
    window.addEventListener("keydown", keyboard, true);
    return () => window.removeEventListener("keydown", keyboard, true);
  });
  const actions: Action[] = docs.local
    ? [
        { title: zh ? "运行" : "Run", icon: Play, shortcut: "Shift+F10", run: start },
        { title: zh ? "运行测试" : "Run tests", icon: FlaskConical, shortcut: "Ctrl+Shift+F10", run: tests },
        { title: zh ? "调试" : "Debug", icon: Bug, shortcut: "F5", run: startDebug },
        {
          title: zh ? "编辑运行配置" : "Edit run configuration",
          icon: Settings2,
          run: () => configure(active?.custom ? active : undefined),
        },
        { title: zh ? "项目依赖" : "Project dependencies", icon: Package, run: dependencies },
      ]
    : [];
  const custom = saved.custom.filter((p) => p !== editing);
  const busy = task.busy || debug.busy;
  const current = debugging ? debug.profile : task.profile;
  const debugLabel = zh ? "调试" : "Debug";
  return {
    actions,
    hide,
    entryChanged: (from: string, to: string) => debug.move(from, to),
    toolbar: docs.local && (
      <RunToolbar
        zh={zh}
        profiles={choices}
        active={active}
        running={busy ? current : undefined}
        loading={loading}
        select={(profile) => store({ ...saved, selected: profile.name })}
        debug={
          <button
            className="ide-play"
            title={debugLabel + " (F5)"}
            aria-label={debugLabel}
            disabled={busy || loading}
            onClick={startDebug}
          >
            <Bug size={16} />
          </button>
        }
        run={start}
        test={tests}
        stop={stop}
        busy={busy}
        edit={configure}
        dependencies={dependencies}
      />
    ),
    status: docs.local && current && !visible && (
      <button title={current.name} onClick={reveal}>
        {debugging ? debugLabel : zh ? "运行" : "Run"} · {current.name.slice(0, 24)}
      </button>
    ),
    panel:
      docs.local &&
      visible &&
      (debugging ? (
        <DebugPanel
          session={debug}
          rerun={() => {
            if (code.trusted && !busy && debug.profile) void debug.start(debug.profile, docs.saveAll, zh);
          }}
          zh={zh}
          hide={hide}
          go={docs.go}
          setup={() =>
            code.configure(
              debug.profile?.adapter === "python"
                ? "python"
                : debug.profile?.adapter === "go"
                  ? "go"
                  : "typescript",
            )
          }
        />
      ) : (
        <RunConsole task={task} go={docs.go} zh={zh} run={run} hide={hide} />
      )),
    dialogs: docs.local && (
      <>
        {dialog === "config" && (
          <Configuration
            zh={zh}
            profile={editing}
            close={close}
            save={(profile) => {
              store({
                selected: profile.name,
                custom: [profile, ...custom.filter((p) => p.name !== profile.name)],
              });
              close();
            }}
            remove={() => {
              store({ custom });
              close();
            }}
          />
        )}
        {dialog === "dependencies" && (
          <Dependencies
            zh={zh}
            info={info}
            install={all.filter((p) => p.kind === "install")}
            close={close}
            run={run}
          />
        )}
      </>
    ),
  };
}
