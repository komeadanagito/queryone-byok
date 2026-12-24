//! Shares the bound account portrait between the navigation and remote settings.
import { createContext, useEffect, useState } from "react";
import { api, type WebTunnelStatus } from "../../shared/api";
import { remoteAvatar } from "./remoteAccess";
import styles from "./RemoteControlPage.module.scss";

export const RemoteAccountTarget = createContext<(tunnel: WebTunnelStatus) => void>(() => {});

export function useRemoteAccount() {
  const [account, setAccount] = useState<WebTunnelStatus | null>(null);
  useEffect(() => {
    let active = true;
    void api.remote().then(({ web_tunnel }) => {
      // A login or logout on the remote page supersedes the startup snapshot.
      if (active) setAccount(current => current ?? web_tunnel);
    }).catch(() => {});
    return () => { active = false; };
  }, []);
  return [account, setAccount] as const;
}

export function RemoteAvatar({ tunnel, compact = false }: { tunnel: WebTunnelStatus; compact?: boolean }) {
  const avatar = remoteAvatar(tunnel);
  const [failed, setFailed] = useState<string | null>(null);
  if (!avatar) return null;
  const { initial, src } = avatar;
  return <span className={styles.avatar} data-compact={compact || undefined} aria-hidden="true">
    {src && src !== failed
      ? <img key={src} src={src} alt="" referrerPolicy="no-referrer" onError={() => setFailed(src)} />
      : initial}
  </span>;
}
