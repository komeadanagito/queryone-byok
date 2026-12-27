//! Regression tests for relay-safe URL resolution, mobile target routing, QR parsing, and deep links.
import { describe, expect, it, vi } from "vitest";

import { normalizeRelayUrl, parsePairingQrLink } from "./cloud";
import {
  baseHref,
  browserId,
  isRelayMount,
  keepalivePing,
  QUIET_MS,
  RemoteLink,
  REPLY_MS,
  resolveUrl,
  SLOW_MS,
  WS_CLOSE_UNLINKED,
  type ConnectionTarget,
} from "./link";
import { parseDeepLink } from "./runtime";

it("delivers a folder page before the next add-project reply on the same connection", async () => {
  let receive: (ev: { data: string }) => void;
  class Socket {
    static OPEN = 1;
    readyState = 1;
    set onmessage(value: typeof receive) { receive = value; }
    send() {}
    close() {}
  }
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal("window", Object.assign(new EventTarget(), {
    location: { href: "https://remote.example/" }, setTimeout: vi.fn(), clearTimeout: vi.fn(),
  }));
  vi.stubGlobal("document", new EventTarget());
  const link = new RemoteLink("host", "token", {
    onOpen: vi.fn(), onClose: vi.fn(), onSlow: vi.fn(), onUnpaired: vi.fn(), onMessage: vi.fn(),
  });
  try {
    link.connect();
    const folders = link.command({ type: "list_directories" });
    const add = link.command({ type: "add_project", path: "/workspace" });
    const page = { type: "directories", path: "/", separator: "/", names: ["workspace"], roots: ["/"], next: null };
    receive!({ data: JSON.stringify(page) });
    receive!({ data: JSON.stringify({ type: "done" }) });
    expect(await folders).toEqual(page);
    expect(await add).toEqual({ type: "done" });
  } finally {
    link.destroy();
    vi.unstubAllGlobals();
  }
});

it("resolves side_chat_reply, forked, worktree_list, and worktree_created replies in FIFO order", async () => {
  let receive: (ev: { data: string }) => void;
  const sent: string[] = [];
  class Socket {
    static OPEN = 1;
    readyState = 1;
    set onmessage(value: typeof receive) { receive = value; }
    send(payload: string) { sent.push(payload); }
    close() {}
  }
  const onMessage = vi.fn();
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal("window", Object.assign(new EventTarget(), {
    location: { href: "https://remote.example/" }, setTimeout: vi.fn(), clearTimeout: vi.fn(),
  }));
  vi.stubGlobal("document", new EventTarget());
  const link = new RemoteLink("host", "token", {
    onOpen: vi.fn(), onClose: vi.fn(), onSlow: vi.fn(), onUnpaired: vi.fn(), onMessage,
  });
  try {
    link.connect();
    const sideChat = link.command({ type: "side_chat", session: "s1", question: "why?" });
    const fork = link.command({ type: "fork", session: "s1", turn: 2 });
    const wtList = link.command({ type: "worktree_list" });
    const wtCreate = link.command({ type: "worktree_create", branch: "feat/wt" });

    const sideReply = {
      type: "side_chat_reply",
      session: "s1",
      id: "sc-1",
      question: "why?",
      selection: null,
      answer: "Because.",
      model: "claude-sonnet",
      createdAtMs: 1000,
    };
    const forkReply = {
      type: "forked",
      sourceSession: "s1",
      session: "s2",
      draft: null,
      workspace: "/repo",
      agent: "codex",
      turn: 2,
      totalTurns: 4,
      prompt: null,
      native: true,
    };
    const listReply = {
      type: "worktree_list",
      repoRoot: "/repo",
      worktrees: [{ path: "/repo", head: "abc", branch: "main", main: true, bare: false, detached: false, prunable: false }],
      session: "s1",
    };
    const createReply = {
      type: "worktree_created",
      path: "/repo/.wt/feat-wt",
      branch: "feat/wt",
      repoRoot: "/repo",
      session: "s1",
    };

    receive!({ data: JSON.stringify(sideReply) });
    receive!({ data: JSON.stringify(forkReply) });
    receive!({ data: JSON.stringify(listReply) });
    receive!({ data: JSON.stringify(createReply) });

    expect(await sideChat).toEqual(sideReply);
    expect(await fork).toEqual(forkReply);
    expect(await wtList).toEqual(listReply);
    expect(await wtCreate).toEqual(createReply);
    expect(onMessage).not.toHaveBeenCalled();
    expect(sent.map((raw) => JSON.parse(raw))).toEqual([
      { command: { type: "side_chat", session: "s1", question: "why?" } },
      { command: { type: "fork", session: "s1", turn: 2 } },
      { command: { type: "worktree_list" } },
      { command: { type: "worktree_create", branch: "feat/wt" } },
    ]);
  } finally {
    link.destroy();
    vi.unstubAllGlobals();
  }
});

describe("relay URL resolution", () => {
  it("resolves API and WS paths beneath machine and preview mounts even without a trailing slash", () => {
    expect(baseHref({ href: "https://remote.queryone.casa/m/abc123?foo=1#code" })).toBe(
      "https://remote.queryone.casa/m/abc123/",
    );
    expect(resolveUrl("api/pair", { href: "https://remote.queryone.casa/m/abc123" })).toBe(
      "https://remote.queryone.casa/m/abc123/api/pair",
    );
    expect(resolveUrl("ws", { href: "https://remote.queryone.casa/preview" })).toBe(
      "https://remote.queryone.casa/preview/ws",
    );
  });

  it("resolves mobile app target paths under /mobile/m/<id>/ independent of window.location", () => {
    const target: ConnectionTarget = {
      mode: "mobile",
      relayUrl: "https://relay.example.com/",
      machineId: "0123456789abcdef0123456789abcdef",
    };
    const fakeLoc = { href: "https://app.queryone.local/", host: "app.queryone.local", pathname: "/" };
    expect(resolveUrl("api/pair", fakeLoc, target)).toBe(
      "https://relay.example.com/mobile/m/0123456789abcdef0123456789abcdef/api/pair",
    );
    expect(resolveUrl("ws", fakeLoc, target)).toBe(
      "https://relay.example.com/mobile/m/0123456789abcdef0123456789abcdef/ws",
    );
    expect(browserId(fakeLoc, target)).toBe(
      "https://relay.example.com/m/0123456789abcdef0123456789abcdef",
    );
  });

  it("normalizes browserId with or without trailing slash", () => {
    expect(browserId({ host: "remote.queryone.casa", pathname: "/m/box1/" })).toBe(
      "remote.queryone.casa/m/box1",
    );
    expect(browserId({ host: "remote.queryone.casa", pathname: "/m/box1" })).toBe(
      "remote.queryone.casa/m/box1",
    );
    expect(browserId({ host: "127.0.0.1:3001", pathname: "/" })).toBe("127.0.0.1:3001");
  });

  it("identifies relay mounts accurately", () => {
    expect(isRelayMount({ pathname: "/m/box1/" })).toBe(true);
    expect(isRelayMount({ pathname: "/preview/" })).toBe(true);
    expect(isRelayMount({ pathname: "/" })).toBe(false);
  });

  it("uses lightweight ping probes, relaxed thresholds, and 4403 unlink close code", () => {
    expect(keepalivePing(1_700_000_000_000)).toEqual({ type: "ping", ts: 1_700_000_000_000 });
    expect(QUIET_MS).toBe(20_000);
    expect(SLOW_MS).toBe(5_000);
    expect(REPLY_MS).toBe(25_000);
    expect(WS_CLOSE_UNLINKED).toBe(4403);
  });
});

describe("mobile relay URL, QR link, and deep link parsing", () => {
  it("accepts HTTPS origins plus loopback or private LAN HTTP origins for relayUrl", () => {
    expect(normalizeRelayUrl("https://Remote.QueryOne.Casa/")).toBe("https://remote.queryone.casa");
    expect(normalizeRelayUrl("http://127.0.0.1:8090")).toBe("http://127.0.0.1:8090");
    expect(normalizeRelayUrl("http://192.168.1.50:8787/")).toBe("http://192.168.1.50:8787");
    expect(normalizeRelayUrl("http://10.0.0.8:8787")).toBe("http://10.0.0.8:8787");
    expect(normalizeRelayUrl("http://evil.example")).toBeNull();
    expect(normalizeRelayUrl("https://relay.example/subpath")).toBeNull();
  });

  it("extracts relay origin, machineId (m-prefixed or 32-hex), and optional code from QR links", () => {
    const id = "abcdef0123456789abcdef0123456789";
    expect(parsePairingQrLink("https://remote.queryone.casa/m/me0427d3482414ab1/#secret123")).toEqual({
      relayUrl: "https://remote.queryone.casa",
      machineId: "me0427d3482414ab1",
      code: "secret123",
    });
    expect(parsePairingQrLink(`https://remote.queryone.casa/m/${id}/#secret123`)).toEqual({
      relayUrl: "https://remote.queryone.casa",
      machineId: id,
      code: "secret123",
    });
    expect(parsePairingQrLink(`https://remote.queryone.casa/m/${id}#pair=abc999`)).toEqual({
      relayUrl: "https://remote.queryone.casa",
      machineId: id,
      code: "abc999",
    });
    expect(parsePairingQrLink(`http://192.168.1.50:8787/m/${id}/?code=lan456`)).toEqual({
      relayUrl: "http://192.168.1.50:8787",
      machineId: id,
      code: "lan456",
    });
    expect(parsePairingQrLink(`https://remote.queryone.casa/m/${id}`)).toEqual({
      relayUrl: "https://remote.queryone.casa",
      machineId: id,
      code: undefined,
    });
    expect(parsePairingQrLink("https://remote.queryone.casa/m/bad/path/#abc")).toBeNull();
  });

  it("parses queryone:// notification deep links to machine and session", () => {
    const id = "me0427d3482414ab1";
    expect(parseDeepLink(`queryone://m/${id}/s/thread%2042`)).toEqual({
      machineId: id,
      sessionId: "thread 42",
    });
    expect(parseDeepLink(`/m/${id}`)).toEqual({
      machineId: id,
      sessionId: undefined,
    });
    expect(parseDeepLink("https://other.example/")).toBeNull();
  });
});

it("keeps local HTTP pairing credentials separate from HTTPS for the same machine", () => {
  const loc = { host: "app.queryone.local", pathname: "/" };
  const target = { mode: "mobile" as const, machineId: "one", relayUrl: "https://127.0.0.1" };
  expect(browserId(loc, target)).not.toBe(browserId(loc, {...target, relayUrl: "http://127.0.0.1"}));
});

it("uses the desktop LAN listener directly for pairing, files and chat", () => {
  for (const host of ["192.168.1.5", "100.64.0.1", "100.127.255.254"]) {
    const base = `http://${host}:51000`;
    const parsed = parsePairingQrLink(base + "/#ABC123DEF456");
    expect(parsed?.code).toBe("ABC123DEF456");
    const target = { mode: "mobile", ...parsed! } as const;
    for (const path of ["api/pair", "api/file", "ws"]) {
      expect(resolveUrl(path, { href: "capacitor://localhost/" }, target)).toBe(base + "/" + path);
    }
  }
  for (const url of ["http://192.168.1.2:5000/", "https://example.org/#ABC123DEF456",
    "http://100.128.0.1:5000/#ABC123DEF456", "http://user@192.168.1.2:5000/#ABC123DEF456",
    "http://192.168.1.2:5000/#%ZZ"]) expect(parsePairingQrLink(url)).toBeNull();
});
