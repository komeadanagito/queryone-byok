//! Displays host quotas and reviews live approval requests from the desktop edge sidebar.
import { tasks as projectTasks } from "../../../../agent-hud";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { applyTheme, isThemeId } from "../../shared/theme/theme";
import { desktop } from "../../shared/native/platform";
import {
  getCurrentWindow,
  LogicalSize,
  currentMonitor,
  PhysicalPosition,
} from "@tauri-apps/api/window";
import { ScrollArea } from "../../shared/scrollable/ScrollArea";
import { Icon } from "../../shared/ui/Icon";
import { claudeIcon, openAiIcon, openCodeIcon } from "../../shared/ui/icons";
import cursor from "../../shared/assets/icons/cursor.svg";
import antigravity from "../../shared/assets/icons/antigravity.svg";
import styles from "./TrayDashboard.module.scss";

import { petTheme } from "../../../../agent-avatars";
import {
  animatePet,
  agents as sprites,
  type Action,
} from "../../../../agent-avatars/motion";

function TaskPet({
  agent,
  task,
}: {
  agent: string;
  task?: ReturnType<typeof projectTasks>[number];
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const theme = useSyncExternalStore(petTheme.subscribe, petTheme.get);
  const activity = task?.activity;
  const action: Action =
    task?.state === "waiting"
      ? "wait"
      : task?.state === "completed"
        ? "done"
        : task?.state === "failed"
          ? "error"
          : task?.state !== "running"
            ? "idle"
            : activity === "edit" ||
                activity === "search" ||
                activity === "read" ||
                activity === "run" ||
                activity === "tool" ||
                activity === "reply" ||
                activity === "plan"
              ? activity
              : "think";
  useEffect(() => {
    if (ref.current) {
      const sprite = sprites.indexOf(agent);
      return animatePet(
        ref.current,
        sprite < 0 ? 0 : sprite,
        action,
        theme,
      );
    }
  }, [agent, action, theme, task?.id]);
  return (
    <canvas
      ref={ref}
      width={96}
      height={96}
      data-pet={agent}
      data-action={action}
      aria-hidden="true"
    />
  );
}

const agents = [
  { id: "cursor", mark: { src: cursor }, name: "Grok Build" },
  {
    id: "opencode",

    mark: { icon: openCodeIcon },
    name: "OpenCode",
  },
  {
    id: "claude_code",

    mark: { icon: claudeIcon },
    name: "Claude Code",
  },
  { id: "codex", mark: { icon: openAiIcon }, name: "Codex" },
  {
    id: "antigravity",

    mark: { src: antigravity },
    name: "Antigravity",
  },
] as const;

type Quotas = Record<
  string,
  {
    status: string;
    windows: { label: string; remaining: number; reset_at?: string }[];
  }
>;

function quotaTone(left: number) {
  if (!Number.isFinite(left)) return "none";
  if (left === 0) return "empty";
  if (left <= 20) return "low";
  return left <= 50 ? "mid" : "high";
}

function windowLabel(label: string) {
  return label
    .split(" · ")
    .map((part) =>
      part === "weekly" ? t("周") : part === "5h" ? t("5 小时") : part,
    )
    .join(" · ");
}

function QuotaRows({
  data,
  agent,
}: {
  data: Quotas;
  agent: (typeof agents)[number];
}) {
  const { id } = agent;
  const quota = data?.[id];
  const windows = quota?.windows ?? [];
  const groups = new Map<string, typeof windows>();
  for (const item of windows) {
    const split = item.label.lastIndexOf(" · ");
    const group = split < 0 ? "" : item.label.slice(0, split);
    const label = split < 0 ? item.label : item.label.slice(split + 3);
    const entries = groups.get(group) ?? [];
    entries.push({ ...item, label });
    groups.set(group, entries);
  }
  const left = Math.min(...windows.map((w) => w.remaining));
  const tone = quotaTone(left);
  const state =
    id === "cursor" || id === "opencode" || quota?.status === "unsupported"
      ? t("暂无官方额度")
      : quota?.status === "not_logged_in"
        ? t("未登录")
        : quota || !data
          ? t("暂时不可用")
          : t("查询中…");
  return (
    <section className={styles.quotas} data-tone={tone}>
      <div className={styles.heading}>
        <b>{t("官方剩余额度")}</b>
        <span>
          {windows.length
            ? left === 0
              ? t("已耗尽")
              : left <= 20
                ? t("偏低")
                : left <= 50
                  ? t("适中")
                  : t("充足")
            : state}
        </span>
      </div>
      {[...groups].map(([group, entries]) => (
        <div key={group} className={styles.group}>
          {group && <div className={styles.model}>{group}</div>}
          {entries.map(({ label, remaining, reset_at }, index) => (
            <div
              key={index}
              title={
                reset_at
                  ? t("重置时间 {time}", {
                      time: new Date(reset_at).toLocaleString(),
                    })
                  : undefined
              }
              className={styles.meter}
              data-tone={quotaTone(remaining)}
            >
              <span>{windowLabel(label)}</span>
              <div>
                <div style={{ width: remaining + "%" }} />
              </div>
              <b>{remaining}%</b>
            </div>
          ))}
        </div>
      ))}
    </section>
  );
}

type Request = { id: string; kind: string; subject?: string; why?: string };
export function TrayDashboard() {
  const [tasks, setTasks] = useState<ReturnType<typeof projectTasks>>();
  const [quotas, setQuotas] = useState<Quotas>({});
  const [review, setReview] = useState<{
    session: string;
    request?: Request;
    readOnly?: boolean;
    busy?: boolean;
    error?: boolean;
  }>();
  const link = useRef<WebSocket | null>(null);
  const labels = {
    waiting: t("等待处理"),
    running: t("运行中"),
    completed: t("已完成"),
    failed: t("失败"),
  };
  useEffect(() => {
    let timer: number;
    let socket: WebSocket;
    let stopped = false;
    function connect() {
      const url = new URL("/__byok-api__/api/remote/agent/ws", location.href);
      url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
      socket = new WebSocket(url);
      link.current = socket;
      socket.onmessage = (event) => {
        if (stopped) return;
        const data = JSON.parse(event.data);
        if (data.type === "overview") {
          const next = projectTasks(data);
          setTasks(next);
          setQuotas(data.quotas ?? {});
          setReview((r) =>
            next.some((t) => t.id === r?.session && t.state === "waiting")
              ? r
              : undefined,
          );
        } else if (data.type === "chat" && Array.isArray(data.asked)) {
          setReview((r) =>
            !r || r.session !== data.session
              ? r
              : !data.asked.length
                ? undefined
                : r.request?.id === data.asked[0].id &&
                    r.readOnly === data.readOnly
                  ? r
                  : {
                      session: r.session,
                      request: data.asked[0],
                      readOnly: data.readOnly,
                    },
          );
        } else if (data.type === "done" || data.type === "refused") {
          setReview((r) =>
            !r
              ? undefined
              : data.type === "refused"
                ? { session: r.session, error: true }
                : r.busy
                  ? undefined
                  : r,
          );
        }
      };
      socket.onclose = () => {
        if (stopped) return;
        link.current = null;
        setReview(undefined);
        setTasks(undefined);
        setQuotas({});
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
  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key === "queryone-byok.theme" && isThemeId(event.newValue))
        applyTheme(event.newValue);
    }
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);
  const content = useRef<HTMLElement>(null);
  const [mode, setMode] = useState<"closed" | "peek" | "pinned">("closed");
  const open = mode !== "closed";
  const delay = useRef<number | undefined>(undefined);
  const press = useRef<
    ((x: number, y: number, clientY: number) => void) | null
  >(null);
  const dragged = useRef(false);
  function beginMove(x: number, y: number, clientY: number) {
    const panel = desktop.native ? getCurrentWindow() : null;
    const initial = panel
      ? Promise.all([panel.outerPosition(), currentMonitor()])
      : null;
    let dx = 0,
      dy = 0,
      queued = false;
    // WebKit can report screen Y from the bottom, while window positions start at the top.
    let verticalSign = 0;
    return (nextX: number, nextY: number, nextClientY: number) => {
      if (!verticalSign && nextY !== y && nextClientY !== clientY)
        verticalSign = Math.sign((nextY - y) * (nextClientY - clientY));
      dx = nextX - x;
      dy = (nextY - y) * verticalSign;
      if (!dragged.current && Math.hypot(dx, dy) < 4) return;
      dragged.current = true;
      if (!initial || !panel || queued) return;
      queued = true;
      requestAnimationFrame(async () => {
        const [origin, monitor] = await initial;
        queued = false;
        if (!monitor || !content.current) return;
        const { scaleFactor: scale, workArea: area } = monitor;
        const width = content.current.offsetWidth,
          height = content.current.offsetHeight;
        const clamp = (
          v: number,
          start: number,
          size: number,
          extent: number,
        ) =>
          Math.max(
            start,
            Math.min(Math.round(v), start + size - Math.round(extent * scale)),
          );
        await panel.setPosition(
          new PhysicalPosition(
            clamp(
              origin.x + dx * scale,
              area.position.x,
              area.size.width,
              width,
            ),
            clamp(
              origin.y + dy * scale,
              area.position.y,
              area.size.height,
              height,
            ),
          ),
        );
      });
    };
  }
  function fold() {
    window.clearTimeout(delay.current);
    setMode("closed");
    setReview(undefined);
  }
  useEffect(() => {
    function escape(e: KeyboardEvent) {
      if (e.key === "Escape") fold();
    }
    window.addEventListener("keydown", escape);
    return () => {
      window.clearTimeout(delay.current);
      window.removeEventListener("keydown", escape);
    };
  }, []);
  const [agent, setAgent] = useState<(typeof agents)[number]>(agents[3]);
  const [failed, setFailed] = useState(false);
  const running = (tasks ?? [])
    .filter((task) => task.agent === agent.id)
    .map((task) => ({ ...task, mark: agent.mark }));
  const lead = running[0];
  function choose(item: (typeof agents)[number], next: "peek" | "pinned") {
    if (review?.busy) return;
    if (agent.id !== item.id) setReview(undefined);
    setFailed(false);
    setAgent(item);
    setMode(next);
  }
  async function showSession(session: string) {
    try {
      const result = await fetch("/__byok-api__/api/desktop/show-session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session }),
      });
      if (!result.ok) throw Error();
      fold();
    } catch {
      setFailed(true);
    }
  }
  const request = review?.request;
  function answer(verdict: "approve" | "reject") {
    if (
      !request ||
      review?.readOnly ||
      review?.busy ||
      link.current?.readyState !== WebSocket.OPEN
    )
      return;
    setReview({ ...review, busy: true });
    link.current.send(
      JSON.stringify({ command: { type: "answer", id: request.id, verdict } }),
    );
  }
  useEffect(() => {
    if (!desktop.native) return;
    const panel = getCurrentWindow();
    if (panel.label !== "dashboard") return;
    if (!content.current) return;
    // Keep the rail anchored even when the details pane has to grow leftward.
    let offset = 0;
    let pending = Promise.resolve();
    const observer = new ResizeObserver(([entry]) => {
      const edge = entry.target as HTMLElement;
      pending = pending
        .then(async () => {
          if (!edge.isConnected) return;
          const [monitor, origin] = await Promise.all([
            currentMonitor(),
            panel.outerPosition(),
          ]);
          const width = edge.offsetWidth,
            height = edge.offsetHeight;
          const rail = edge.querySelector("nav")!;
          let position: PhysicalPosition | undefined;
          if (monitor) {
            const { workArea: area, scaleFactor: scale } = monitor;
            const anchor = origin.x + offset;
            const reverse =
              anchor + width * scale > area.position.x + area.size.width;
            offset = reverse
              ? Math.round((width - rail.offsetWidth) * scale)
              : 0;
            edge.style.flexDirection = reverse ? "row-reverse" : "row";
            const x = Math.max(area.position.x, anchor - offset);
            const y = Math.max(
              area.position.y,
              Math.min(
                origin.y,
                area.position.y + area.size.height - Math.round(height * scale),
              ),
            );
            if (x !== origin.x || y !== origin.y)
              position = new PhysicalPosition(x, y);
          }
          await panel.setSize(new LogicalSize(width, height));
          if (position) await panel.setPosition(position);
        })
        .catch((error) => console.error("Sidebar placement failed", error));
    });
    observer.observe(content.current);
    return () => observer.disconnect();
  }, []);

  const rows = (
    <ul>
      {running.map(({ id, agent, label, mark, state, project }) => (
        <li
          key={agent + ":" + id}
          data-state={state}
          title={[project, label].join(" · ")}
        >
          {mark && <Icon {...mark} size="1.25em" />}
          {state === "waiting" ? (
            <button
              disabled={review?.busy}
              onClick={() => {
                if (link.current?.readyState !== WebSocket.OPEN) return;
                setReview({ session: id });
                link.current.send(JSON.stringify({ attach: id }));
              }}
            >
              {label}
            </button>
          ) : (
            <button onClick={() => void showSession(id)}>{label}</button>
          )}
          <small>{labels[state]}</small>
        </li>
      ))}
    </ul>
  );
  return (
    <aside
      style={{ maxHeight: Math.floor(window.screen.availHeight * 0.74) }}
      ref={content}
      className={styles.edge}
      onPointerEnter={() => clearTimeout(delay.current)}
      onPointerLeave={() => {
        window.clearTimeout(delay.current);
        if (mode === "peek") delay.current = window.setTimeout(fold, 280);
      }}
    >
      <nav
        className={styles.rail}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          clearTimeout(delay.current);
          dragged.current = false;
          const target =
            (e.target as Element).closest("button") ?? e.currentTarget;
          target.setPointerCapture(e.pointerId);
          press.current = beginMove(e.screenX, e.screenY, e.clientY);
        }}
        onPointerMove={(e) => {
          if (e.buttons & 1) press.current?.(e.screenX, e.screenY, e.clientY);
          else press.current = null;
        }}
        onPointerUp={() => {
          press.current = null;
        }}
        onPointerCancel={() => {
          press.current = null;
        }}
        onClickCapture={(e) => {
          if (dragged.current && e.detail > 0) e.stopPropagation();
        }}
      >
        <div className={styles.grip} data-grip="" aria-hidden="true" />
        {agents.map((item) => {
          const left = Math.min(
            ...(quotas[item.id]?.windows ?? []).map((w) => w.remaining),
          );
          const selected = open && agent.id === item.id;
          const task = tasks?.find((t) => t.agent === item.id);
          const phase = task?.state;
          return (
            <button
              key={item.id}
              data-agent={item.id}
              className={styles.handle}
              data-tone={quotaTone(left)}
              data-left={Number.isFinite(left) ? left : undefined}
              aria-label={
                item.name + (Number.isFinite(left) ? " " + left + "%" : "")
              }
              aria-expanded={selected}
              aria-pressed={selected && mode === "pinned"}
              onPointerEnter={(e) => {
                clearTimeout(delay.current);
                if (
                  !e.buttons &&
                  e.pointerType === "mouse" &&
                  mode !== "pinned"
                )
                  delay.current = window.setTimeout(
                    () => choose(item, "peek"),
                    120,
                  );
              }}
              onPointerLeave={() => clearTimeout(delay.current)}
              onClick={() => {
                clearTimeout(delay.current);
                if (selected && mode === "pinned") fold();
                else choose(item, "pinned");
              }}
            >
              <svg
                width="32"
                height="32"
                viewBox="0 0 32 32"
                aria-hidden="true"
              >
                <circle cx="16" cy="16" r="14" stroke="var(--track)" />
                {Number.isFinite(left) && left > 0 && (
                  <circle
                    cx="16"
                    cy="16"
                    r="14"
                    stroke="currentColor"
                    pathLength="100"
                    strokeDasharray={left + " 100"}
                    transform="rotate(-90 16 16)"
                  />
                )}
              </svg>
              <TaskPet agent={item.id} task={task} />
              {phase && <i data-phase={phase} />}
            </button>
          );
        })}
      </nav>
      {open && (
        <div
          className={styles.list}
          data-for={agent.id}
          onPointerDown={() => {
            window.clearTimeout(delay.current);
            setMode("pinned");
          }}
        >
          <header>
            <TaskPet agent={agent.id} task={lead} />
            <b>{agent.name}</b>
            {lead && <small>{labels[lead.state]}</small>}
            <button onClick={fold} aria-label={t("收起")}>
              ×
            </button>
          </header>
          {review && (
            <div className={styles.review} key={request?.id}>
              <strong>
                {tasks?.find((t) => t.id === review.session)?.label}
              </strong>
              {review.error ? (
                t("请求已失效或无法处理")
              ) : !request ? (
                t("加载中…")
              ) : (
                <>
                  <pre>
                    {[request.subject, request.why].filter(Boolean).join("\n")}
                  </pre>
                  {!review.readOnly &&
                  request.subject &&
                  ["command", "write"].includes(request.kind) ? (
                    <>
                      <button
                        disabled={review.busy}
                        onClick={() => answer("reject")}
                      >
                        {t("拒绝")}
                      </button>
                      <button
                        disabled={review.busy}
                        onClick={() => answer("approve")}
                      >
                        {t("仅允许一次")}
                      </button>
                    </>
                  ) : (
                    t("请在会话中处理")
                  )}
                </>
              )}
              <button
                disabled={review.busy}
                onClick={() => setReview(undefined)}
              >
                {t("关闭")}
              </button>
            </div>
          )}
          {lead && (
            <footer>
              <span>{lead.project}</span>
              <button onClick={() => void showSession(lead.id)}>
                ↗ <span>{t("返回会话")}</span>
              </button>
            </footer>
          )}
          {failed && <div role="alert">{t("请求已失效或无法处理")}</div>}
          <QuotaRows data={quotas} agent={agent} />
          <div style={{ paddingBlock: 4 }}>
            {!running.length ? (
              <div className={styles.empty}>
                {tasks ? t("暂无进行中的任务") : t("连接中…")}
              </div>
            ) : running.length > 6 ? (
              <ScrollArea style={{ height: 168 }}>{rows}</ScrollArea>
            ) : (
              rows
            )}
          </div>
        </div>
      )}
    </aside>
  );
}
