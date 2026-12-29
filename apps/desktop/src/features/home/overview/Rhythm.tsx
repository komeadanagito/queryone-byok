//! Displays annual activity and the selected period's weekday-by-hour usage in one stable slot.
import {
  useState,
  useMemo,
  useEffect,
  useRef,
  type ComponentType,
} from "react";
import type { Overview } from "../../../shared/api";
import { useTooltip } from "../../../shared/ui/Tooltip";
import { dailyUsage, weekUsage, aggregate, type Metric } from "./usageTotals";
import s from "./Rhythm.module.scss";

export type RhythmProps = {
  calendar: { date: string; tokens: number; calls: number }[];
  hourData: Overview["series"];
  inspectDay: (date: string) => Promise<Overview>;
  selectDay: (date: string) => void;
};
const colors = [
  "color-mix(in srgb,var(--muted) 10%,transparent)",
  "#bde7ca",
  "#79ce95",
  "#3aa65e",
  "#1c7039",
];
const clock = (h: number) => String(h).padStart(2, "0") + ":00";
export function Rhythm({
  calendar,
  hourData,
  inspectDay,
  selectDay,
  locale,
  metric,
  unit,
  Tabs,
}: RhythmProps & {
  locale: string;
  metric: Metric;
  unit: string;
  Tabs: ComponentType<{
    labels: string[];
    index: number;
    change: (n: number) => void;
  }>;
}) {
  const [mode, setMode] = useState(0);
  const tip = useTooltip();
  const timer = useRef<number | undefined>(undefined);
  function hide() {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    tip.hide();
  }
  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
      timer.current = undefined;
      tip.hide();
    },
    [tip, mode, metric, hourData],
  );
  const values = useMemo(
    () => calendar.map((d) => d[metric]),
    [calendar, metric],
  );
  const day = dailyUsage(values);
  const week = useMemo(() => weekUsage(hourData, metric), [hourData, metric]);
  const peak = Math.max(...week.cells),
    slot = week.cells.indexOf(peak),
    maxDay = Math.max(...week.days);
  const fmt = new Intl.NumberFormat(locale, {
    notation: "compact",
    maximumFractionDigits: 1,
  });
  const pct = (n: number) =>
    week.total ? Math.round((100 * n) / week.total) + "%" : "—";
  const days = Array.from({ length: 7 }, (_, i) =>
    new Date(2026, 0, 5 + i).toLocaleDateString(locale, { weekday: "short" }),
  );
  const stats = mode
    ? [
        [
          t("最忙的时段"),
          peak ? days[Math.floor(slot / 24)] + " " + clock(slot % 24) : "—",
          fmt.format(peak) + " " + unit,
        ],
        [
          t("最忙的一天"),
          peak ? days[week.days.indexOf(maxDay)] : "—",
          pct(maxDay),
        ],
        [t("工作时间"), pct(week.work), t("工作日") + " 9–18"],
        [t("深夜"), pct(week.night), "00:00–06:00"],
      ]
    : [
        [t("活跃天数"), day.active + " / " + day.span, t("有用量的天数")],
        [t("活跃日平均"), fmt.format(day.average), unit],
        [
          t("单日峰值"),
          day.best < 0 ? "—" : fmt.format(values[day.best]),
          calendar[day.best]?.date.slice(5) ?? "—",
        ],
        [
          t("连续使用"),
          t("{count} 天", { count: day.current }),
          t("最长 {count} 天", { count: day.longest }),
        ],
      ];
  const offset = (new Date(calendar[0]?.date).getUTCDay() + 6) % 7 || 0;
  const cols = Math.ceil((offset + values.length) / 7);
  const months = useMemo(() => {
    const labels = new Map<number, string>();
    calendar.forEach(({ date }, i) => {
      if (date.endsWith("-01"))
        labels.set(
          Math.min(cols - 3, Math.floor((i + offset) / 7)),
          new Date(date).toLocaleDateString(locale, {
            month: "short",
            timeZone: "UTC",
          }),
        );
    });
    return labels;
  }, [calendar, offset, locale]);
  function show(el: HTMLElement, label: string, date?: string) {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    tip.show(el, undefined, label);
    if (date)
      timer.current = window.setTimeout(async () => {
        const id = timer.current;
        const data = await inspectDay(date).catch(() => null);
        if (!data || id !== timer.current || !el.isConnected) return;
        const top = (key: "agent" | "model") =>
          [...aggregate(data.breakdown, (r) => r[key])].sort(
            (a, b) => b[1][metric] - a[1][metric],
          )[0]?.[0];
        tip.show(
          el,
          undefined,
          <>
            {label}
            <br />
            {[top("agent"), top("model")].filter(Boolean).join(" · ")}
          </>,
        );
      }, 220);
  }
  function panel(hour: boolean) {
    const list = hour ? week.cells : values,
      max = Math.max(1, ...list),
      n = hour ? 24 : cols;
    const number = new Intl.NumberFormat(locale);
    const template = { gridTemplateColumns: "repeat(" + n + ",minmax(0,1fr))" };
    return (
      <div className={s.graph}>
        <div className={s.axis} style={template}>
          {Array.from({ length: n }, (_, i) => (
            <span key={i}>
              {hour ? ([0, 6, 12, 18, 23].includes(i) ? i : "") : months.get(i)}
            </span>
          ))}
        </div>
        <div className={s.labels}>
          {days.map((d, i) => (
            <span key={i} title={d}>
              {i % 2 === 0 ? d : ""}
            </span>
          ))}
        </div>
        <div
          className={s.cells}
          style={template}
          onKeyDown={(e) => {
            if (e.key === "Escape") hide();
          }}
        >
          {list.map((v, i) => {
            const date = hour ? undefined : calendar[i].date;
            const label =
              (date
                ? date + " UTC"
                : days[Math.floor(i / 24)] + " " + clock(i % 24)) +
              " · " +
              number.format(v) +
              " " +
              unit;
            const pos = offset + i;
            const style = {
              gridColumn: (hour ? i % 24 : Math.floor(pos / 7)) + 1,
              gridRow: (hour ? Math.floor(i / 24) : pos % 7) + 1,
              backgroundColor: colors[v ? Math.ceil((4 * v) / max) : 0],
              opacity: !hour && i < values.length - day.span ? 0.28 : 1,
            };
            const props = {
              "aria-label": label,
              style,
              onPointerEnter: (e: React.PointerEvent<HTMLElement>) =>
                show(e.currentTarget, label, v ? date : undefined),
              onPointerLeave: hide,
            };
            return date ? (
              <button
                key={date}
                tabIndex={i === list.length - 1 ? 0 : -1}
                onKeyDown={(e) => {
                  const move: Record<string, number> = {
                    ArrowRight: 7,
                    ArrowLeft: -7,
                    ArrowDown: 1,
                    ArrowUp: -1,
                  };
                  if (move[e.key]) {
                    e.preventDefault();
                    (
                      e.currentTarget.parentElement?.children[
                        i + move[e.key]
                      ] as HTMLElement | undefined
                    )?.focus();
                  }
                }}
                {...props}
                onFocus={(e) =>
                  show(e.currentTarget, label, v ? date : undefined)
                }
                onBlur={hide}
                onClick={() => {
                  hide();
                  selectDay(date);
                }}
              />
            ) : (
              <span key={i} {...props} />
            );
          })}
        </div>
      </div>
    );
  }
  const dailyGrid = useMemo(
    () => panel(false),
    [calendar, locale, metric, unit, inspectDay, selectDay, tip],
  );
  const hourlyGrid = useMemo(() => panel(true), [week, locale, unit, tip]);
  return (
    <section className={s.rhythm}>
      <header>
        <div>
          <b>{t("使用节奏")}</b>
          <small className={s.legend}>
            {t("少")}
            {colors.map((c) => (
              <i key={c} style={{ background: c }} />
            ))}
            {t("多")}
          </small>
        </div>
        <Tabs labels={[t("按天"), t("按小时")]} index={mode} change={setMode} />
      </header>
      <div className={s.body}>
        <div className={s.stage}>
          <div className={s.layer} inert={mode === 1} aria-hidden={mode === 1}>
            {dailyGrid}
          </div>
          <div className={s.layer} inert={mode === 0} aria-hidden={mode === 0}>
            {hourlyGrid}
          </div>
        </div>
        <div className={s.stats} key={mode}>
          {stats.map(([name, value, hint]) => (
            <div key={name}>
              <small>{name}</small>
              <b>{value}</b>
              <small>{hint}</small>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
