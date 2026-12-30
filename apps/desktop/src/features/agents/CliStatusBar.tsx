//! Displays installation and update actions for one desktop app or CLI.
import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { IconifyIcon } from "@iconify/react/offline";
import { api, type CliToolId, type CliToolStatus } from "../../shared/api";
import antigravityIconUrl from "../../shared/assets/icons/antigravity.svg";
import cursorIconUrl from "../../shared/assets/icons/cursor.svg";
import grokIconUrl from "../../../../../server/plugins/build-in/grok-auth/assets/grok.svg?inline";
import deltaIconUrl from "../../shared/assets/icons/delta.png";
import { Button } from "../../shared/ui/Button";
import { Card } from "../../shared/ui/Card";
import controls from "../../shared/ui/Controls.module.scss";
import { Icon } from "../../shared/ui/Icon";
import { claudeIcon, openAiIcon, openCodeIcon, refreshIcon, zedIcon } from "../../shared/ui/icons";
import { useMessage } from "../../shared/ui/message";
import styles from "./CliStatusBar.module.scss";

const statusCache = new Map<CliToolId, CliToolStatus>();

function toolIconFor(toolId: CliToolId): { icon?: IconifyIcon; src?: string } {
  switch (toolId) {
    case "claude_code":
      return { icon: claudeIcon };
    case "opencode": return { icon: openCodeIcon };
    case "codex":
      return { icon: openAiIcon };
    case "zed":
      return { icon: zedIcon };
    case "delta":
      return { src: deltaIconUrl };
    case "cursor":
      return { src: cursorIconUrl };
    case "grok":
      return { src: grokIconUrl };
    case "antigravity":
      return { src: antigravityIconUrl };
  }
}

export function CliStatusBar({
  toolId,
  label,
  extraActions,
}: {
  toolId: CliToolId;
  label: string;
  extraActions?: ReactNode;
}) {
  const message = useMessage();
  const [status, setStatus] = useState<CliToolStatus | null>(() => statusCache.get(toolId) ?? null);
  const [checking, setChecking] = useState(false);
  const [updating, setUpdating] = useState(false);

  const check = useCallback(
    async (notifyOnError = false) => {
      setChecking(true);
      try {
        const next = await api.cliToolStatus(toolId, true);
        statusCache.set(toolId, next);
        setStatus(next);
      } catch (cause) {
        if (notifyOnError) {
          message(cause instanceof Error ? cause.message : String(cause));
        }
      } finally {
        setChecking(false);
      }
    },
    [message, toolId],
  );

  useEffect(() => {
    const cached = statusCache.get(toolId) ?? null;
    setStatus(cached);
    if (!cached) {
      void check(false);
    }
  }, [check, toolId]);

  useEffect(() => {
    const onGlobalRefresh = () => {
      void check(false);
    };
    window.addEventListener("byok:refresh", onGlobalRefresh);
    return () => window.removeEventListener("byok:refresh", onGlobalRefresh);
  }, [check]);

  const runUpdate = async () => {
    if (updating || checking) return;
    const installing = !status?.installed;
    setUpdating(true);
    try {
      const result = await api.updateCliTool(toolId);
      statusCache.set(toolId, result.status);
      setStatus(result.status);
      const version = result.status.installed_version;
      message(
        installing
          ? version ? t("{tool} 已安装 v{version}", { tool: label, version }) : t("{tool} 安装完成", { tool: label })
          : version
          ? t("{tool} 已更新至 v{version}", { tool: label, version })
          : t("{tool} 更新完成", { tool: label }),
      );
    } catch (cause) {
      message(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setUpdating(false);
    }
  };

  const showUpdateBtn = Boolean(
    status &&
      status.can_update &&
      (status.update_available || !status.installed || toolId === "antigravity"),
  );

  const toolIcon = toolIconFor(toolId);

  return (
    <Card className={styles.bar}>
      <div className={styles.left}>
        <span className={styles.appIcon} aria-hidden="true">
          {toolIcon.src ? <Icon src={toolIcon.src} size="1.05em" /> : <Icon icon={toolIcon.icon} size="1.05em" />}
        </span>
        <span className={styles.name}>{label}</span>
        {!status ? (
          <span className={styles.version}>{t("检测中…")}</span>
        ) : status.installed ? (
          <>
            <span className={styles.badge} data-tone="ok">{t("已安装")}</span>
            {status.installed_version && (
              <span className={styles.version}>v{status.installed_version}</span>
            )}
            {status.update_available && status.latest_version ? (
              <span className={styles.badge} data-tone="warn">
                {t("可更新 v{version}", { version: status.latest_version })}
              </span>
            ) : status.latest_version ? (
              <span className={styles.badge}>{t("已是最新")}</span>
            ) : null}
          </>
        ) : (
          <>
            <span className={styles.badge} data-tone="missing">{t("未安装")}</span>
            {status.install_hint && <code className={styles.hint} title={status.install_hint}>{status.install_hint}</code>}
          </>
        )}
      </div>

      <div className={styles.actions}>
        {extraActions}
        <button
          type="button"
          className={styles.checkBtn}
          disabled={checking || updating}
          onClick={() => void check(true)}
        >
          <Icon className={checking ? controls.spin : ""} icon={refreshIcon} size="0.95em" />
          {checking ? t("检查中…") : t("检查更新")}
        </button>
        {showUpdateBtn && (
          <Button
            size="small"
            variant={status?.update_available || !status?.installed ? "primary" : "secondary"}
            disabled={updating || checking}
            onClick={() => void runUpdate()}
          >
            {updating
              ? status?.installed ? t("更新中…") : t("安装中…")
              : !status?.installed
              ? t("安装")
              : t("更新")}
          </Button>
        )}
      </div>
    </Card>
  );
}
