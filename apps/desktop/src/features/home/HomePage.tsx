//! Coordinates independent dashboard ranges and annual activity.
import { calendarDays } from "./charts/calendarDays";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, type Overview } from "../../shared/api";
import { Dashboard } from "./overview/Dashboard";
import { PageContent } from "../../shell/layout/PageContent";
import type { VirtualPageSection } from "../../shell/layout/VirtualPage";
import {
  OverviewTimeRangeFilter,
  type OverviewRangePreset,
  type QuickPreset,
} from "./overview/OverviewTimeRangeFilter";
import { PageActions } from "../../shell/PageActions";
import { appStore, useAppStore } from "../../shared/store/appStore";
import {
  formatTimeInput,
  parseTimeInput,
} from "../../shared/utils/parseTimeInput";
import { modelProviderName } from "../../shared/utils/modelProvider";
import { pluginModelOptions } from "../../shared/utils/pluginModelOptions";
import { claudeIcon, openAiIcon } from "../../shared/ui/icons";
import magpieLogoUrl from "../../shared/assets/provider-icons/magpie.png";
import { useI18n } from "../../i18n/store";
import { useMessage } from "../../shared/ui/message";
import { presetRange, type TimeRange } from "./overview/presetRange";

export function HomePage() {
  const { overview, busy, models, plugins } = useAppStore();
  const { locale } = useI18n();
  const message = useMessage();
  const [preset, setPreset] = useState<OverviewRangePreset>("today");
  const [quick, setQuick] = useState<QuickPreset | null>(null);
  const [customRange, setCustomRange] = useState<TimeRange | null>(null);
  const [customOpen, setCustomOpen] = useState(false);
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const [selectedModels, setSelectedModels] = useState<string[]>([]);
  const [appliedModels, setAppliedModels] = useState<string[]>([]);
  const [rangeOverview, setRangeOverview] = useState<Overview | null>(null);
  const [rangeBusy, setRangeBusy] = useState(false);
  const [previous, setPrevious] = useState<Overview | null>(null);
  const [history, setHistory] = useState<Overview | null>(null);
  const [hourData, setHourData] = useState<Overview["series"]>([]);
  const selectedRange = preset === "custom" ? customRange : presetRange(preset);

  useEffect(() => {
    if (!selectedRange) return;
    let active = true;
    setRangeBusy(true);
    setPrevious(null);
    setHourData([]);
    if (preset === "today") {
      const start = new Date(selectedRange.startMs),
        end = new Date(selectedRange.endMs);
      start.setDate(start.getDate() - 1);
      end.setDate(end.getDate() - 1);
      void api
        .overview({
          startMs: start.getTime(),
          endMs: end.getTime(),
          modelHashes: appliedModels,
        })
        .then(
          (result) => {
            if (active) setPrevious(result);
          },
          () => {},
        );
    }
    void api
      .overview({
        bucketMs: preset === "today" ? 3600000 : undefined,
        ...selectedRange,
        modelHashes: appliedModels,
      })
      .then(
        async (next) => {
          if (!active) return;
          setRangeOverview(next);
          if (next.granularity !== "day") {
            setHourData(next.series);
            return;
          }

          // Keep each query within the server's 1440 explicit bucket limit.
          try {
            const series: Overview["series"] = [];
            for (
              let startMs = selectedRange.startMs;
              active && startMs < selectedRange.endMs;
            ) {
              const endMs = Math.min(
                startMs + 59 * 86400000,
                selectedRange.endMs,
              );
              const part = await api.overview({
                startMs,
                endMs,
                bucketMs: 3600000,
                modelHashes: appliedModels,
              });
              series.push(...part.series);
              startMs = endMs;
            }
            if (active) setHourData(series);
          } catch (error) {
            if (active) {
              setHourData([]);
              message(String(error));
            }
          }
        },
        (cause) => {
          if (active)
            message(cause instanceof Error ? cause.message : String(cause));
        },
      )
      .finally(() => {
        if (active) setRangeBusy(false);
      });
    return () => {
      active = false;
    };
  }, [preset, customRange, overview, appliedModels, message]);

  useEffect(() => {
    let live = true;
    const endMs = Date.now();
    void api
      .overview({
        startMs: endMs - 30 * 86400000,
        endMs,
        bucketMs: 3600000,
        modelHashes: appliedModels,
      })
      .then(
        (data) => {
          if (live) setHistory(data);
        },
        () => {
          if (live) setHistory(null);
        },
      );
    return () => {
      live = false;
    };
  }, [overview, appliedModels]);
  const contribution = useMemo(
    () => calendarDays(overview.series, Date.now()),
    [overview.series],
  );
  const inspectDay = useMemo(() => {
    const cache = new Map<string, Promise<Overview>>();
    return (date: string) => {
      const startMs = Date.parse(date);
      if (!cache.has(date))
        cache.set(
          date,
          api
            .overview({
              startMs,
              endMs: startMs + 86400000,
              bucketMs: 3600000,
              modelHashes: appliedModels,
            })
            .catch((error) => {
              cache.delete(date);
              throw error;
            }),
        );
      return cache.get(date)!;
    };
  }, [overview.series, appliedModels]);
  const selectDay = useCallback((date: string) => {
    const startMs = Date.parse(date),
      endMs = startMs + 86400000;
    setCustomStart(formatTimeInput(new Date(startMs)));
    setCustomEnd(formatTimeInput(new Date(endMs)));
    setSelectedModels([]);
    setAppliedModels([]);
    setQuick(null);
    setCustomRange({ startMs, endMs });
    setPreset("custom");
    setCustomOpen(false);
  }, []);
  const openCustom = (open: boolean) => {
    if (open && !customStart && !customEnd) {
      const now = new Date();
      setCustomEnd(formatTimeInput(now));
      setCustomStart(formatTimeInput(new Date(now.getTime() - 60 * 60_000)));
    }
    setCustomOpen(open);
  };
  const applyCustom = () => {
    const startMs = parseTimeInput(customStart);
    const endMs = parseTimeInput(customEnd);
    if (startMs === null || endMs === null || startMs >= endMs) return;
    setCustomRange({ startMs, endMs });
    setAppliedModels(selectedModels);
    setQuick(null);
    setPreset("custom");
    setCustomOpen(false);
  };
  const selectQuick = (durationMs: number) => {
    const end = new Date();
    const start = new Date(end.getTime() - durationMs);
    setCustomStart(formatTimeInput(start));
    setCustomEnd(formatTimeInput(end));
    setCustomRange({ startMs: start.getTime(), endMs: end.getTime() });
    setAppliedModels(selectedModels);
    setQuick(
      durationMs === 4 * 60 * 60_000 ? "four-hours" : "twenty-four-hours",
    );
    setPreset("custom");
    setCustomOpen(false);
  };
  const selectPreset = (value: Exclude<OverviewRangePreset, "custom">) => {
    setPreset(value);
    setQuick(null);
    setCustomOpen(false);
  };
  const refresh = async () => {
    await appStore.refresh();
  };
  const modelOptions = useMemo(
    () => [
      ...models.map((model) => ({
        value: model.model_hash,
        label: model.display_name,
        group: modelProviderName(model),
        ...(model.gateway_capabilities
          ? { iconSrc: magpieLogoUrl }
          : { icon: model.type === "anthropic" ? claudeIcon : openAiIcon }),
      })),
      ...pluginModelOptions(plugins, locale),
    ],
    [models, plugins, locale],
  );
  const sections: VirtualPageSection[] = [
    {
      key: "dashboard",
      estimatedHeight: 800,
      content: rangeOverview ? (
        <Dashboard
          previous={previous}
          data={rangeOverview}
          history={history}
          rhythm={{ calendar: contribution, hourData, inspectDay, selectDay }}
          today={preset === "today"}
          locale={locale}
        />
      ) : null,
    },
  ];

  return (
    <>
      <PageActions>
        <OverviewTimeRangeFilter
          value={preset}
          quick={quick}
          customOpen={customOpen}
          customStart={customStart}
          customEnd={customEnd}
          modelOptions={modelOptions}
          selectedModels={selectedModels}
          busy={busy || rangeBusy}
          onSelect={selectPreset}
          onQuickSelect={selectQuick}
          onCustomOpenChange={openCustom}
          onCustomStartChange={setCustomStart}
          onCustomEndChange={setCustomEnd}
          onSelectedModelsChange={setSelectedModels}
          onCustomApply={applyCustom}
          onRefresh={() => void refresh()}
        />
      </PageActions>
      <PageContent title={t("概览")} sections={sections} />
    </>
  );
}
