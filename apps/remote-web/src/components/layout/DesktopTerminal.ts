//! Keep the desktop terminal engine out of native phone bundles.
import { lazy } from "react";

export const TerminalPanel = import.meta.env.VITE_MOBILE === "1"
  ? null
  : lazy(() => import("./TerminalPanel").then(({ TerminalPanel }) => ({ default: TerminalPanel })));
