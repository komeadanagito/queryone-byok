//! Routes native workspace requests from the trusted desktop Agent frame.
import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { api } from "../../shared/api";
import { startGitHubLogin } from "./githubLogin";
import { ideBridge } from "./ideBridge";

export function connectWorkspaceTools(host: HTMLIFrameElement, message: (value: string) => void) {
  // A delayed creation must finish before a subsequent hide or close.
  let pending = Promise.resolve();
  let cancelLogin: (() => void) | undefined;
  const browsers = new Set<string>();
  const shells = new Map<string, Channel<ArrayBuffer>>();
  const ide = ideBridge(host);
  const publish = (event: string, detail: unknown) => {
    if (host.isConnected) host.dispatchEvent(new CustomEvent(event, { detail }));
  };
  const browser = (id: string, action: string, address = "", bounds?: unknown) => {
    if (action === "open") browsers.add(id);
    if (action === "close") browsers.delete(id);
    pending = pending
      .then(() => invoke<void>("workspace_browser", { id, action, address, bounds }))
      .catch((error) => {
        if (host.isConnected) message(String(error));
      });
  };
  const terminal = (id: string, request: { action: string }) => {
    const channel = request.action === "open" ? new Channel<ArrayBuffer>() : null;
    const send = (data: unknown) => {
      if (shells.get(id) === channel) publish("workspace-terminal-" + id, data);
    };
    if (channel) {
      shells.set(id, channel);
      channel.onmessage = send;
    }
    if (request.action === "close") shells.delete(id);
    pending = pending
      .then(() => invoke<void>("workspace_terminal", { id, request, output: channel }))
      .catch((error) => {
        if (host.isConnected) message(String(error));
        if (channel) send(new ArrayBuffer(0));
      });
  };
  const receive = (event: Event) => {
    if (event.target !== host || !("detail" in event)) return;
    const { id, action, value, bounds } = (event as CustomEvent).detail;
    if (action === "ide") {
      event.preventDefault();
      void ide.request(id, value);
      return;
    }
    if (action === "github-login") {
      if (!value?.signal || value.signal.aborted || typeof value.verify !== "function" || typeof value.resolve !== "function") return;
      cancelLogin?.();
      cancelLogin = startGitHubLogin(host, value);
      return;
    }
    if (action === "terminal" && value.action === "profiles") {
      if (typeof value.resolve !== "function") return;
      void invoke("workspace_terminal", { id, request: { action: "profiles" } }).then(
        value.resolve,
        (error) => {
          if (host.isConnected) message(String(error));
          value.resolve([]);
        },
      );
      return;
    }
    if (typeof value?.resolve === "function") {
      const { root, path, original, text, folder, name, directory, resolve } = value;
      let operation: Promise<unknown>;
      switch (action) {
        case "preview":
          if (typeof path === "string") void invoke("workspace_preview", { path }).then(resolve, () => resolve(null));
          return;
        case "save":
          operation = invoke("workspace_save", { root, path, original, text });
          break;
        case "create":
          operation = invoke("workspace_create", { root, folder, name, contents: directory ? null : text ?? "" });
          break;
        case "rename":
          operation = invoke("workspace_rename", { root, path, name, directory });
          break;
        case "delete":
          operation = invoke("workspace_delete", { root, path, directory });
          break;
        case "copy-path":
          operation = api.copyCursorText(text);
          break;
        default:
          return;
      }
      void operation.then(
        () => resolve(true),
        (error) => resolve(false, String(error)),
      );
      return;
    }
    if (action === "terminal") terminal(id, value);
    else browser(id, action, value, bounds);
  };
  const unlisten = listen<[string, string, string]>("workspace-dom-path", ({ payload: [id, path, url] }) => {
    if (browsers.has(id)) publish("workspace-selector-" + id, { path, url });
  });
  host.addEventListener("workspace-tool", receive);
  return () => {
    host.removeEventListener("workspace-tool", receive);
    ide.close();
    cancelLogin?.();
    for (const id of shells.keys()) terminal(id, { action: "close" });
    for (const id of browsers) browser(id, "close");
    void unlisten.then((stop) => stop());
  };
}
