import { useEffect, useState } from "react";
import {
  currentAppVersion,
  hasDockVisibilitySetting,
  hasNativeAppLifecycle,
  readAutostart,
  readDesktopSettings,
  writeAutostart,
  writeDockIconVisibility,
  writeSilentStart,
} from "../../shared/native/appLifecycle";
import { Select } from "../../shared/ui/Select";
import { api, type DesktopSettings } from "../../shared/api";
import { updateStore, useUpdateStore } from "../../shared/store/updateStore";
import { Button } from "../../shared/ui/Button";
import { Switch } from "../../shared/ui/Switch";
import { TitledCard } from "../../shared/ui/TitledCard";
import { useMessage } from "../../shared/ui/message";
import styles from "./AppLifecycleSettingsCard.module.scss";

export function AppLifecycleSettingsCard() {
  const message = useMessage();
  const native = hasNativeAppLifecycle();
  const dockVisibilitySetting = hasDockVisibilitySetting();
  const {
    availableVersion,
    releaseUrl,
    canInstallInApp,
    checking,
    installing,
    autoCheckEnabled,
  } = useUpdateStore();
  const [version, setVersion] = useState("…");
  const [autostart, setAutostart] = useState(false);
  const [loadingAutostart, setLoadingAutostart] = useState(native);
  const [startupPage, setStartupPage] = useState<DesktopSettings["startup_page"]>("model-config");
  const [silentStart, setSilentStart] = useState(false);
  const [dockIconVisible, setDockIconVisible] = useState(true);
  const [loadingDesktopSettings, setLoadingDesktopSettings] = useState(native);

  useEffect(() => {
    let disposed = false;
    void currentAppVersion().then((next) => { if (!disposed) setVersion(next); });
    if (native) {
      void readAutostart()
        .then((enabled) => { if (!disposed) setAutostart(enabled); })
        .catch((cause) => message(cause instanceof Error ? cause.message : String(cause)))
        .finally(() => { if (!disposed) setLoadingAutostart(false); });
      void readDesktopSettings()
        .then((settings) => {
          if (disposed) return;
          setStartupPage(settings.startup_page);
          setSilentStart(settings.silent_start);
          setDockIconVisible(settings.show_dock_icon);
        })
        .catch(() => {})
        .finally(() => {
          if (disposed) return;
          setLoadingDesktopSettings(false);
        });
    }
    return () => { disposed = true; };
  }, [message, native]);

  const chooseStartupPage = async (page: DesktopSettings["startup_page"]) => {
    if (page === startupPage) return;
    setLoadingDesktopSettings(true);
    try {
      const settings = await readDesktopSettings();
      const saved = await api.setDesktopSettings({ ...settings, startup_page: page });
      setStartupPage(saved.startup_page);
    } catch (cause) {
      message(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoadingDesktopSettings(false);
    }
  };

  const toggleAutostart = async (enabled: boolean) => {
    try {
      setLoadingAutostart(true);
      await writeAutostart(enabled);
      setAutostart(await readAutostart());
      message(enabled ? t("已开启开机启动") : t("已关闭开机启动"));
    } catch (cause) {
      message(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoadingAutostart(false);
    }
  };

  const toggleSilentStart = async (enabled: boolean) => {
    try {
      setLoadingDesktopSettings(true);
      await writeSilentStart(enabled);
      setSilentStart(enabled);
      message(enabled ? t("已开启静默启动") : t("已关闭静默启动"));
    } catch (cause) {
      message(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoadingDesktopSettings(false);
    }
  };

  const toggleDockIcon = async (visible: boolean) => {
    try {
      setLoadingDesktopSettings(true);
      await writeDockIconVisibility(visible);
      setDockIconVisible(visible);
      message(visible ? t("已显示 Dock 栏图标") : t("已隐藏 Dock 栏图标"));
    } catch (cause) {
      message(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoadingDesktopSettings(false);
    }
  };

  const toggleAutoCheckUpdates = (enabled: boolean) => {
    updateStore.setAutoCheckEnabled(enabled);
    message(enabled ? t("已开启自动检测更新") : t("已关闭自动检测更新"));
    if (enabled && native) {
      void updateStore.check().catch(() => {});
    }
  };

  const openReleasePage = () => {
    if (!releaseUrl) return;
    void api.openExternalUrl(releaseUrl)
      .catch((cause) => message(cause instanceof Error ? cause.message : String(cause)));
  };

  const checkUpdate = async () => {
    try {
      const nextVersion = await updateStore.check();
      message(nextVersion ? t("发现新版本 {version}", { version: nextVersion }) : t("当前已是最新版本"));
    } catch (cause) {
      const error = cause instanceof Error ? cause.message : String(cause);
      message(t("检查更新失败：{error}", { error }));
    }
  };

  const updateNow = async () => {
    try {
      await updateStore.install();
    } catch (cause) {
      const error = cause instanceof Error ? cause.message : String(cause);
      message(t("安装更新失败：{error}", { error }));
    }
  };

  return <TitledCard title={t("应用设置")}>
    <div className={styles.row}>
      <div>
        <strong>{t("启动页面")}</strong>
        <small>{t("选择启动时打开的页面。将文件或文件夹拖到应用图标上会直接打开 IDE。")}</small>
      </div>
      <div className={styles.startupPage}>
        <Select
          ariaLabel={t("启动页面")}
          value={startupPage}
          disabled={!native || loadingDesktopSettings}
          options={[
            { value: "agent", label: "Agent" },
            { value: "ide", label: "IDE" },
            { value: "model-config", label: t("模型配置") },
          ]}
          onChange={(page) => void chooseStartupPage(page as DesktopSettings["startup_page"])}
        />
      </div>
    </div>
    <div className={styles.row}>
      <div>
        <strong>{t("开机启动")}</strong>
        <small>{t("登录系统后自动启动 QueryOne-Byok。")}</small>
      </div>
      <Switch
        checked={autostart}
        disabled={!native || loadingAutostart}
        label={t("开机启动")}
        onChange={(enabled) => void toggleAutostart(enabled)}
      />
    </div>
    {autostart && <div className={styles.row}>
      <div>
        <strong>{t("静默启动")}</strong>
        <small>{t("开机启动时不显示主窗口，仅保留系统托盘图标。")}</small>
      </div>
      <Switch
        checked={silentStart}
        disabled={!native || loadingDesktopSettings}
        label={t("静默启动")}
        onChange={(enabled) => void toggleSilentStart(enabled)}
      />
    </div>}
    {dockVisibilitySetting && <div className={styles.row}>
      <div>
        <strong>{t("在 Dock 栏显示")}</strong>
        <small>{t("关闭后隐藏 Dock 栏图标，仍可通过菜单栏图标打开应用。")}</small>
      </div>
      <Switch
        checked={dockIconVisible}
        disabled={loadingDesktopSettings}
        label={t("在 Dock 栏显示")}
        onChange={(visible) => void toggleDockIcon(visible)}
      />
    </div>}
    <div className={styles.row}>
      <div>
        <strong>{t("自动检测更新")}</strong>
        <small>{t("启动及定期自动检查新版本并弹出提醒，不会自动下载安装包。")}</small>
      </div>
      <Switch
        checked={autoCheckEnabled}
        disabled={!native}
        label={t("自动检测更新")}
        onChange={toggleAutoCheckUpdates}
      />
    </div>
    <div className={styles.row}>
      <div>
        <strong>{t("软件更新")}</strong>
        <small>{availableVersion
          ? t("发现新版本 v{version}（当前 v{current}）", { version: availableVersion, current: version })
          : t("当前版本 {version}", { version })}</small>
      </div>
      {availableVersion
        ? <div className={styles.updateActions}>
            {releaseUrl && <Button size="small" onClick={openReleasePage}>
              {t("打开发布页")}
            </Button>}
            {canInstallInApp && <Button size="small" variant="primary" disabled={installing} onClick={() => void updateNow()}>
              {installing ? t("安装中…") : t("下载并安装")}
              <span className={styles.updateDot} aria-hidden="true" />
            </Button>}
          </div>
        : <Button size="small" disabled={!native || checking} onClick={() => void checkUpdate()}>
            {checking ? t("检查中…") : t("检查更新")}
          </Button>}
    </div>
  </TitledCard>;
}
