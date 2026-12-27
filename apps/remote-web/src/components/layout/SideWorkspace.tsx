//! A second conversation owns its socket, drafts and cache within the current document.
import { useEffect, useState } from "react";
import { ChatView } from "~/components/chat/ChatView";
import { AddProjectDialog, HandoffDialog, CheckpointDialogs, FilePreviewDialog, SettingsDialog } from "~/components/overlays/Dialogs";
import { GateScreen, ToastHost } from "~/components/overlays/GateAndToasts";
import { createWorkspaceStore, WorkspaceContext } from "~/transport/store";

export function SideWorkspace({ project, visible }: { project: string; visible: boolean }) {
  const [workspace] = useState(() => createWorkspaceStore(project));
  const ready = workspace.store(s => s.gate === "ready" && !!s.place);
  useEffect(() => {
    const state = workspace.store.getState();
    void state.boot();
    return () => state.disconnect();
  }, [workspace]);
  return <WorkspaceContext.Provider value={workspace.store}>
    <div data-side-workspace={project} className={visible ? "relative flex min-h-0 min-w-0 flex-1 flex-col" : "hidden"}>
      {ready ? <ChatView /> : <GateScreen />}
      <AddProjectDialog />
      <HandoffDialog />
      <CheckpointDialogs />
      <FilePreviewDialog />
      <SettingsDialog />
      <ToastHost />
    </div>
  </WorkspaceContext.Provider>;
}
