//! T3 Code NoProjectsHero and DraftHeroHeadline views styled with QueryOne typography and a segmented agent picker.
import { FolderIcon, MessageSquareDashedIcon, PlusIcon, SearchIcon } from "lucide-react";

import { AgentIcon } from "~/components/brand/AgentIcon";
import { Button } from "~/components/ui/button";
import { Empty, EmptyDescription, EmptyTitle } from "~/components/ui/primitives";
import { getCopy } from "~/lib/i18n";
import { projectAgents } from "~/lib/protocol";
import { cn, workspaceTitle } from "~/lib/utils";
import { isMobileApp } from "~/transport/runtime";
import { pickDesktopProjectFolder } from "~/transport/link";
import { useRemoteStore } from "~/transport/store";

export function NoProjectsHero() {
  const overview = useRemoteStore((s) => s.overview);
  const locale = useRemoteStore((s) => s.locale);
  const setAddProjectOpen = useRemoteStore((s) => s.setAddProjectOpen);
  const addProject = useRemoteStore((s) => s.addProject);
  const startScratch = useRemoteStore((s) => s.startScratch);
  const setCommandPaletteOpen = useRemoteStore((s) => s.setCommandPaletteOpen);

  const copy = getCopy(locale);
  const mobile = isMobileApp();
  const actionSize = mobile ? "min-h-11" : undefined;
  const hasProjects = (overview?.workspaces.length ?? 0) > 0;

  return (
    <Empty size="hero" className="@container q-fade-up flex-1">
      <div className="w-full max-w-lg px-4 py-10">
        <EmptyTitle>{hasProjects ? copy.selectThreadTitle : copy.heroTitle}</EmptyTitle>
        <EmptyDescription>
          {!hasProjects ? copy.heroDesc : mobile ? copy.selectThreadTouch : copy.selectThreadDesc}
        </EmptyDescription>

        <div className="mt-6 inline-flex max-w-full flex-wrap items-center justify-center gap-1 rounded-xl border border-border/70 bg-secondary/75 p-1.5">
          {hasProjects ? (
            <Button className={actionSize} size="pill" onClick={() => setCommandPaletteOpen(true)}>
              <SearchIcon className="size-3.5" />
              <span>{copy.searchShort}</span>
            </Button>
          ) : (
            <Button
              className={actionSize}
              size="pill"
              onClick={() => {
                if (!pickDesktopProjectFolder((path) => void addProject(path))) {
                  setAddProjectOpen(true);
                }
              }}
            >
              <PlusIcon className="size-3.5" />
              <span>{copy.addProject}</span>
            </Button>
          )}
          <Button className={actionSize} size="pill" variant="outline" onClick={() => void startScratch()}>
            <MessageSquareDashedIcon className="size-3.5" />
            <span>{copy.startWithoutProject}</span>
          </Button>
        </div>
      </div>
    </Empty>
  );
}

export function DraftHero() {
  const overview = useRemoteStore((s) => s.overview);
  const place = useRemoteStore((s) => s.place);
  const locale = useRemoteStore((s) => s.locale);
  const updateDraftOptions = useRemoteStore((s) => s.updateDraftOptions);

  const copy = getCopy(locale);
  if (!place || place.kind !== "draft") return null;

  const workspace = overview?.workspaces.find((w) => w.id === place.workspace) ?? null;
  const agents = projectAgents(overview, place.workspace);
  const selected = agents.indexOf(place.agent);
  const compact = agents.length > 4;

  return (
    <div className="@container q-fade-up flex flex-1 flex-col items-center justify-center px-6 text-center">
      <div className="mb-3 inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <FolderIcon className="size-3.5" />
        <span>{workspace ? workspaceTitle(workspace) : place.workspace}</span>
      </div>

      <h1 className="text-2xl font-semibold tracking-[-0.03em] text-foreground sm:text-3xl">
        {copy.heroTitle}
      </h1>
      <p className="mt-2 text-sm text-muted-foreground">{copy.draftSubtitle}</p>

      {agents.length > 0 ? (
        <div className="mt-6 max-w-full">
          <div className="relative isolate grid max-w-full grid-flow-col auto-cols-fr rounded-full border border-border/60 bg-secondary/80 p-1"
            style={{ width: `calc(${agents.length * 7.5}rem + 10px)` }}>
            {selected >= 0 && (
              <span
                aria-hidden="true"
                className="group-indicator pointer-events-none absolute inset-y-1 left-1 -z-10"
                style={{ width: `calc((100% - 0.5rem) / ${agents.length})`, translate: `${selected * 100}%` }}
              >
                <span key={place.agent} className="agent-pill block size-full rounded-full bg-card shadow-xs ring-1 ring-black/6 dark:bg-white/14 dark:ring-white/12" />
              </span>
            )}
            {agents.map((agentId) => {
              const active = place.agent === agentId;
              return (
                <button
                  key={agentId}
                  type="button"
                  aria-label={copy.agents[agentId] ?? agentId}
                  aria-pressed={active}
                  onClick={() => updateDraftOptions({ agent: agentId })}
                  className={cn(
                    "inline-flex h-11 min-w-0 cursor-pointer items-center justify-center gap-1.5 rounded-full text-[13px] font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-ring",
                    compact ? "@min-[37rem]:h-9" : "@min-[30rem]:h-9",
                    active
                      ? "text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <AgentIcon agent={agentId} className="size-4 shrink-0" />
                  <span className={compact ? "hidden @min-[37rem]:inline" : "hidden @min-[30rem]:inline"}>{copy.agents[agentId] ?? agentId}</span>
                </button>
              );
            })}
          </div>
          <output className={cn("mt-2 block text-xs font-medium text-muted-foreground", compact ? "@min-[37rem]:hidden" : "@min-[30rem]:hidden")}>
            {copy.agents[place.agent] ?? place.agent}
          </output>
        </div>
      ) : null}
    </div>
  );
}
