import { TrayDashboard } from "../features/tray/TrayDashboard";
import { App } from "../App";
import { useI18n } from "./store";

export function I18nRoot() {
  useI18n();
  return location.hash === "#/tray" ? <TrayDashboard /> : <App />;
}
