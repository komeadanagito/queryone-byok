//! Displays one compact row per running session in the macOS menu bar.
import { useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";
import { ScrollArea } from "../../shared/scrollable/ScrollArea";
import { Icon } from "../../shared/ui/Icon";
import { claudeIcon, openAiIcon, openCodeIcon } from "../../shared/ui/icons";
import cursor from "../../shared/assets/icons/cursor.svg";
import antigravity from "../../shared/assets/icons/antigravity.svg";
import styles from "./TrayDashboard.module.scss";

const agents = [
  { id: "cursor", mark: { src: cursor } },
  { id: "opencode", mark: { icon: openCodeIcon } },
  { id: "claude_code", mark: { icon: claudeIcon } },
  { id: "codex", mark: { icon: openAiIcon } },
  { id: "antigravity", mark: { src: antigravity } },
];
type Chat = { id: string; agent: string; label: string; state: string };

export function TrayDashboard() {
  const [tasks, setTasks] = useState<Chat[]>();
  useEffect(() => {
    let timer: number;
    let socket: WebSocket;
    let stopped = false;
    function connect() {
      const url = new URL("/__byok-api__/api/remote/agent/ws", location.href);
      url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
      socket = new WebSocket(url);
      socket.onmessage = (event) => {
        const data = JSON.parse(event.data);
        if (data.type !== "overview") return;
        setTasks(
          data.workspaces.flatMap((w: { chats: Chat[] }) =>
            w.chats.filter((c) => c.state === "running"),
          ),
        );
      };
      socket.onclose = () => {
        if (stopped) return;
        setTasks(undefined);
        timer = window.setTimeout(connect, 3000);
      };
    }
    connect();
    return () => {
      stopped = true;
      clearTimeout(timer);
      socket.close();
    };
  }, []);
  const content = useRef<HTMLDivElement>(null);
  const running = agents.flatMap(({ id, mark }) =>
    (tasks ?? [])
      .filter((task) => task.agent === id)
      .map((task) => ({ ...task, mark })),
  );
  useEffect(() => {
    if (!isTauri()) return;
    const panel = getCurrentWindow();
    if (panel.label !== "dashboard") return;
    const height = content.current?.offsetHeight;
    if (height) void panel.setSize(new LogicalSize(244, height));
  }, [running.length]);

  const rows = (
    <ul>
      {running.map(({ id, agent, label, mark }) => {
        const title =
          label.replace(/^(?:\s*\[Image #\d+\]\s*)+/i, "").trim() ||
          t("进行中");
        return (
          <li key={agent + ":" + id} title={title}>
            <Icon {...mark} size="1.25em" />
            <span>{title}</span>
          </li>
        );
      })}
    </ul>
  );
  return (
    <div ref={content} className={styles.list}>
      {!running.length ? (
        <div className={styles.empty}>
          {tasks ? t("暂无进行中的任务") : t("连接中…")}
        </div>
      ) : running.length > 8 ? (
        <ScrollArea style={{ height: 224 }}>{rows}</ScrollArea>
      ) : (
        rows
      )}
    </div>
  );
}
