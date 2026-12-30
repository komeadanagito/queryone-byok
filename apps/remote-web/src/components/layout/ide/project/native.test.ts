//! Exercises channel ordering and cancellation across the webview boundary.
import { afterEach, expect, it, vi } from "vitest";
import { invokeIde, launch } from "./native";
afterEach(() => vi.unstubAllGlobals());

it("rejects desktop calls when the native bridge is absent or the request is cancelled", async () => {
  vi.stubGlobal("window", { frameElement: new EventTarget() });
  await expect(invokeIde("root", { type: "read", path: "a" })).rejects.toThrow();
  window.frameElement!.addEventListener("workspace-tool", (e) => e.preventDefault());
  const abort = new AbortController();
  const pending = invokeIde("root", { type: "search", query: {} }, abort.signal);
  abort.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
});

it("waits for startup before sending ordered protocol frames and stops the same process", async () => {
  const host = new EventTarget();
  vi.stubGlobal("window", { frameElement: host });
  const events: string[] = [];
  const ids = new Set();
  let ready!: () => void;
  host.addEventListener("workspace-tool", (e) => {
    e.preventDefault();
    const { id, value } = (e as CustomEvent).detail;
    events.push(value.request.data || value.request.type);
    ids.add(id);
    if (value.request.type === "service") ready = value.resolve;
    else value.resolve();
  });
  const service = launch("root", { type: "service", tool: "rust" }, () => {});
  const a = service.write("one"),
    b = service.write("two");
  await Promise.resolve();
  expect(events).toEqual(["service"]);
  ready();
  await Promise.all([a, b]);
  await service.stop();
  expect(events).toEqual(["service", "one", "two", "stop"]);
  expect(ids.size).toBe(1);
});
