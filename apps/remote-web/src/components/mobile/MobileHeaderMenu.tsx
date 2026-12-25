//! Narrow-screen workspace overflow menu exposing Checkpoints, Handoff, Find, and Switch Computer.
import {
  ArrowRightLeftIcon,
  GitForkIcon,
  HistoryIcon,
  GitCompareArrowsIcon,
  FolderOpenIcon,
  LayoutTemplateIcon,
  MessageSquareQuoteIcon,
  MonitorIcon,
  MoreHorizontalIcon,
  SearchIcon,
} from "lucide-react";
import { useState } from "react";

import { useWebTools } from "../layout/WebTools";
import { Button } from "~/components/ui/button";
import { Popover, PopoverOption, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { getCopy } from "~/lib/i18n";
import { useMobileStore } from "~/transport/mobileStore";
import { useRemoteStore } from "~/transport/store";

export function MobileHeaderMenu({ canHandoff }: { canHandoff: boolean }) {
  const locale = useRemoteStore((s) => s.locale);
  const place = useRemoteStore((s) => s.place);
  const checkpoints = useRemoteStore((s) => s.checkpoints);
  const disconnect = useRemoteStore((s) => s.disconnect);
  const setDiffTab = useRemoteStore((s) => s.setDiffTab);
  const setDiffPanelOpen = useRemoteStore((s) => s.setDiffPanelOpen);
  const setHandoffOpen = useRemoteStore((s) => s.setHandoffOpen);
  const setSideChatOpen = useRemoteStore((s) => s.setSideChatOpen);
  const forkSession = useRemoteStore((s) => s.forkSession);
  const setThreadFindOpen = useRemoteStore((s) => s.setThreadFindOpen);

  const mobileMode = useMobileStore((s) => s.mobileMode);
  const leaveWorkspace = useMobileStore((s) => s.leaveWorkspace);

  const copy = getCopy(locale);
  const [open, setOpen] = useState(false);

  const web = useWebTools(copy.zh);
  const local = place?.workspace && !place.workspace.startsWith("ssh://");
  if (!place && !mobileMode) return null;

  return (
    <>
    {web.dialog}
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm-pill"
            aria-label={copy.mobile.moreActions}
            className="q-capsule size-9 md:hidden"
          />
        }
      >
        <MoreHorizontalIcon className="size-4" />
      </PopoverTrigger>
      <PopoverPopup side="bottom" align="end" className="max-h-[75dvh] w-52 overflow-y-auto">
        {place ? (
          <PopoverOption
            icon={<SearchIcon className="size-3.5" />}
            label={copy.find.open}
            onClick={() => {
              setOpen(false);
              setThreadFindOpen(true);
            }}
          />
        ) : null}
        {local && (
          <PopoverOption
            icon={<FolderOpenIcon className="size-3.5" />}
            label={copy.zh ? "项目文件" : "Project files"}
            onClick={() => {
              setOpen(false);
              window.dispatchEvent(new CustomEvent("workspace-link", { detail: { file: "" } }));
            }}
          />
        )}
        {local && (
          <PopoverOption icon={<GitCompareArrowsIcon className="size-3.5" />} label={copy.zh ? "更改" : "Changes"}
            onClick={() => { setOpen(false); setDiffTab("changes"); setDiffPanelOpen(true); }} />
        )}
        {place && web.actions.map(({ icon: Icon, label, run }) => (
          <PopoverOption key={label} icon={<Icon className="size-3.5" />} label={label}
            onClick={() => { setOpen(false); run(); }} />
        ))}
        {place ? (
          <PopoverOption
            icon={<LayoutTemplateIcon className="size-3.5" />}
            label={copy.artifacts.title}
            onClick={() => {
              setOpen(false);
              window.dispatchEvent(new CustomEvent("workspace-open-artifacts"));
            }}
          />
        ) : null}
        {place?.kind === "session" ? (
          <PopoverOption
            icon={<MessageSquareQuoteIcon className="size-3.5" />}
            label={copy.sideChat.title}
            onClick={() => {
              setOpen(false);
              setSideChatOpen(true);
            }}
          />
        ) : null}
        {place?.kind === "session" ? (
          <PopoverOption
            icon={<GitForkIcon className="size-3.5" />}
            label={copy.workbench.forkTitle}
            onClick={() => {
              setOpen(false);
              void forkSession();
            }}
          />
        ) : null}
        {local && place?.kind === "session" ? (
          <PopoverOption
            icon={<HistoryIcon className="size-3.5" />}
            label={`${copy.diff.checkpointsTab}${checkpoints.length ? ` (${checkpoints.length})` : ""}`}
            onClick={() => {
              setOpen(false);
              setDiffTab("checkpoints");
              setDiffPanelOpen(true);
            }}
          />
        ) : null}
        {canHandoff ? (
          <PopoverOption
            icon={<ArrowRightLeftIcon className="size-3.5" />}
            label={copy.handoff.title}
            onClick={() => {
              setOpen(false);
              setHandoffOpen(true);
            }}
          />
        ) : null}
        {mobileMode ? (
          <PopoverOption
            icon={<MonitorIcon className="size-3.5" />}
            label={copy.mobile.switchComputer}
            onClick={() => {
              setOpen(false);
              leaveWorkspace(disconnect);
            }}
          />
        ) : null}
      </PopoverPopup>
    </Popover>
    </>
  );
}
