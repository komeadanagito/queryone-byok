//! Places the active run target, execution controls and dependency manager in the title bar.
import { useState, type ReactNode } from "react";
import { Check, ChevronDown, FlaskConical, Package, Play, Plus, Settings2, Square } from "lucide-react";
import { Popover, PopoverTrigger } from "~/components/ui/popover";
import { MenuPopup } from "../MenuPopup";
import type { Profile } from "./profiles";

export function RunToolbar({
  zh,
  profiles,
  active,
  running,
  select,
  run,
  test,
  stop,
  busy,
  loading,
  edit,
  dependencies,
  debug,
}: {
  zh: boolean;
  loading: boolean;
  profiles: Profile[];
  active?: Profile;
  running?: Profile;
  select: (profile: Profile) => void;
  run: () => void;
  test: () => void;
  stop: () => void;
  busy: boolean;
  edit: (existing?: Profile) => void;
  dependencies: () => void;
  debug?: ReactNode;
}) {
  const [open, toggle] = useState(false);
  const configure = zh ? "运行配置" : "Run configurations";
  const start = zh ? "运行" : "Run";
  const tests = zh ? "运行测试" : "Run tests";
  const halt = zh ? "停止运行" : "Stop running";
  const target = running ?? active;
  return (
    <div className="ide-run-toolbar">
      <Popover open={open} onOpenChange={toggle}>
        <PopoverTrigger className="ide-run-choice" aria-label={configure} title={target?.name || configure}>
          <span className="truncate">{target?.name || (zh ? "当前文件" : "Current file")}</span>
          <ChevronDown size={13} />
        </PopoverTrigger>
        <MenuPopup className="ide-tool-popup ide-profiles" aria-label={configure}>
          <div className="overflow-auto max-h-[45vh]">
            {profiles.map((profile, i) => {
              const Icon = profile.kind === "test" ? FlaskConical : Play;
              return (
                <button
                  key={i}
                  aria-current={profile === active}
                  title={[profile.program, ...profile.args].join(" ")}
                  onClick={() => {
                    select(profile);
                    toggle(false);
                  }}
                >
                  <Icon size={14} />
                  <span className="flex-1 text-left truncate">{profile.name}</span>
                  {profile === active && <Check size={15} />}
                </button>
              );
            })}
          </div>
          <div className="mt-1 border-t pt-1">
            <button
              onClick={() => {
                toggle(false);
                edit(active?.custom ? active : undefined);
              }}
            >
              <Settings2 size={15} />
              {zh ? "编辑运行配置" : "Edit run configuration"}
            </button>
            {active?.custom && (
              <button
                onClick={() => {
                  toggle(false);
                  edit();
                }}
              >
                <Plus size={15} />
                {zh ? "新建配置" : "New configuration"}
              </button>
            )}
            <button
              onClick={() => {
                toggle(false);
                dependencies();
              }}
            >
              <Package size={15} />
              {zh ? "项目依赖" : "Project dependencies"}
            </button>
          </div>
        </MenuPopup>
      </Popover>
      <button
        className="ide-play"
        title={start + " (Shift+F10)"}
        aria-label={start}
        disabled={busy || loading}
        onClick={run}
      >
        <Play size={16} strokeWidth={2} />
      </button>
      {debug}
      <button
        title={tests + " (Ctrl+Shift+F10)"}
        aria-label={tests}
        disabled={busy || loading}
        onClick={test}
      >
        <FlaskConical size={16} />
      </button>
      {busy && (
        <button className="ide-stop" title={halt + " (Ctrl+F2)"} aria-label={halt} onClick={stop}>
          <Square size={14} fill="currentColor" />
        </button>
      )}
    </div>
  );
}
