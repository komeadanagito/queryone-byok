//! Manages the terminal tool window, shell picker and independent desktop PTY tabs.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Menu } from "@base-ui/react/menu";
import { ChevronDown, EllipsisVertical, Eraser, Minus, Plus, Settings as Gear, X } from "lucide-react";
import {
  listProfiles,
  profileName,
  readPreferences,
  savePreferences,
  type Profile,
} from "./terminal/profiles";
import { Session, type SessionActions } from "./terminal/Session";
import { Settings } from "./terminal/Settings";
import "./terminal/terminal.css";

type Tab = { id: string; profile: Profile; label: string };

function TerminalMenu({
  title,
  disabled,
  tools,
  children,
}: {
  title: string;
  disabled: boolean;
  tools?: boolean;
  children: ReactNode;
}) {
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger className="terminal-icon" aria-label={title} title={title} disabled={disabled}>
        {tools ? <EllipsisVertical size={16} /> : <ChevronDown size={15} />}
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner className="z-[130]" align={tools ? "end" : "start"} sideOffset={3}>
          <Menu.Popup className="terminal-menu" finalFocus={false}>
            {children}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

function tab(profile: Profile, label: string, tabs: Tab[]): Tab {
  let unique = label;
  let number = 1;
  while (tabs.some((t) => t.label === unique)) unique = label + " (" + ++number + ")";
  return { id: crypto.randomUUID(), profile, label: unique };
}

export function TerminalPanel({
  workspace,
  zh,
  active,
  onHide,
  onClose,
}: {
  workspace: string;
  zh: boolean;
  active: boolean;
  onHide: () => void;
  onClose: () => void;
}) {
  const [profiles, setProfiles] = useState<Profile[]>();
  const [preferences, setPreferences] = useState(readPreferences);
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [selected, select] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const current = useRef<SessionActions>(null);
  const strip = useRef<HTMLDivElement>(null);
  const home = zh ? "本地" : "Local";
  const name = zh ? "终端" : "Terminal";
  const add = zh ? "新建终端" : "New terminal";
  const choose = zh ? "选择终端" : "Choose shell";
  const settings = zh ? "设置" : "Settings";
  const more = zh ? "终端选项" : "Terminal options";
  const hide = zh ? "隐藏终端" : "Hide terminal";
  const preferred = profiles?.find((p) => profileName(p) === preferences.shell) ?? profiles?.[0];

  useEffect(() => {
    let live = true;
    // xterm measures glyphs when opening. Wait for the bundled font before fitting the PTY.
    void Promise.all([listProfiles(), document.fonts.load('14px "JetBrains Mono"').catch(() => [])]).then(
      ([list]) => {
        if (!live) return;
        setProfiles(list);
        const profile = list.find((p) => profileName(p) === preferences.shell) ?? list[0];
        if (!profile) return;
        const first = tab(profile, home, []);
        setTabs([first]);
        select(first.id);
      },
    );
    return () => {
      live = false;
    };
  }, [workspace]);

  useLayoutEffect(() => {
    if (active)
      strip.current
        ?.querySelector("[aria-selected=true]")
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active, selected]);

  function create(profile: Profile, title: string) {
    const next = tab(profile, title, tabs);
    setTabs([...tabs, next]);
    select(next.id);
  }
  function close(id: string) {
    if (tabs.length === 1) return onClose();
    const rest = tabs.filter((t) => t.id !== id);
    if (id === selected) {
      const index = tabs.findIndex((item) => item.id === id);
      select((rest[index] ?? rest[rest.length - 1]).id);
    }
    setTabs(rest);
  }
  const settingsButton = (
    <Menu.Item onClick={() => setSettingsOpen(true)}>
      <Gear size={15} />
      {settings}
    </Menu.Item>
  );
  return (
    <section data-terminal="" aria-label={name}>
      <div className="terminal-bar">
        <b>{name}</b>
        <div
          ref={strip}
          className="terminal-tabs"
          role="tablist"
          aria-label={name}
          onWheel={(e) => {
            if (!e.deltaX && !e.ctrlKey && !e.shiftKey) e.currentTarget.scrollLeft += e.deltaY;
          }}
        >
          {tabs.map((item) => (
            <div
              key={item.id}
              className="terminal-tab"
              data-selected={item.id === selected}
              onAuxClick={(e) => {
                if (e.button === 1) close(item.id);
              }}
            >
              <button
                role="tab"
                title={profileName(item.profile)}
                aria-selected={item.id === selected}
                onClick={() => (item.id === selected ? current.current?.focus() : select(item.id))}
              >
                {item.label}
              </button>
              <button
                className="terminal-icon"
                aria-label={(zh ? "关闭 " : "Close ") + item.label}
                onClick={() => close(item.id)}
              >
                <X size={12} />
              </button>
            </div>
          ))}
        </div>
        <button
          className="terminal-icon"
          title={add}
          aria-label={add}
          disabled={!preferred}
          onClick={() => preferred && create(preferred, home)}
        >
          <Plus size={17} />
        </button>
        <TerminalMenu title={choose} disabled={!preferred}>
          {profiles?.map((profile) => {
            const label = profileName(profile);
            return (
              <Menu.Item key={label} label={label} onClick={() => create(profile, label)}>
                <span className="terminal-platform" aria-hidden>
                  {profile.kind === "wsl" ? "🐧" : ""}
                </span>
                {label}
              </Menu.Item>
            );
          })}
          <hr />
          {settingsButton}
        </TerminalMenu>
        <div className="ml-auto" />
        <TerminalMenu tools title={more} disabled={!preferred}>
          <Menu.Item onClick={() => current.current?.clear()}>
            <Eraser size={15} />
            {zh ? "清屏" : "Clear terminal"}
          </Menu.Item>
          {settingsButton}
        </TerminalMenu>
        <button className="terminal-icon" title={hide} aria-label={hide} onClick={onHide}>
          <Minus size={17} />
        </button>
      </div>
      {profiles?.length === 0 && (
        <p className="m-auto">{zh ? "没有可用的本地终端" : "No local shell available"}</p>
      )}
      {tabs.map((t) => (
        <Session
          key={t.id}
          ref={t.id === selected ? current : undefined}
          workspace={workspace}
          profile={t.profile}
          active={active && t.id === selected}
          size={preferences.size}
          zh={zh}
        />
      ))}
      {settingsOpen && profiles && preferred && (
        <Settings
          zh={zh}
          profiles={profiles}
          value={{ ...preferences, shell: profileName(preferred) }}
          close={() => setSettingsOpen(false)}
          apply={(value) => {
            setPreferences(value);
            savePreferences(value);
            setSettingsOpen(false);
          }}
        />
      )}
    </section>
  );
}
