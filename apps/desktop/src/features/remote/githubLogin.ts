//! Opens GitHub's device page for the IDE frame that started the native CLI login.
import { Channel, invoke } from "@tauri-apps/api/core";
import { api } from "../../shared/api";

type LoginResult = "success" | "failed" | "missing_cli" | "invalid_challenge" | "timeout";
type LoginRequest = {
  signal: AbortSignal;
  verify: (step: {
    code: string;
    copied?: boolean;
    browser?: "manual" | "opened" | "failed";
    copy: () => Promise<void>;
    open: () => Promise<void>;
  }) => void;
  resolve: (result: LoginResult) => void;
};

function tryAction(action: () => Promise<void>) {
  return action().then(
    () => true,
    () => false,
  );
}

export function startGitHubLogin(host: HTMLIFrameElement, request: LoginRequest) {
  const owner = host.contentDocument;
  const id = crypto.randomUUID();
  let running = true;
  const active = () => running && host.isConnected && owner === host.contentDocument;
  const cancel = () => {
    if (!running) return;
    running = false;
    request.signal.removeEventListener("abort", cancel);
    void invoke("workspace_github_login", { id, request: { action: "cancel" } }).catch(() => {});
  };
  const finish = (result: LoginResult) => {
    if (active()) request.resolve(result);
    running = false;
    request.signal.removeEventListener("abort", cancel);
  };
  const output = new Channel<string>();
  output.onmessage = async (code) => {
    if (!active()) return;
    const step = {
      code,
      copy: () => api.copyCursorText(code),
      open: () => api.openExternalUrl("https://github.com/login/device"),
    };
    // The code must stay usable even if the OS clipboard or browser launch stalls.
    request.verify(step);
    const copied = await tryAction(step.copy);
    if (!active()) return;
    if (!copied) return request.verify({ ...step, copied, browser: "manual" });
    request.verify({ ...step, copied });
    const opened = await tryAction(step.open);
    if (active()) request.verify({ ...step, copied, browser: opened ? "opened" : "failed" });
  };
  request.signal.addEventListener("abort", cancel, { once: true });
  void invoke("workspace_github_login", { id, request: { action: "start", output } }).then(
    () => finish("success"),
    (error) =>
      finish(
        error === "timeout" || error === "missing_cli" || error === "invalid_challenge" ? error : "failed",
      ),
  );
  return cancel;
}
