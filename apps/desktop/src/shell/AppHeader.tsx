//! Places the Agent toolbar between platform chrome and the window controls.
import { useMatch } from "react-router-dom";
import { desktop } from "../shared/native/platform";
import { WindowControls } from "./WindowControls";
import { MacTrafficLights } from "./MacTrafficLights";
import styles from "./AppHeader.module.scss";

export function AppHeader() {
  const workspace = useMatch("/remote/agent");
  return <header className={styles.root}>
    <div className={styles.dragLayer} data-tauri-drag-region aria-hidden="true" />
    <div className={styles.uiLayer}>
      {desktop.trafficLights && <div className={styles.trafficLights}>
        {desktop.previewLights && <MacTrafficLights />}
      </div>}
      {desktop.windowButtons && <div className={styles.identity} data-agent-brand="" aria-label="QueryOne-Byok">
        <span className={styles.wordmarkGroup}>
          <span className={styles.wordmark}>QueryOne</span>
          <span className={styles.wordmarkBadge}>byok</span>
        </span>
      </div>}
      {workspace && <div data-agent-actions="" className={styles.workspaceActions} />}
      <div className={styles.trailing}>
        {workspace && <div data-agent-switch="" className={styles.workspaceSwitch} />}
        {desktop.windowButtons && <WindowControls />}
      </div>
    </div>
  </header>;
}
