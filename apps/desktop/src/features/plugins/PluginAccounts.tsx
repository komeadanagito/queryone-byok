//! Shares plugin account actions and the active account dialog across model pages.
import { useState } from "react";
import type { PluginDescriptor } from "../../shared/api";
import { Button } from "../../shared/ui/Button";
import { Modal } from "../../shared/ui/Modal";
import { PluginAddPanel, PluginSettingsPanel } from "./PluginResourcePanels";

export function usePluginAccounts(plugins: PluginDescriptor[]) {
  const [panel, setPanel] = useState<{ id: string; mode: "add" | "settings" } | null>(null);
  // Resource changes replace the plugin snapshot while the dialog stays open.
  const current = plugins.find((plugin) => plugin.id === panel?.id);
  const close = () => setPanel(null);
  const open = (id: string, mode: "add" | "settings") => setPanel({ id, mode });
  const settings = (id: string) => open(id, "settings");
  const actions = (plugin: PluginDescriptor, disabled: boolean) => <>
    <Button size="small" disabled={disabled} onClick={() => open(plugin.id, "add")}>
      {t("添加账号")}
    </Button>
    {plugin.resources.some((group) => group.resources.length > 0) &&
      <Button size="small" disabled={disabled} onClick={() => settings(plugin.id)}>{t("账号管理")}</Button>}
  </>;
  const dialog = current && panel && <Modal
    fullHeight
    open
    title={panel.mode === "settings" ? t("{name} 账号管理", { name: current.name }) : t("添加 {name} 账号", { name: current.name })}
    onClose={close}
    onSubmit={close}
    submitLabel={t("完成")}
  >
    {panel.mode === "add"
      ? <PluginAddPanel plugin={current} onConfigured={close} />
      : <PluginSettingsPanel plugin={current} />}
  </Modal>;
  return { actions, settings, open, dialog };
}
