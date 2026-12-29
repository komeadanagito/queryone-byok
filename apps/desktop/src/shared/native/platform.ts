//! Resolve the runtime once before rendering the shell or starting native services.
import { isTauri } from "@tauri-apps/api/core";
import { detectPlatform, platformProfile } from "../../../../desktop-platform";

const root = document.documentElement;
const os = detectPlatform(root.dataset.platform, navigator.userAgent);
export const desktop = platformProfile(os, isTauri() || "__TAURI_INTERNALS__" in window);
root.dataset.platform = os;
root.style.setProperty("--window-corner-safe-bottom", desktop.bottomInset + "px");
root.style.setProperty("--window-controls-start", desktop.ideInsets.start + "px");
