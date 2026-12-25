//! Exercises background suspension, live socket reuse and recovery without command replay.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RemoteLink } from "./link";

const sockets: Socket[] = [];
class Socket {
  static CONNECTING = 0;
  static OPEN = 1;
  readyState = 0;
  onopen!: () => void;
  onclose!: (event: { code: number }) => void;
  onmessage!: (event: { data: string }) => void;
  send = vi.fn();
  close = vi.fn(() => { this.readyState = 3; });
  constructor() { sockets.push(this); }
  open() { this.readyState = 1; this.onopen(); }
  drop() { this.readyState = 3; this.onclose({ code: 1006 }); }
}
const cb = { onOpen: vi.fn(), onMessage: vi.fn(), onClose: vi.fn(), onSlow: vi.fn(), onUnpaired: vi.fn() };
let link: RemoteLink;
function hide(hidden: boolean) {
  Object.assign(document, { hidden });
  document.dispatchEvent(new Event("visibilitychange"));
}
function wake() {
  hide(false);
  for (const event of ["focus", "online", "pageshow"]) window.dispatchEvent(new Event(event));
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", Object.assign(new EventTarget(), {
    location: { href: "https://remote.example/m/host/", pathname: "/m/host/" }, setTimeout, clearTimeout,
  }));
  vi.stubGlobal("document", Object.assign(new EventTarget(), { hidden: false }));
  vi.stubGlobal("WebSocket", Socket);
  link = new RemoteLink("host", "test-token", cb);
  link.connect();
});
afterEach(() => {
  link.destroy();
  sockets.length = 0;
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("keeps a live socket and pending command across a suspended heartbeat", async () => {
  const ws = sockets[0];
  ws.open();
  const result = link.command({ type: "add_project" });
  vi.advanceTimersByTime(10000);
  hide(true);
  vi.advanceTimersByTime(60000);
  expect(ws.close).not.toHaveBeenCalled();
  expect(cb.onSlow).not.toHaveBeenCalled();
  ws.send.mockClear();
  wake();
  expect(ws.send).toHaveBeenCalledTimes(1);
  ws.onmessage({ data: '{"type":"done"}' });
  expect(await result).toEqual({ type: "done" });
  expect(cb.onClose).not.toHaveBeenCalled();
});

it("waits for foreground after a real drop and starts just one replacement without replay", async () => {
  sockets[0].open();
  const result = link.command({ type: "add_project" });
  hide(true);
  sockets[0].drop();
  vi.advanceTimersByTime(60000);
  expect(sockets).toHaveLength(1);
  expect(await result).toEqual({ type: "refused", code: "offline" });
  wake();
  expect(sockets).toHaveLength(2);
  sockets[1].open();
  sockets[0].onclose({ code: 4403 });
  expect(cb.onUnpaired).not.toHaveBeenCalled();
  expect(sockets[1].send).toHaveBeenCalledTimes(1);
  expect(cb.onOpen).toHaveBeenCalledTimes(2);
});

it("gives a stalled handshake a fresh deadline on resume and recovers once", () => {
  hide(true);
  vi.advanceTimersByTime(60000);
  wake();
  expect(sockets).toHaveLength(1);
  vi.advanceTimersByTime(14000);
  expect(sockets).toHaveLength(2);
  link.destroy();
  wake();
  vi.advanceTimersByTime(60000);
  expect(sockets).toHaveLength(2);
});

it("resumes an initially hidden page without opening a background connection", () => {
  link.destroy();
  hide(true);
  link = new RemoteLink("host", "test-token", cb);
  link.connect();
  expect(sockets).toHaveLength(1);
  wake();
  expect(sockets).toHaveLength(2);
});

it("does not let repeated focus signals extend a dead connection forever", () => {
  sockets[0].open();
  wake();
  for (let i = 0; i < 3; i++) {
    vi.advanceTimersByTime(4000);
    window.dispatchEvent(new Event("focus"));
  }
  expect(sockets[0].close).toHaveBeenCalledOnce();
  expect(sockets).toHaveLength(2);
});

it("only replaces an unresponsive open socket after a fresh foreground probe", () => {
  sockets[0].open();
  window.dispatchEvent(new Event("pagehide"));
  vi.advanceTimersByTime(30000);
  expect(sockets).toHaveLength(1);
  window.dispatchEvent(new Event("pageshow"));
  vi.advanceTimersByTime(14000);
  expect(sockets).toHaveLength(2);
  expect(cb.onUnpaired).not.toHaveBeenCalled();
});
