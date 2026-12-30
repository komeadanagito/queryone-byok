//! One window policy for the desktop shell and its embedded Agent workspace.
export type DesktopPlatform = "macos" | "windows" | "linux";

export function detectPlatform(host: string | undefined, agent: string): DesktopPlatform {
  if (host === "windows" || host === "macos" || host === "linux") return host;
  if (/Macintosh|Mac OS X|MacIntel|iPhone|iPad|iPod/i.test(agent)) return "macos";
  return /Windows|Win32/i.test(agent) ? "windows" : "linux";
}

export function platformProfile(os: DesktopPlatform, native: boolean) {
  const mac = os === "macos";
  return {
    os,
    native,
    windowBrand: native && os === "windows",
    windowButtons: native && !mac,
    trafficLights: mac,
    previewLights: mac && !native,
    nativeSearch: native && mac,
    dockVisibility: native && mac,
    bottomInset: os === "windows" ? 6 : 0,
    ideInsets: mac ? { start: 80, end: 8 } : { start: 8, end: 112 },
  };
}

export function shortcut(os: DesktopPlatform, key: string) {
  return (os === "macos" ? "⌘" : "Ctrl+") + key;
}
