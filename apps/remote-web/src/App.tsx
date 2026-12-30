//! Main workspace shell combining mobile directory/auth navigation and T3 Code workspace views.
import { lazy, Suspense, useEffect, useState } from "react";

import { ChatView } from "~/components/chat/ChatView";
import { DiffPanel } from "~/components/diff/DiffPanel";
import { AppSidebar } from "~/components/layout/AppSidebar";
import { WorkspaceTools } from "~/components/layout/WorkspaceTools";
import { WorkspaceHeader } from "~/components/layout/WorkspaceHeader";
import { MachineDirectory } from "~/components/mobile/MachineDirectory";
import { RelayConnectScreen } from "~/components/mobile/RelayConnectScreen";
import { CommandPalette } from "~/components/overlays/CommandPalette";
import {
  AddProjectDialog,
  CheckpointDialogs,
  FilePreviewDialog,
  HandoffDialog,
  SettingsDialog,
} from "~/components/overlays/Dialogs";
import { GateScreen, ToastHost } from "~/components/overlays/GateAndToasts";
import { Spinner } from "~/components/ui/primitives";
import { ideProject } from "~/lib/ideLaunch";
import { applyThemeToDom } from "~/lib/theme";
import { useMobileStore } from "~/transport/mobileStore";
import { isDesktopEmbed } from "~/transport/link";
import { useRemoteStore } from "~/transport/store";

const ProjectIde = lazy(() => import("~/components/layout/ProjectIde").then(m => ({ default: m.ProjectIde })));

export function App() {
  const root = useRemoteStore((s) => s.place?.workspace);
  const [pendingFile, setPendingFile] = useState<{root: string; file: string} | null>(null);
  const [ideOpen, setIdeOpen] = useState(false);
  const ide = ideOpen && !!root && !root.startsWith("ssh://");
  const gate = useRemoteStore((s) => s.gate);
  const theme = useRemoteStore((s) => s.theme);
  const locale = useRemoteStore((s) => s.locale);
  const overview = useRemoteStore((s) => s.overview);
  const boot = useRemoteStore((s) => s.boot);

  const mobileMode = useMobileStore((s) => s.mobileMode);
  const mobileView = useMobileStore((s) => s.view);
  const initMobile = useMobileStore((s) => s.initMobile);

  useEffect(() => {
    if (!overview || !isDesktopEmbed() || !window.frameElement) return;
    const host = window.parent;
    function followSidebar() {
      const [route, query] = host.location.hash.split("?");
      if (route !== "#/remote/agent") return;
      const params = new URLSearchParams(query);
      const store = useRemoteStore.getState();
      const target = ideProject(params, store.place?.workspace, store.overview?.workspaces.map(w => w.id) ?? []);
      if (target) {
        // Consume once before registration can publish another overview.
        host.history.replaceState(host.history.state, "", route);
        const { root, file } = target;
        setPendingFile(root && file ? { root, file } : null);
        store.setDiffPanelOpen(false);
        setIdeOpen(true);
        if (!root) {
          store.setAddProjectOpen(true);
        } else if (store.place?.workspace !== root) {
          const project = store.overview?.workspaces.find(w => w.id === root);
          if (!project) void store.addProject(root);
          else if (project.chats[0]) store.selectSession(project.chats[0].id);
          else store.startDraft(root);
        }
        return;
      }
      const id = params.get("session");
      if (!id || !overview?.workspaces.some(w => w.chats.some(c => c.id === id))) return;
      host.history.replaceState(host.history.state, "", route);
      if (store.place?.kind !== "session" || store.place.session !== id) store.selectSession(id);
      window.dispatchEvent(new Event("ide-reveal-chat"));
    }
    followSidebar();
    // Removing the iframe need not unmount React. Its listener must not consume the next session.
    const events = new AbortController();
    const stop = () => events.abort();
    host.addEventListener("hashchange", followSidebar, { signal: events.signal });
    window.addEventListener("pagehide", stop, { signal: events.signal });
    return stop;
  }, [overview]);

  // Update tab title with waiting-for-approval badge count
  useEffect(() => {
    const waiting =
      overview?.workspaces.reduce(
        (sum, ws) => sum + ws.chats.filter((c) => c.state === "waiting").length,
        0,
      ) ?? 0;
    document.title = waiting > 0 ? `(${waiting}) QueryOne Remote` : "QueryOne Remote";
  }, [overview]);

  // Boot either mobile directory flow or browser/desktop single-machine session on mount
  useEffect(() => {
    document.documentElement.lang = locale === "zh" ? "zh-CN" : "en";
    if (mobileMode) {
      void initMobile((target, sid) => void boot(target, sid));
    } else {
      void boot();
    }
  }, []);

  // Follow OS color-scheme changes while in "auto" mode
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const listener = () => {
      if (useRemoteStore.getState().theme === "auto") {
        const resolved = applyThemeToDom("auto");
        useRemoteStore.setState({ resolvedTheme: resolved });
      }
    };
    media.addEventListener("change", listener);
    return () => media.removeEventListener("change", listener);
  }, [theme]);

  // Global T3 Code keyboard shortcuts: ⌘K (Command Palette) & ⌘B (Toggle Sidebar)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || (ide && !(e.target instanceof Element && e.target.closest("main")))) return;
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const key = e.key.toLowerCase();
      if (key === "k") {
        e.preventDefault();
        const st = useRemoteStore.getState();
        st.setCommandPaletteOpen(!st.commandPaletteOpen);
      } else if (key === "f" && !e.shiftKey) {
        const st = useRemoteStore.getState();
        if (st.place) {
          e.preventDefault();
          st.setThreadFindOpen(true);
        }
      } else if (key === "b" && !e.shiftKey) {
        e.preventDefault();
        const st = useRemoteStore.getState();
        st.setSidebarOpen(!st.sidebarOpen);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [ide]);

  if (mobileMode && mobileView === "loading") {
    return (
      <div className="flex h-full w-full items-center justify-center bg-background text-foreground">
        <Spinner />
      </div>
    );
  }

  if (mobileMode && mobileView === "connect") {
    return (
      <>
        <RelayConnectScreen />
        <ToastHost />
      </>
    );
  }

  if (mobileMode && mobileView === "directory") {
    return (
      <>
        <MachineDirectory />
        <ToastHost />
      </>
    );
  }

  return (
    <div className="flex h-full w-full overflow-hidden bg-background text-foreground">
      {gate !== "ready" ? (
        <GateScreen />
      ) : (
        <>
          {!ide && <AppSidebar />}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {!ide && <WorkspaceHeader onOpenIde={() => { useRemoteStore.getState().setDiffPanelOpen(false); setIdeOpen(true); }} />}
            <div className={ide ? "ide-window relative flex min-h-0 min-w-0 flex-1 overflow-hidden" : "flex min-h-0 min-w-0 flex-1 overflow-hidden"}>
              {ide && root && <Suspense fallback={null}><ProjectIde root={root} pendingFile={pendingFile?.root === root ? pendingFile : null} onFileOpened={() => setPendingFile(null)} zh={locale === "zh"} exit={() => setIdeOpen(false)} /></Suspense>}
              <ChatView />
              {!ide && <DiffPanel />}
              {!ide && <WorkspaceTools />}
            </div>
          </div>

          <CommandPalette />
          <AddProjectDialog />
          <HandoffDialog />
          <CheckpointDialogs />
          <FilePreviewDialog />
          <SettingsDialog />
        </>
      )}
      <ToastHost />
    </div>
  );
}
