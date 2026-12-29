//! Keeps one PTY and its scrollback alive until the corresponding terminal tab closes.
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { sendTerminal, type Profile } from "./profiles";

export type SessionActions = { clear: () => void; focus: () => void };

export function Session({
  workspace,
  profile,
  active,
  size,
  zh,
  ref,
}: {
  workspace: string;
  profile: Profile;
  active: boolean;
  size: number;
  zh: boolean;
  ref?: Ref<SessionActions>;
}) {
  const node = useRef<HTMLDivElement>(null);
  const instance = useRef<{ term: Terminal; fit: FitAddon } | null>(null);
  const [ended, setEnded] = useState(false);
  const [generation, restart] = useState(0);
  useImperativeHandle(
    ref,
    () => ({
      focus() {
        instance.current?.term.focus();
      },
      clear() {
        instance.current?.term.clear();
        instance.current?.term.focus();
      },
    }),
    [],
  );
  useEffect(() => {
    const host = node.current!;
    const frame = window.frameElement;
    if (!frame) return;
    const id = crypto.randomUUID();
    const term = new Terminal({
      fontFamily: '"JetBrains Mono", Consolas, Menlo, monospace',
      fontSize: size,
      cursorBlink: true,
      cursorStyle: "bar",
      scrollback: 5000,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    instance.current = { term, fit };
    let started = false;
    function receive(event: Event) {
      const data = (event as CustomEvent<ArrayBuffer>).detail;
      if (data.byteLength) term.write(new Uint8Array(data));
      else {
        term.options.disableStdin = true;
        setEnded(true);
      }
    }
    frame.addEventListener("workspace-terminal-" + id, receive);
    term.onData((data) => {
      if (started && !term.options.disableStdin) sendTerminal(id, { action: "input", data });
    });
    term.onResize(({ cols, rows }) => {
      if (started && !term.options.disableStdin) sendTerminal(id, { action: "resize", cols, rows });
    });
    term.attachCustomKeyEventHandler((event) => !(event.altKey && event.key === "F12"));
    function applyTheme() {
      const style = getComputedStyle(host);
      term.options.theme = {
        background: style.backgroundColor,
        foreground: style.color,
        cursor: style.color,
        selectionBackground: "#659cff66",
      };
    }
    const theme = new MutationObserver(applyTheme);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    applyTheme();
    const resize = new ResizeObserver(() => {
      if (!host.clientWidth || !host.clientHeight) return;
      fit.fit();
      if (!started) {
        started = true;
        sendTerminal(id, { action: "open", path: workspace, profile, cols: term.cols, rows: term.rows });
        term.focus();
      }
    });
    resize.observe(host);
    return () => {
      resize.disconnect();
      theme.disconnect();
      frame.removeEventListener("workspace-terminal-" + id, receive);
      if (started) sendTerminal(id, { action: "close" });
      term.dispose();
      instance.current = null;
    };
  }, [workspace, profile, generation]);
  useEffect(() => {
    const view = instance.current;
    if (!view || !active) return;
    if (view.term.options.fontSize !== size) view.term.options.fontSize = size;
    if (node.current?.clientWidth) view.fit.fit();
    view.term.focus();
  }, [active, size]);
  return (
    <div className="terminal-session" hidden={!active}>
      <div ref={node} className="terminal-screen" />
      {ended && (
        <div className="terminal-ended">
          {zh ? "终端已退出" : "Terminal exited"}
          <button
            onClick={() => {
              setEnded(false);
              restart((n) => n + 1);
            }}
          >
            {zh ? "重新打开" : "Reopen"}
          </button>
        </div>
      )}
    </div>
  );
}
