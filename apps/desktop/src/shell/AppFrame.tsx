//! Hosts the shared title bar above routed desktop pages.
import { Outlet } from "react-router-dom";
import styles from "./AppFrame.module.scss";
import { AppHeader } from "./AppHeader";

export function AppFrame() {
  return (
    <div className={styles.shell}>
      <AppHeader />
      <Outlet />
    </div>
  );
}
