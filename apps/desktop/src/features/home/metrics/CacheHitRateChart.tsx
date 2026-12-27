import type { EChartsCoreOption } from "echarts/core";
import { useMemo } from "react";
import { EChart } from "../charts/EChart";
import styles from "./CacheHitRateChart.module.scss";

const valueColor = "#40c463";
const trackColor = "rgba(139, 148, 158, 0.20)";

export function CacheHitRateChart({ rate }: { rate: number }) {
  const finiteRate = Number.isFinite(rate) ? rate : 0;
  const percentage = Math.max(0, Math.min(100, finiteRate * 100));
  const label = Number.isFinite(rate) ? `${percentage.toFixed(2)}%` : "--";

  const option = useMemo<EChartsCoreOption>(() => ({
    animationDuration: 480,
    animationDurationUpdate: 360,
    animationEasing: "cubicOut",
    animationEasingUpdate: "cubicOut",
    series: [{
      type: "gauge",
      min: 0,
      max: 100,
      startAngle: 180,
      endAngle: 0,
      center: ["50%", "50%"],
      radius: "90%",
      silent: true,
      pointer: { show: false },
      progress: {
        show: true,
        roundCap: true,
        width: 11,
        itemStyle: { color: percentage > 0 ? valueColor : "transparent" },
      },
      axisLine: {
        roundCap: true,
        lineStyle: { width: 11, color: [[1, trackColor]] },
      },
      axisTick: { show: false },
      splitLine: { show: false },
      axisLabel: { show: false },
      anchor: { show: false },
      title: { show: false },
      detail: { show: false },
      data: [{ value: percentage }],
    }],
  }), [percentage]);

  return <div className={styles.root} role="img" aria-label={t("缓存命中率 {rate}", { rate: label })}>
    <EChart className={styles.chart} option={option} />
    <div className={styles.label}>{label}</div>
  </div>;
}
