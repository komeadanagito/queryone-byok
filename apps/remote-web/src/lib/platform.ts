//! Embedded workspaces follow their desktop host. Standalone browsers use their own OS.
import { detectPlatform, platformProfile, shortcut } from "../../../desktop-platform";

export function workspacePlatform() {
  const host = typeof window === "undefined"
    ? undefined
    : window.frameElement?.ownerDocument.documentElement.dataset.platform;
  return detectPlatform(host, typeof navigator === "undefined" ? "" : navigator.userAgent);
}

export function workspaceShortcut(key: string) {
  return shortcut(workspacePlatform(), key);
}

export function ideInsets(native: boolean) {
  return native ? platformProfile(workspacePlatform(), native).ideInsets : undefined;
}
