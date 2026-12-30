//! Serializes local IDE requests over the desktop's cancellable workspace channel.
export type ToolEvent =
  | { type: "stdout" | "stderr"; text: string }
  | { type: "message"; data: string; session?: number }
  | { type: "files"; paths: string[]; manifests: boolean }
  | { type: "exit"; code: number | null; stopped: boolean; text?: string };

type Request = { type: string; [name: string]: unknown };
type Handler = (event: ToolEvent) => void;
export type Process = ReturnType<typeof launch>;

export function localTools(root: string) {
  return !root.startsWith("ssh://") && !!window.frameElement?.hasAttribute("data-ide-services");
}

export function invokeIde<T>(
  root: string,
  request: Request,
  signal?: AbortSignal,
  emit?: Handler,
  id = crypto.randomUUID(),
) {
  return new Promise<T>((resolve, reject) => {
    const cancel = () => reject(new DOMException("Cancelled", "AbortError"));
    if (signal?.aborted) return cancel();
    signal?.addEventListener("abort", cancel, { once: true });
    const value = {
      root,
      request,
      signal,
      emit,
      resolve(result: T) {
        signal?.removeEventListener("abort", cancel);
        resolve(result);
      },
      reject(reason: unknown) {
        signal?.removeEventListener("abort", cancel);
        reject(new Error(String(reason)));
      },
    };
    const event = new CustomEvent("workspace-tool", {
      cancelable: true,
      detail: { action: "ide", id, value },
    });
    window.frameElement?.dispatchEvent(event);
    if (!event.defaultPrevented) value.reject("Desktop workspace unavailable");
  });
}

export function launch(root: string, request: Request, emit: Handler) {
  const abort = new AbortController();
  const id = crypto.randomUUID();
  const ready = invokeIde<void>(root, request, abort.signal, emit, id);
  let pending = ready;
  return {
    ready,
    write(data: string, session = 0) {
      pending = pending.then(() => {
        abort.signal.throwIfAborted();
        return invokeIde<void>(root, { type: "write", data, session }, undefined, undefined, id);
      });
      return pending;
    },
    stop: () => ready.then(() => invokeIde<void>(root, { type: "stop" }, undefined, undefined, id)),
    dispose: () => abort.abort(),
  };
}

export const readText = (root: string, path: string) => invokeIde<string>(root, { type: "read", path });
