//! Renders linked usage metrics, attribution, annual activity and hourly distribution.
import { useMemo, useState } from "react";
import type { Overview } from "../../../shared/api";
import {
  ContributionCalendarChart,
  type ContributionDay,
} from "../charts/ContributionCalendarChart";
import { aggregate, amount, hours, type Metric } from "./usageTotals";
import s from "./Dashboard.module.scss";

const colors = [
  "#168af5",
  "#41bf68",
  "#07998d",
  "#395fbb",
  "#ecaa35",
  "#da618d",
  "#728491",
];
const agents: Record<string, string> = {
  codex: "Codex",
  claude_code: "Claude Code",
  cursor: "Grok Build",
  opencode: "OpenCode",
  antigravity: "Antigravity",
};
const metrics: Metric[] = ["tokens", "calls"];
const groups = ["model", "project", "agent"] as const;
const pct = (part: number, total: number) =>
  total ? ((100 * part) / total).toFixed(1) + "%" : "—";
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

function Tabs({
  labels,
  index,
  change,
}: {
  labels: string[];
  index: number;
  change: (i: number) => void;
}) {
  return (
    <div className={s.tabs}>
      <i style={{ transform: "translateX(" + 100 * index + "%)" }} />
      {labels.map((label, i) => (
        <button
          key={label}
          aria-pressed={index === i}
          onClick={() => change(i)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export function Dashboard({
  previous,
  data,
  history,
  calendar,
  today,
  locale,
}: {
  previous: Overview | null;
  data: Overview;
  history: Overview | null;
  calendar: ContributionDay[];
  today: boolean;
  locale: string;
}) {
  const [index, setIndex] = useState(0);
  const [group, setGroup] = useState(0);
  const metric = metrics[index],
    dimension = groups[group],
    m = data.metrics;
  const labels = ["Token", t("请求数")],
    dimensions = [t("模型"), t("项目"), "Agent"];
  const compact = new Intl.NumberFormat(locale, {
    notation: "compact",
    maximumFractionDigits: 1,
  });
  const fmt = (v: number) => compact.format(v);
  const total = metric === "calls" ? m.llm_calls : m.token_usage;
  const totals = { tokens: m.token_usage, calls: m.llm_calls };
  const rows = useMemo(
    () =>
      [...aggregate(data.breakdown, (r) => r[dimension])].sort(
        (a, b) => b[1][metric] - a[1][metric],
      ),
    [data, dimension, metric],
  );
  const agentRows = useMemo(
    () =>
      [...aggregate(data.breakdown, (r) => r.agent)].sort(
        (a, b) => b[1][metric] - a[1][metric],
      ),
    [data, metric],
  );
  const stacks = useMemo(() => {
    const map = new Map<number, Map<string, number>>();
    for (const r of data.breakdown) {
      const values = map.get(r.bucket) ?? new Map<string, number>();
      values.set(r.agent, (values.get(r.agent) ?? 0) + r[metric]);
      map.set(r.bucket, values);
    }
    return map;
  }, [data, metric]);
  const hist = history?.series ?? [];
  const hourly = hours(hist, metric);
  const maxHour = Math.max(...hourly),
    busy = hourly.indexOf(maxHour);
  const label = (ms: number) => {
    const date = new Date(ms);
    return data.granularity === "day"
      ? date.toLocaleDateString(locale, { month: "numeric", day: "numeric" })
      : data.granularity === "hour"
        ? date.getHours() + ":00"
        : date.toLocaleTimeString(locale, {
            hour: "2-digit",
            minute: "2-digit",
          });
  };
  const series = data.series.map((r) => ({
    ms: r.bucket_start_ms,
    value: amount(r, metric),
  }));
  const current = series.length - 1;
  if (today && series.length)
    while (series.length < 24)
      series.push({ ms: series[series.length - 1].ms + 3600000, value: 0 });
  const peak = Math.max(0, ...series.map((b) => b.value)),
    peakIndex = series.findIndex((b) => b.value === peak);
  const scale = Math.max(peak, today ? maxHour / 30 : 0, 0.000001) * 1.13;
  const cache = pct(m.cache_read_tokens, m.token_usage);
  const activity = calendar.filter((d) => d.tokens > 0);
  let streak = 0,
    longest = 0;
  for (const day of calendar) {
    streak = day.tokens ? streak + 1 : 0;
    longest = Math.max(streak, longest);
  }
  let stop = 0;
  const gradient = rows.map(([, v], i) => {
    const start = stop;
    stop += total ? (v[metric] / total) * 100 : 0;
    return colors[i % colors.length] + " " + start + "% " + stop + "%";
  });
  const prior = previous?.metrics;
  const previousValues = [prior?.token_usage, prior?.llm_calls];
  const subtitles = [
    t("输入") +
      " " +
      compact.format(m.prompt_tokens) +
      " · " +
      t("输出") +
      " " +
      compact.format(m.output_tokens),
    t("成功") +
      " " +
      compact.format(m.successful_calls) +
      " · " +
      t("失败") +
      " " +
      compact.format(m.failed_calls),
    t("读取") +
      " " +
      compact.format(m.cache_read_tokens) +
      " · " +
      t("写入") +
      " " +
      compact.format(m.cache_write_tokens),
  ];
  return (
    <div className={s.root}>
      <div className={s.tools}>
        <Tabs labels={labels} index={index} change={setIndex} />
        <small>
          {m.avg_ttft_ms !== null
            ? "TTFT " + (m.avg_ttft_ms / 1000).toFixed(2) + " s"
            : ""}{" "}
          {m.output_tokens_per_second !== null
            ? " · " + Math.round(m.output_tokens_per_second) + " tok/s"
            : ""}
        </small>
      </div>
      <div className={s.cards}>
        {["Token", labels[1], t("来自缓存")].map((name, i) => {
          const before = previousValues[i];
          const change = before
            ? Math.round(100 * (totals[metrics[i]] / before - 1))
            : null;
          const spark =
            i === 2
              ? []
              : Array.from({ length: 7 }, (_, n) =>
                  sum(
                    hist
                      .slice(-168 + n * 24, n === 6 ? undefined : -144 + n * 24)
                      .map((b) => amount(b, metrics[i])),
                  ),
                );
          return (
            <section key={name}>
              <header>
                {name}
                <small>{i === 2 ? t("Token 构成") : t("7 天")}</small>
              </header>
              <div className={s.stat}>
                <strong>
                  {
                    [
                      compact.format(m.token_usage),
                      compact.format(m.llm_calls),
                      cache,
                    ][i]
                  }
                </strong>
                {i === 2 ? (
                  <div className={s.track}>
                    <i style={{ width: m.token_usage ? cache : "0%" }} />
                  </div>
                ) : (
                  <div className={s.spark}>
                    {spark.map((v, j) => (
                      <i
                        title={fmt(v)}
                        key={j}
                        style={{
                          height: (100 * v) / (Math.max(...spark) || 1) + "%",
                        }}
                      />
                    ))}
                  </div>
                )}
              </div>
              <div className={s.notes}>
                {change !== null && (
                  <small>
                    {t("比昨天同一时间")}{" "}
                    <b>
                      {change > 0 ? "+" : ""}
                      {change}%
                    </b>
                  </small>
                )}
                <small>{subtitles[i]}</small>
              </div>
            </section>
          );
        })}
      </div>
      <div className={s.grid}>
        <section>
          <header>
            <b>
              {data.granularity === "hour"
                ? t("每小时")
                : data.granularity === "day"
                  ? t("每天")
                  : t("每分钟")}{" "}
              · {labels[index]}
            </b>
            <div className={s.legend}>
              {agentRows.map(([agent, v], i) => (
                <span key={agent}>
                  <i style={{ background: colors[i % colors.length] }} />
                  {agents[agent] ?? agent} <b>{fmt(v[metric])}</b>
                </span>
              ))}
            </div>
          </header>
          <div className={s.chart}>
            <div className={s.axis}>
              {[scale, scale / 2, 0].map((v, i) => (
                <span key={i}>{fmt(v)}</span>
              ))}
            </div>
            <div className={s.plot}>
              {series.map(({ ms, value }, i) => {
                const values = stacks.get(ms);
                return (
                  <div
                    key={ms}
                    className={s.column}
                    title={[
                      label(ms),
                      ...agentRows.map(
                        ([a]) =>
                          (agents[a] ?? a) + " " + fmt(values?.get(a) ?? 0),
                      ),
                    ].join("\n")}
                  >
                    {today && i === current && <em />}
                    {today && maxHour > 0 && (
                      <i
                        className={s.mean}
                        style={{
                          bottom:
                            (100 * hourly[new Date(ms).getHours()]) /
                              30 /
                              scale +
                            "%",
                        }}
                      />
                    )}
                    <div
                      className={s.stack}
                      style={{ height: (100 * value) / scale + "%" }}
                    >
                      {agentRows.map(([a], j) => (
                        <i
                          key={a}
                          style={{
                            background: colors[j % colors.length],
                            height:
                              (100 * (values?.get(a) ?? 0)) / (value || 1) +
                              "%",
                          }}
                        />
                      ))}
                    </div>
                    {i === peakIndex && peak > 0 && (
                      <b style={{ bottom: (100 * value) / scale + "%" }}>
                        {fmt(peak)}
                      </b>
                    )}
                    {i % Math.ceil(series.length / 7) === 0 && (
                      <small>{label(ms)}</small>
                    )}
                  </div>
                );
              })}
              {!peak && <span className={s.empty}>{t("暂无数据")}</span>}
            </div>
          </div>
          <footer>
            {t("峰值")}{" "}
            <b>
              {peak ? label(series[peakIndex].ms) + " · " + fmt(peak) : "—"}
            </b>{" "}
            {today && maxHour > 0 && <span>━ {t("30 天平均")}</span>}{" "}
            {t("活跃时段")} <b>{series.filter((v) => v.value > 0).length}</b>
          </footer>
        </section>
        <section>
          <header>
            <b>{t("明细")}</b>
            <Tabs labels={dimensions} index={group} change={setGroup} />
          </header>
          <div className={s.summary}>
            <div
              className={s.donut}
              style={{
                background: total
                  ? "conic-gradient(" + gradient.join(",") + ")"
                  : undefined,
              }}
            />
            <div>
              <strong>{fmt(total)}</strong>
              <small>
                {dimensions[group]} · {rows.length}
              </small>
            </div>
          </div>
          <div className={s.table}>
            <header>
              <span>{dimensions[group]}</span>
              <span>{labels[index]}</span>
              <span>{t("占比")}</span>
            </header>
            {rows.map(([id, v], i) => (
              <div key={id}>
                <span title={id}>
                  <i style={{ background: colors[i % colors.length] }} />
                  {(dimension === "agent"
                    ? (agents[id] ?? id)
                    : dimension === "project"
                      ? id.split("/").pop()
                      : id) || t("未归属")}
                </span>
                <b>{fmt(v[metric])}</b>
                <span className={s.share}>
                  {pct(v[metric], total)}
                  <i
                    style={{
                      width: (total ? (v[metric] / total) * 100 : 0) + "%",
                      background: colors[i % colors.length],
                    }}
                  />
                </span>
              </div>
            ))}
          </div>
        </section>
        <section>
          <header>
            <b>{t("活动")} · Token</b>
            <small>{t("近 12 个月")}</small>
          </header>
          <ContributionCalendarChart data={calendar} />
          <footer>
            {t("活跃天数")}{" "}
            <b>
              {activity.length} / {calendar.length}
            </b>
            {t("日均")}{" "}
            <b>
              {compact.format(
                sum(activity.map((d) => d.tokens)) / (activity.length || 1),
              )}
            </b>
            {t("当前连续天数")} <b>{streak}</b>
            {t("最长连续天数")} <b>{longest}</b>
          </footer>
        </section>
        <section>
          <header>
            <b>{t("按小时的分布")}</b>
            <small>{t("近 30 天")}</small>
          </header>
          <div className={s.hours}>
            {hourly.map((v, i) => (
              <div
                className={s.column}
                key={i}
                title={i + ":00 – " + (i + 1) + ":00 · " + pct(v, sum(hourly))}
              >
                <div
                  className={s.stack}
                  style={{
                    height: (100 * v) / (maxHour || 1) + "%",
                    background: i === busy ? "#168af5" : "#92dba6",
                  }}
                />
                {i % 6 === 0 && <small>{i}:00</small>}
              </div>
            ))}
          </div>
          <footer>
            {t("最忙")} <b>{maxHour ? busy + ":00" : "—"}</b>09:00–18:00{" "}
            <b>{pct(sum(hourly.slice(9, 18)), sum(hourly))}</b>
          </footer>
        </section>
      </div>
    </div>
  );
}
