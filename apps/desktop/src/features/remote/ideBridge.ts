//! Releases local IDE jobs when their requesting Agent document goes away.
import { Channel, invoke } from "@tauri-apps/api/core";

interface Call {
  root: string;
  request: { type: string };
  signal?: AbortSignal;
  emit?: (message: { type: string }) => void;
  resolve: (result: unknown) => void;
  reject: (error: unknown) => void;
}

export function ideBridge(host: HTMLIFrameElement) {
  const pending = new Map<string, () => void>();
  const release = () => {
    for (const stop of pending.values()) stop();
  };
  host.setAttribute("data-ide-services", "");
  host.addEventListener("load", release);
  return {
    async request(id: string, { root, request, emit, signal, resolve, reject }: Call) {
      const owner = host.contentDocument;
      if (!owner || owner.location.pathname !== "/__byok-api__/api/remote/agent/index.html") {
        reject("Local workspace unavailable");
        return;
      }
      const output = emit ? new Channel<{ type: string }>() : null;
      const finish = () => {
        signal?.removeEventListener("abort", stop);
        if (pending.get(id) === stop) pending.delete(id);
      };
      const stop = () => {
        finish();
        void invoke("workspace_ide", { root, id, request: { type: "stop" }, output: null }).catch(() => {});
      };
      if (signal?.aborted) return;
      if (output || signal) {
        pending.set(id, stop);
        signal?.addEventListener("abort", stop, { once: true });
      }
      if (output) {
        output.onmessage = (event) => {
          if (pending.get(id) !== stop || owner !== host.contentDocument) return;
          if (event.type === "exit") finish();
          emit!(event);
        };
      }
      try {
        const result = await invoke("workspace_ide", { root, id, request, output });
        if (!output) finish();
        if (signal?.aborted || owner !== host.contentDocument) {
          // A close can race the original invoke before Rust has registered the job.
          if (output) stop();
          return;
        }
        resolve(result);
      } catch (error) {
        finish();
        if (!signal?.aborted && owner === host.contentDocument) reject(String(error));
      }
    },
    close() {
      host.removeAttribute("data-ide-services");
      host.removeEventListener("load", release);
      release();
    },
  };
}
