//! Names native terminal profiles and stores the user's default profile and text size.
export type Profile = { kind: "powershell" } | { kind: "cmd" } | { kind: "wsl" | "login"; name: string };

export function profileName(profile: Profile) {
  if (profile.kind === "powershell") return "Windows PowerShell";
  if (profile.kind === "cmd") return "Command Prompt";
  return profile.name;
}

export function sendTerminal(id: string, value: Record<string, unknown>) {
  window.frameElement?.dispatchEvent(
    new CustomEvent("workspace-tool", { detail: { id, action: "terminal", value } }),
  );
}

export function listProfiles(): Promise<Profile[]> {
  if (!window.frameElement?.hasAttribute("data-native-tools")) return Promise.resolve([]);
  return new Promise((resolve) => sendTerminal(crypto.randomUUID(), { action: "profiles", resolve }));
}

export type Preferences = { shell: string; size: number };
const key = "queryone.terminal.preferences";

export function readPreferences(): Preferences {
  const settings = { shell: "", size: 14 };
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "{}");
    if (typeof saved.shell === "string") settings.shell = saved.shell;
    if (Number.isInteger(saved.size) && saved.size >= 10 && saved.size <= 24) settings.size = saved.size;
  } catch {
    // The terminal is usable even when WebView storage is unavailable.
  }
  return settings;
}

export function savePreferences(preferences: Preferences) {
  try {
    localStorage.setItem(key, JSON.stringify(preferences));
  } catch {
    // The caller still applies these settings to the open tabs.
  }
}
