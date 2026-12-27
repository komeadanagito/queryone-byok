//! Entry point mounting the QueryOne × T3 Code Agent Web application.
import { installInteractionMotion } from "../../desktop/src/shared/motion/interaction";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App";
import "./index.css";

installInteractionMotion();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
