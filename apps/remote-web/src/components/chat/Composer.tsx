//! T3 Code floating Liquid Glass Composer with Model/Mode/Tuning pickers, @ file mentions, / commands, image attachments, and QueuedStrip.
import { ComposerPet } from "./ComposerPet";
import { useWorkspaceApi } from "~/transport/store";
import { codexDraft, draftThumbnail } from "./terminalDraft";
import { TerminalScreen } from "./TerminalScreen";
import { slashFilter } from "./slash";
import { modelGroups } from "./modelGroups";
import { ContextMeter } from "./ContextMeter";
import { elementPattern } from "./ElementTag";
import { InlineDraft } from "./InlineDraft";
import type { EditorView } from "@codemirror/view";
import {
  TerminalIcon,
  AlertTriangleIcon,
  ArrowUpIcon,
  AtSignIcon,
  CheckIcon,
  ChevronDownIcon,
  EyeIcon,
  FileCode2Icon,
  GaugeIcon,
  GitBranchIcon,
  MessageSquarePlusIcon,
  SplitIcon,
  ImagePlusIcon,
  PlusIcon,
  QuoteIcon,
  InfinityIcon,
  SendIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  SquareIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { ModelBrandIcon } from "~/components/brand/AgentIcon";
import { ApprovalBanner } from "~/components/chat/ApprovalBanner";
import { QueuedStrip } from "~/components/chat/QueuedStrip";
import { Button } from "~/components/ui/button";
import { Popover, PopoverOption, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { Input, Spinner } from "~/components/ui/primitives";
import { getCopy } from "~/lib/i18n";
import { projectAgents, normalizeTuningGroup, type MenuItemOption, type ProjectFileEntry } from "~/lib/protocol";
import { cn, workspaceTitle } from "~/lib/utils";
import { isDesktopEmbed } from "~/transport/link";
import { MAX_IMAGES } from "~/transport/images";
import { placeKey, useRemoteStore } from "~/transport/store";

interface AttachedPhoto {
  id: string;
  file: File;
  url: string;
}

function MenuPicker({
  kind,
  currentLabel,
  icon,
  searchable,
  disabled,
}: {
  kind: "mode" | "model";
  currentLabel: string;
  icon: React.ReactNode;
  searchable?: boolean;
  disabled?: boolean;
}) {
  const locale = useRemoteStore((s) => s.locale);
  const chat = useRemoteStore((s) => s.chat);
  const place = useRemoteStore((s) => s.place);
  const menuCache = useRemoteStore((s) => s.menuCache);
  const loadMenu = useRemoteStore((s) => s.loadMenu);
  const pickOption = useRemoteStore((s) => s.pickOption);
  const copy = getCopy(locale);

  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState("");

  const agent = chat?.agent ?? place?.agent ?? "cursor";
  const cacheKey = `${agent}:${kind}`;
  const items: MenuItemOption[] = menuCache[cacheKey] ?? [];

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (nextOpen) {
      setQuery("");
      setLoading(true);
      void loadMenu(kind).finally(() => setLoading(false));
    }
  };

  const filtered = useMemo(() => modelGroups(items, query), [items, query]);

  const currentVal = kind === "mode" ? chat?.mode : chat?.model;

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        disabled={disabled}
        render={
          <Button
            variant="ghost"
            size="sm-pill"
            className={cn(
              "q-capsule max-w-[44vw] gap-1.5 text-xs font-medium text-foreground/90 sm:max-w-[190px]",
              open && "border-input bg-card text-foreground",
            )}
          />
        }
      >
        {icon}
        <span className="truncate">{currentLabel}</span>
        <ChevronDownIcon className="size-3 opacity-65" />
      </PopoverTrigger>
      <PopoverPopup side="top" align="start" className="w-[min(16rem,calc(100vw-1.5rem))]">
        {searchable ? (
          <div className="relative mb-1.5 px-1 pt-0.5">
            <SearchIcon className="pointer-events-none absolute top-3 left-3.5 size-3.5 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={copy.composer.searchModels}
              className="h-8 rounded-[10px] pl-8 text-xs"
            />
          </div>
        ) : null}

        <div className="max-h-64 overflow-y-auto">
          {loading && filtered.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-5 text-xs text-muted-foreground">
              <Spinner />
              <span>{copy.composer.loadingMenu}</span>
            </div>
          ) : filtered.length === 0 ? (
            <div className="py-5 text-center text-xs text-muted-foreground">
              {copy.composer.noOptions}
            </div>
          ) : (
            filtered.map(([provider, options]) => (
            <div key={provider}>
              {provider && <div className="sticky top-0 z-10 flex justify-between bg-popover px-2.5 py-1.5 text-xs font-medium text-muted-foreground">
                {provider}<span>{options.length}</span>
              </div>}
              {options.map((item) => {
              const display =
                kind === "mode"
                  ? copy.modes[item.id] ?? item.label ?? item.id
                  : item.label ?? item.name ?? item.id;
              const isSelected = kind === "model" && chat?.modelId
                ? chat.modelId === item.id
                : currentVal === item.id || currentVal === display;
              return (
                <PopoverOption
                  key={item.id}
                  active={isSelected}
                  icon={
                    kind === "model" ? (
                      <ModelBrandIcon
                        names={[item.name, item.label, item.id, provider]}
                        fallbackAgent={agent}
                        className="size-3.5"
                      />
                    ) : undefined
                  }
                  label={display}
                  trailing={isSelected ? <CheckIcon className="size-3.5 text-foreground" /> : null}
                  onClick={() => {
                    setOpen(false);
                    void pickOption(kind, item.id, display, item.name);
                  }}
                />
              );
              })}
            </div>
          ))
          )}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function TuningPicker({
  kind,
  group,
}: {
  kind: "effort" | "context";
  group: { now: string; label: string; items: { id: string; label: string }[] };
}) {
  const locale = useRemoteStore((s) => s.locale);
  const pickOption = useRemoteStore((s) => s.pickOption);
  const copy = getCopy(locale);
  const [open, setOpen] = useState(false);

  const displayLabel =
    kind === "effort" ? copy.efforts[group.now] ?? group.label : group.label;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            size="sm-pill"
            className={cn(
              "q-capsule gap-1.5 text-xs font-medium text-foreground/90",
              open && "border-input bg-card text-foreground",
            )}
          />
        }
      >
        {kind === "effort" ? (
          <GaugeIcon className="size-3.5 opacity-75" />
        ) : (
          <SlidersHorizontalIcon className="size-3.5 opacity-75" />
        )}
        <span className="truncate">{displayLabel}</span>
      </PopoverTrigger>
      <PopoverPopup side="top" align="start" className="w-44">
        {group.items.map((item) => {
          const itemLabel =
            kind === "effort" ? copy.efforts[item.id] ?? item.label : item.label;
          const active = item.id === group.now;
          return (
            <PopoverOption
              key={item.id}
              active={active}
              label={itemLabel}
              trailing={active ? <CheckIcon className="size-3.5" /> : null}
              onClick={() => {
                setOpen(false);
                void pickOption(kind, item.id, itemLabel);
              }}
            />
          );
        })}
      </PopoverPopup>
    </Popover>
  );
}

function DraftImage({encoded, number}: {encoded?: string; number: string}) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const src = encoded ? draftThumbnail(encoded) : null;
    setUrl(src);
    return () => { if (src) URL.revokeObjectURL(src); };
  }, [encoded]);
  return url ? (
    <img className="size-14 rounded-xl border border-border object-cover" alt={`[Image #${number}]`}
      src={url} onError={() => setUrl(null)} />
  ) : (
    <span className="flex items-center gap-1 rounded-lg border border-border bg-muted px-2 py-1 text-xs">
      <ImagePlusIcon className="size-4" />#{number}
    </span>
  );
}

export function Composer() {
  const workspaceApi = useWorkspaceApi();
  const overview = useRemoteStore((s) => s.overview);
  const place = useRemoteStore((s) => s.place);
  const chat = useRemoteStore((s) => s.chat);
  const online = useRemoteStore((s) => s.online);
  const gitStatus = useRemoteStore((s) => s.gitStatus);
  const locale = useRemoteStore((s) => s.locale);
  const setDraftText = useRemoteStore((s) => s.setDraftText);
  const sendPrompt = useRemoteStore((s) => s.sendPrompt);
  const stopGeneration = useRemoteStore((s) => s.stopGeneration);
  const updateDraftOptions = useRemoteStore((s) => s.updateDraftOptions);
  const searchProjectFiles = useRemoteStore((s) => s.searchProjectFiles);
  const setPreviewFilePath = useRemoteStore((s) => s.setPreviewFilePath);
  const setDiffPanelOpen = useRemoteStore((s) => s.setDiffPanelOpen);
  const setDiffTab = useRemoteStore((s) => s.setDiffTab);
  const setHandoffOpen = useRemoteStore((s) => s.setHandoffOpen);
  const setThreadFindOpen = useRemoteStore((s) => s.setThreadFindOpen);
  const setSettingsOpen = useRemoteStore((s) => s.setSettingsOpen);
  const setAddProjectOpen = useRemoteStore((s) => s.setAddProjectOpen);

  const copy = getCopy(locale);
  const key = placeKey(place);

  const text = useRemoteStore((s) => s.draftTextByKey[key] ?? "");
  const quotes = useRemoteStore(s => s.quotesByKey[key]) ?? [];
  const [sending, setSending] = useState(false);
  const canBranch = useRemoteStore((s) => s.rows.some((r) => r.kind === "human" || r.kind === "assistant"));
  const [branchName,setBranchName]=useState<string|null>(null);
  const [creating,setCreating]=useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [forkOpen,setForkOpen]=useState(false);
  const [wtOpen, setWtOpen] = useState(false);
  const [branchInput, setBranchInput] = useState("");
  const [photos, setPhotos] = useState<AttachedPhoto[]>([]);
  const [dragActive, setDragActive] = useState(false);

  // @ file mention & / slash command autocomplete state
  const [fileResults, setFileResults] = useState<ProjectFileEntry[]>([]);
  const [fileLoading, setFileLoading] = useState(false);
  const [triggerIdx, setTriggerIdx] = useState(0);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const running = Boolean(chat?.running);
  const readOnly = Boolean(chat?.readOnly);
  const historyOnly = readOnly && chat?.canSendText === false;
  const editor = useRef<EditorView | null>(null);
  const caret = useRef<number | null>(null);
  const inline = text.search(elementPattern) >= 0;
  useEffect(() => {
    if (readOnly) return;
    const insert = (event: Event) => {
      const path = (event as CustomEvent<string>).detail;
      const token = "⟦DOM Path: " + path.replaceAll("⟧", "\\27e7 ") + "⟧";
      const view = editor.current;
      if (view) {
        view.dispatch(view.state.replaceSelection(token));
        view.focus();
      } else if (textareaRef.current) {
        const { selectionStart, selectionEnd } = textareaRef.current;
        caret.current = selectionStart + token.length;
        setDraftText(key, text.slice(0, selectionStart) + token + text.slice(selectionEnd));
      }
    };
    window.addEventListener("workspace-element", insert);
    return () => window.removeEventListener("workspace-element", insert);
  }, [key, text, readOnly, setDraftText]);
  const asked = chat?.asked ?? [];
  const queued = chat?.queued ?? [];
  const effort = normalizeTuningGroup(chat?.tuning?.effort);
  const context = normalizeTuningGroup(chat?.tuning?.context);
  const activeAgent = chat?.agent ?? place?.agent ?? "cursor";

  const workspace =
    place?.kind === "draft"
      ? overview?.workspaces.find((w) => w.id === place.workspace) ?? null
      : place?.kind === "session"
        ? overview?.workspaces.find(
            (w) => w.id === place.workspace || w.chats.some((c) => c.id === place.session),
          ) ?? null
        : null;

  // Detect active `@query` mention at end of text or `/command` at start of text
  const mentionMatch = useMemo(() => {
    if (readOnly) return null;
    const m = /(?:^|\s)@([^\s@]*)$/.exec(text);
    return m ? { query: m[1], start: m.index + (m[0].startsWith("@") ? 0 : 1) } : null;
  }, [text, readOnly]);

  const slashQuery = useMemo(() => {
    if (readOnly || mentionMatch) return null;
    return slashFilter(text);
  }, [text, mentionMatch, readOnly]);

  const [native, setNative] = useState<string[]>([]);
  const terminalSession = online && !readOnly && place?.kind === "session" && activeAgent !== "cursor" && typeof window !== "undefined" && isDesktopEmbed() ? place.session : null;
  const slashOpen = slashQuery !== null && Boolean(terminalSession);
  const terminalView = useRemoteStore(s => s.terminalView);
  const [mirror,setMirror] = useState<{session:string;value:string;images:string[]}|null>(null);
  const adopted = useRemoteStore(s => s.terminalDrafts[key]);

  const watch = activeAgent === "codex" && (!text || text === adopted) && !quotes.length && !photos.length && !sending && !terminalView ? terminalSession : null;
  const mirrored = !text && watch && mirror?.session === watch ? mirror.value : "";
  useEffect(() => {
    if (!watch) return;
    setMirror(null);
    let cancelled=false;
    let timer:number;
    async function sync() {
      if (cancelled || !watch) return;
      let wait=1800;
      if (!document.hidden) {
        const reply=await workspaceApi.getState().sendCommand({type:"terminal_screen",session:watch});
        if (cancelled) return;
        const value=reply.type==="done" && reply.screen ? codexDraft(reply.screen) : null;
        if (reply.type!=="done" || !reply.screen) wait=12000;
        if (reply.type==="done" && reply.screen) {
          const images = reply.draftImages ?? [];
          workspaceApi.getState().syncTerminalDraft(key,value ?? "");
          setMirror(value ? {session:watch,value,images} : null);
          if (images.length) wait=2400;
        } else setMirror(null);
      }
      timer=window.setTimeout(()=>void sync(),wait);
    }
    void sync();
    return ()=>{cancelled=true;window.clearTimeout(timer);};
  },[watch,key]);
  useEffect(() => {
    setNative([]);
    if (!slashOpen) return;
    let cancelled = false;
    void workspaceApi.getState().sendCommand({ type: "slash_commands" }).then(reply => {
      if (!cancelled && reply.type === "menu") setNative(reply.items.map(item => item.id));
    });
    return () => { cancelled = true; };
  }, [slashOpen, key, activeAgent]);
  useEffect(() => setTriggerIdx(0), [slashQuery]);

  const slashCommands = useMemo(() => {
    if (slashQuery === null) return [];
    const all = [
      { id: "diff", label: "/diff", detail: copy.diff.changesTab, run: () => { setDiffTab("changes"); setDiffPanelOpen(true); } },
      { id: "checkpoints", label: "/checkpoints", detail: copy.diff.checkpointsTab, run: () => { setDiffTab("checkpoints"); setDiffPanelOpen(true); } },
      { id: "find", label: "/find", detail: copy.find.open, run: () => setThreadFindOpen(true) },
      { id: "handoff", label: "/handoff", detail: copy.handoff.title, run: () => setHandoffOpen(true) },
      { id: "add-project", label: "/add-project", detail: copy.addProject, run: () => setAddProjectOpen(true) },
      { id: "settings", label: "/settings", detail: copy.settings, run: () => setSettingsOpen(true) },
    ];
    const commands = native.map(name => {
      const label = name.startsWith("$") ? name : "/" + name;
      return {
        id: "agent:" + name, label,
        detail: copy.agents[activeAgent] + (copy.zh ? " · 原终端" : " · Terminal"),
        run: () => {
          setDraftText(key, label + " ", true);
          textareaRef.current?.focus();
        },
      };
    });
    return [...commands, ...all].filter(c => c.label.toLowerCase().includes(slashQuery) || c.detail.toLowerCase().includes(slashQuery))
      .sort((a,b) => Number(b.label.toLowerCase() === "/" + slashQuery) - Number(a.label.toLowerCase() === "/" + slashQuery));
  }, [slashQuery, native, activeAgent, key, setDraftText, copy, setDiffTab, setDiffPanelOpen, setThreadFindOpen, setHandoffOpen, setAddProjectOpen, setSettingsOpen]);

  // Query project files when typing `@...`
  useEffect(() => {
    if (!mentionMatch || !online) {
      setFileResults([]);
      setFileLoading(false);
      return;
    }
    let cancelled = false;
    setFileLoading(true);
    setTriggerIdx(0);
    const timer = window.setTimeout(() => {
      void searchProjectFiles(mentionMatch.query).then((list) => {
        if (!cancelled) {
          setFileResults(list.slice(0, 10));
          setFileLoading(false);
        }
      });
    }, 90);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [mentionMatch?.query, online, searchProjectFiles]);

  const photoUrls = useRef(new Set<string>());
  useEffect(() => {
    const urls = photoUrls.current;
    return () => urls.forEach((url) => URL.revokeObjectURL(url));
  }, []);

  const surface = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = surface.current;
    if (!node) return;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    let motion: Animation | undefined;
    const spring = (x: number, y: number) => {
      motion?.cancel();
      if (reduced.matches) return;
      const scale = (amount: number) => `scale(${1 + x * amount}, ${1 + y * amount})`;
      motion = node.animate([
        { transform: scale(1), easing: "cubic-bezier(.22,.72,.32,1)" },
        { transform: scale(-.48), offset: .42, easing: "ease-in-out" },
        { transform: scale(.19), offset: .68, easing: "ease-in-out" },
        { transform: scale(-.065), offset: .86 },
        { transform: "none" },
      ], { duration: 520 });
    };
    const focus = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement && event.target.matches("textarea, .cm-content")) {
        spring(.014, -.14);
      }
    };
    let previous: DOMRectReadOnly | undefined;
    const observer = new ResizeObserver(([{contentRect: box}]) => {
      const last = previous;
      previous = box;
      if (!last || !box.width || !box.height) return;
      // Cap distortion when pasting a long draft or docking a wide panel.
      const x = Math.max(-.05, Math.min(.05, last.width / box.width - 1));
      const y = Math.max(-.22, Math.min(.22, last.height / box.height - 1));
      if (x || y) spring(x || -y * .08, y || -x * 1.2);
    });
    const stop = () => motion?.cancel();
    if (key.startsWith("draft:")) spring(-.024, -.12);
    node.addEventListener("focusin", focus);
    reduced.addEventListener("change", stop);
    observer.observe(node);
    return () => {
      observer.disconnect();
      node.removeEventListener("focusin", focus);
      reduced.removeEventListener("change", stop);
      stop();
    };
  }, [key, readOnly]);

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    if(caret.current!==null){
      el.focus();
      el.setSelectionRange(caret.current,caret.current);
      caret.current=null;
    }

    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 210)}px`;
  }, [text, key, mirrored]);

  const addImageFiles = (files: FileList | File[]) => {
    const incoming = Array.from(files).filter((f) => f.type.startsWith("image/"));
    if (!incoming.length || sending) return;
    if (incoming.length + photos.length > MAX_IMAGES) {
      workspaceApi.getState().toast(copy.refused.image_too_large, "error");
      return;
    }
    const next = incoming.map((file) => {
      const url = URL.createObjectURL(file);
      photoUrls.current.add(url);
      return { id: url, file, url };
    });
    setPhotos((prev) => [...prev, ...next]);
  };

  const removePhoto = (url: string) => {
    URL.revokeObjectURL(url);
    photoUrls.current.delete(url);
    setPhotos((prev) => prev.filter((p) => p.url !== url));
  };

  const insertMention = (path: string) => {
    if (!mentionMatch) return;
    const before = text.slice(0, mentionMatch.start);
    setDraftText(key, `${before}@${path} `);
    setFileResults([]);
    textareaRef.current?.focus();
  };

  const canInterrupt = !chat?.externalRunning || (activeAgent === "codex" && !!terminalSession);
  const canStop = canInterrupt && running && !readOnly && !mirrored &&
    !quotes.length && !text.trim() && photos.length === 0;
  const externalBlocked = chat?.externalRunning && (readOnly || typeof window === "undefined" || !isDesktopEmbed());
  const canSend =
    online && !historyOnly && !externalBlocked && !sending && (canStop || quotes.length > 0 || text.trim().length > 0 || photos.length > 0);

  const submit = async () => {
    if (!canSend) return;
    if (canStop) {
      setSending(true);
      await stopGeneration();
      setSending(false);
      return;
    }
    setSending(true);
    const attachedFiles = readOnly ? [] : photos.map((p) => p.file);
    const ok = await sendPrompt(text, attachedFiles);
    setSending(false);
    if (ok && photos.length > 0) {
      photos.forEach((p) => URL.revokeObjectURL(p.url));
      photoUrls.current.clear();
      setPhotos([]);
    }
    textareaRef.current?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.nativeEvent.isComposing) return;
    // Handle @ file mention keyboard navigation
    if (mentionMatch && fileResults.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setTriggerIdx((i) => (i + 1) % fileResults.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setTriggerIdx((i) => (i - 1 + fileResults.length) % fileResults.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        const picked = fileResults[Math.min(triggerIdx, fileResults.length - 1)];
        if (picked) insertMention(picked.path);
        return;
      }
    }

    // Handle / slash command keyboard navigation
    if (slashCommands.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setTriggerIdx((i) => (i + 1) % slashCommands.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setTriggerIdx((i) => (i - 1 + slashCommands.length) % slashCommands.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        const picked = slashCommands[Math.min(triggerIdx, slashCommands.length - 1)];
        if (picked) {
          setDraftText(key, "");
          picked.run();
        }
        return;
      }
    }

    if (
      e.key === "Enter" &&
      !e.shiftKey &&
      !e.nativeEvent.isComposing &&
      window.matchMedia("(pointer: fine)").matches
    ) {
      e.preventDefault();
      if (!canStop) void submit();
    }
  };

  return (
    <div className="pointer-events-none relative z-20 shrink-0 px-(--workspace-gutter-start) pt-1 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      <div className="chat-content-lane pointer-events-auto relative">
        {/* Floating @ File Mention Autocomplete Popover */}
        {mentionMatch ? (
          <div className="dropdown-glass q-fade-up mb-2 max-h-60 overflow-y-auto rounded-[16px] p-1.5">
            {fileLoading && fileResults.length === 0 ? (
              <div className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground">
                <Spinner className="size-3" />
                <span>{copy.composer.searchingFiles}</span>
              </div>
            ) : fileResults.length === 0 ? (
              <div className="px-3 py-2 text-xs text-muted-foreground">
                {copy.composer.noFilesFound}
              </div>
            ) : (
              fileResults.map((item, idx) => (
                <div
                  key={item.path}
                  className={cn(
                    "flex items-center gap-1 rounded-[10px] pr-1 transition-colors",
                    idx === triggerIdx ? "bg-accent text-foreground" : "hover:bg-accent/70",
                  )}
                >
                  <button
                    type="button"
                    onMouseEnter={() => setTriggerIdx(idx)}
                    onClick={() => insertMention(item.path)}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-2.5 py-1.5 text-left text-xs"
                  >
                    <FileCode2Icon className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate font-mono">{item.path}</span>
                  </button>
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    title={copy.timeline.previewFile}
                    onClick={() => setPreviewFilePath(item.path)}
                  >
                    <EyeIcon className="size-3" />
                  </Button>
                </div>
              ))
            )}
          </div>
        ) : null}

        {/* Floating / Slash Command Menu */}
        {slashCommands.length > 0 ? (
          <div className="dropdown-glass q-fade-up mb-2 rounded-[16px] p-1.5 max-h-[min(40vh,320px)] overflow-y-auto overscroll-contain">
            {slashCommands.map((cmd, idx) => (
              <button
                key={cmd.id}
                ref={el => { if (el && idx === triggerIdx && el.matches(":hover") === false) el.scrollIntoView({block:"nearest"}); }}
                onMouseDown={e => e.preventDefault()}
                type="button"
                onMouseEnter={() => setTriggerIdx(idx)}
                onClick={() => {
                  setDraftText(key, "");
                  cmd.run();
                }}
                className={cn(
                  "flex w-full cursor-pointer items-center justify-between gap-3 rounded-[10px] px-2.5 py-1.5 text-left text-xs transition-colors",
                  idx === triggerIdx ? "bg-accent text-foreground" : "hover:bg-accent/70",
                )}
              >
                <span className="font-mono font-semibold text-foreground">{cmd.label}</span>
                <span className="truncate text-muted-foreground">{cmd.detail}</span>
              </button>
            ))}
          </div>
        ) : null}

        {/* Attached Pending Approval / Question Banner */}
        {terminalSession && terminalView?.session === terminalSession &&
          <TerminalScreen key={terminalSession} view={terminalView} zh={copy.zh} />}
        <ApprovalBanner asked={asked} agent={activeAgent} />

        {/* Attached Queued Messages Strip */}
        <QueuedStrip items={queued} paused={chat?.queuePaused} readOnly={readOnly} />

        {/* Attached Turn Error Banner */}
        {chat?.error ? (
          <div className="mb-2 flex items-center gap-2 rounded-[14px] border border-error/25 bg-error-surface px-3.5 py-2 text-xs font-medium text-error-foreground">
            <AlertTriangleIcon className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 break-words">{chat.error}</span>
          </div>
        ) : null}

        {quotes.length > 0 && (
          <div className="mb-1.5 flex max-h-32 flex-col gap-1 overflow-y-auto">
            {quotes.map((quote,index) => (
              <div key={quote} className="flex min-w-0 items-start gap-2 rounded-xl border border-border/70 bg-card px-3 py-1.5 text-xs shadow-sm">
                <QuoteIcon className="mt-0.5 size-4 shrink-0 text-blue-500" />
                <details className="min-w-0 flex-1">
                  <summary className="cursor-pointer list-none truncate leading-5 text-muted-foreground" title={quote}>{quote}</summary>
                  <div className="py-2 whitespace-pre-wrap break-words select-text">{quote}</div>
                </details>
                <button type="button" disabled={sending} aria-label={copy.zh?"移除引用":"Remove quote"}
                  className="rounded p-0.5 text-muted-foreground hover:bg-secondary hover:text-foreground"
                  onClick={()=>workspaceApi.setState(s=>({quotesByKey:{...s.quotesByKey,[key]:quotes.filter((_,i)=>i!==index)}}))}>
                  <XIcon className="size-4" />
                </button>
              </div>
            ))}
          </div>
        )}
        {/* Main Liquid Glass Composer Card */}
        {historyOnly && <p role="status" className="mb-2 px-2 text-xs text-muted-foreground">{copy.composer.sshHistory}</p>}
        {readOnly ? (
          <div ref={surface} className="composer-glass relative mt-12 flex items-center gap-2 rounded-[15px] px-3 py-1.5">
            <ComposerPet agent={activeAgent} />
            <textarea ref={textareaRef} rows={1} className="max-h-[210px] min-w-0 flex-1 resize-none bg-transparent outline-none"
              value={text} onChange={(e) => setDraftText(key, e.target.value)} onKeyDown={handleKeyDown}
              readOnly={historyOnly} placeholder={historyOnly ? "" : copy.composer.sshText} aria-label={historyOnly ? copy.composer.sshHistory : copy.composer.sshText} />
            <Button size="icon-sm-pill" disabled={!canSend} aria-label={copy.composer.send} onClick={() => void submit()}>
              <SendIcon className="size-4" />
            </Button>
          </div>
        ) : (
          <div
            ref={surface}
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes("Files")) {
                e.preventDefault();
                setDragActive(true);
              }
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragActive(false);
              if (e.dataTransfer.files?.length) addImageFiles(e.dataTransfer.files);
            }}
            className={cn(
              "composer-glass relative mt-12 rounded-[15px] transition-[border-color,box-shadow] duration-150 focus-within:border-ring/50",
              dragActive && "ring-2 ring-info/50",
            )}
          >
            <ComposerPet agent={activeAgent} />
            {(mirrored || adopted) && /\[Image #\d+\]/.test(mirrored || text) && (
              <div className="flex flex-wrap gap-2 px-3.5 pt-3">
                {Array.from((mirrored || text).matchAll(/\[Image #(\d+)\]/g), (match,i) => (
                  <DraftImage key={i} number={match[1]} encoded={
                    mirror?.session === terminalSession && mirror?.value === (adopted || mirrored)
                      ? mirror.images[Number(match[1])-1] : undefined
                  } />
                ))}
              </div>
            )}
            {/* Attached Image Thumbnails */}
            {photos.length > 0 ? (
              <div className="flex flex-wrap gap-2 px-3.5 pt-3">
                {photos.map((photo) => (
                  <div
                    key={photo.id}
                    className="group/photo relative size-14 overflow-hidden rounded-[12px] border border-border bg-muted"
                  >
                    <img
                      src={photo.url}
                      alt={photo.file.name}
                      className="size-full object-cover"
                    />
                    <button
                      type="button"
                      aria-label={copy.composer.removeImage}
                      disabled={sending}
                      onClick={() => removePhoto(photo.id)}
                      className="absolute top-1 right-1 flex size-4 cursor-pointer items-center justify-center rounded-full bg-black/70 text-white opacity-90 hover:bg-black"
                    >
                      <XIcon className="size-2.5" />
                    </button>
                  </div>
                ))}
              </div>
            ) : null}

            <div className="flex items-end gap-2 px-1.5 py-1.5">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) addImageFiles(e.target.files);
                  e.target.value = "";
                }}
              />
              <Popover open={addOpen} onOpenChange={setAddOpen}>
                <PopoverTrigger aria-label={copy.zh ? "添加" : "Add"} className="grid size-8 shrink-0 cursor-pointer place-items-center rounded-xl hover:bg-secondary">
                  <PlusIcon className="size-5 stroke-[1.7]" />
                </PopoverTrigger>
                <PopoverPopup side="top" align="start" finalFocus={false} className="grid w-44 gap-1 p-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={!online || sending || photos.length >= MAX_IMAGES}
                    title={copy.composer.attachImages}
                    aria-label={copy.composer.attachImages}
                    onClick={() => { setAddOpen(false); fileInputRef.current?.click(); }}
                    className="justify-start gap-2"
                  >
                    <ImagePlusIcon className="size-4" />{copy.composer.attachImages}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={!online}
                    title={copy.composer.mentionFile}
                    aria-label={copy.composer.mentionFile}
                    onClick={() => {
                      setAddOpen(false);
                      const next = text.endsWith(" ") || !text ? `${text}@` : `${text} @`;
                      setDraftText(key, next);
                      textareaRef.current?.focus();
                    }}
                    className="justify-start gap-2"
                  >
                    <AtSignIcon className="size-4" />{copy.composer.mentionFile}
                  </Button>
                </PopoverPopup>
              </Popover>
              <div className="min-w-0 flex-1 self-center" onKeyDownCapture={handleKeyDown}
                  onPaste={(e) => {
                    const files = e.clipboardData?.files;
                    if (files && files.length > 0) {
                      const imgs = Array.from(files).filter((f) => f.type.startsWith("image/"));
                      if (imgs.length > 0) {
                        e.preventDefault();
                        addImageFiles(imgs);
                      }
                    }
                  }}
              >
                {inline?<InlineDraft editor={editor} caret={caret} text={text} label={copy.composer.placeholder} onChange={value=>setDraftText(key,value)}/>:<textarea
                  ref={textareaRef}
                  rows={1}
                  value={mirrored || text}
                  onFocus={()=>{
                    if (mirrored) workspaceApi.getState().adoptTerminalDraft(key,mirrored);

                  }}

                  onChange={(e) => {
                    if (mirrored) workspaceApi.getState().adoptTerminalDraft(key,mirrored);
                    setDraftText(key, e.target.value);
                  }}
                  placeholder={
                    dragActive
                      ? copy.composer.dropImages
                      : externalBlocked
                        ? (copy.zh ? "正在其他位置运行，可创建对话分支继续" : "Running elsewhere. Create a conversation branch to continue.")
                      : running
                        ? copy.composer.queuePlaceholder
                        : copy.composer.placeholder
                  }
                  aria-label={copy.composer.placeholder}
                  className="block max-h-[210px] min-h-6 w-full resize-none bg-transparent text-[16px] leading-6 text-foreground placeholder:text-muted-foreground/75 outline-none sm:text-[14.5px]"
                />}
              </div>
              <Button
                variant="ghost"
                size="icon-pill"
                disabled={!canSend}
                aria-label={canStop ? copy.composer.stop : copy.composer.send}
                onClick={() => void submit()}
                className="size-8 shrink-0"
              >
                {canStop ? (
                  <SquareIcon className="size-3.5 fill-current" />
                ) : (
                  <ArrowUpIcon className="size-5 stroke-[1.7]" />
                )}
              </Button>
            </div>
          </div>
        )}
        {!readOnly && (
          <div className="composer-settings mt-1 flex flex-wrap items-center gap-0.5 px-1">
            <MenuPicker
              kind="model"
              currentLabel={chat?.model || chat?.modelName || chat?.modelId || copy.composer.agentDefault}
              icon={
                <ModelBrandIcon
                  names={[chat?.modelName, chat?.model]}
                  fallbackAgent={activeAgent}
                  className="size-3.5"
                />
              }
              searchable
              disabled={!online}
            />

            {chat?.mode ? (
              <MenuPicker
                kind="mode"
                currentLabel={copy.modes[chat.mode] ?? chat.mode}
                icon={<InfinityIcon className="size-3.5 opacity-75" />}
                disabled={!online}
              />
            ) : null}

            {effort ? <TuningPicker kind="effort" group={effort} /> : null}
            {context ? <TuningPicker kind="context" group={context} /> : null}

            {/* Draft Worktree selector (non-Cursor agents) */}
            {place?.kind === "draft" && !place.conversation && activeAgent !== "cursor" ? (
              <Popover
                open={wtOpen}
                onOpenChange={(next) => {
                  setWtOpen(next);
                  if (next) setBranchInput(place.branch ?? "");
                }}
              >
                <PopoverTrigger
                  render={
                    <Button
                      variant={place.worktree ? "secondary" : "ghost"}
                      size="sm-pill"
                      className="q-capsule gap-1.5 text-xs text-foreground/90"
                    />
                  }
                >
                  <GitBranchIcon className="size-3.5 opacity-75" />
                  <span>
                    {place.worktree
                      ? place.branch || copy.composer.worktree
                      : copy.composer.worktree}
                  </span>
                </PopoverTrigger>
                <PopoverPopup
                  side="top"
                  align="start"
                  className="w-[min(16rem,calc(100vw-1.5rem))] p-3"
                >
                  <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-foreground">
                    <input
                      type="checkbox"
                      checked={Boolean(place.worktree)}
                      onChange={(e) =>
                        updateDraftOptions({
                          worktree: e.target.checked,
                          branch: e.target.checked ? branchInput.trim() || null : null,
                        })
                      }
                      className="size-4 rounded accent-primary"
                    />
                    <span>{copy.composer.worktree}</span>
                  </label>
                  {place.worktree ? (
                    <div className="mt-2.5 flex gap-1.5">
                      <Input
                        value={branchInput}
                        onChange={(e) => setBranchInput(e.target.value)}
                        placeholder={copy.composer.worktreeBranch}
                        className="h-8 text-xs"
                      />
                      <Button
                        size="sm"
                        onClick={() => {
                          updateDraftOptions({
                            worktree: true,
                            branch: branchInput.trim() || null,
                          });
                          setWtOpen(false);
                        }}
                      >
                        OK
                      </Button>
                    </div>
                  ) : null}
                </PopoverPopup>
              </Popover>
            ) : null}
          </div>
        )}

        {/* Quiet T3 Code Context Strip under Composer */}
        <div className="mt-1.5 flex items-center justify-between gap-3 px-2 text-[11px] text-muted-foreground/85 select-none">
          <div className="flex min-w-0 items-center gap-2 truncate">
            {workspace ? (
              <span className="truncate font-mono">{workspaceTitle(workspace)}</span>
            ) : null}
            {place?.kind==="session" && place.workspace && !readOnly ? (
              <Popover open={forkOpen} onOpenChange={open=>{setForkOpen(open);setBranchName(null)}}>
                <PopoverTrigger aria-label={copy.zh?"对话分支":"Conversation branches"} className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-1 py-0.5 hover:bg-secondary">
                  <GitBranchIcon className="size-3"/>{gitStatus?.branch || (copy.zh?"对话分支":"Branch")}<ChevronDownIcon className="size-2.5"/>
                </PopoverTrigger>
                <PopoverPopup side="top" align="start" className="w-52 rounded-xl bg-card p-1 text-[13px]">
                  <button className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 hover:bg-secondary"
                    onClick={()=>{setForkOpen(false);workspaceApi.getState().startDraft(place.workspace!,activeAgent)}}>
                    <MessageSquarePlusIcon className="size-3.5"/>{copy.zh?"新建对话":"New conversation"}
                  </button>
                  <button className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 hover:bg-secondary disabled:opacity-40"
                    disabled={!online||sending||!projectAgents(overview,place.workspace).includes(activeAgent)||!canBranch}
                    onClick={()=>{setForkOpen(false);workspaceApi.getState().branchConversation()}}>
                    <SplitIcon className="size-3.5"/>{copy.zh?"创建对话分支":"Create conversation branch"}
                  </button>
                  <div className="mt-1 border-t pt-1">
                    {branchName===null ? (
                      <button className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 hover:bg-secondary"
                        disabled={!online} onClick={()=>setBranchName("")}>
                        <GitBranchIcon className="size-3.5"/>{copy.zh?"创建 Git 分支":"Create Git branch"}
                      </button>
                    ):(
                      <form className="flex items-center gap-2 p-1" onSubmit={async event=>{
                        event.preventDefault();
                        event.stopPropagation();
                        const name=branchName.trim();
                        if(!name||creating)return;
                        setCreating(true);
                        try {
                          const store=workspaceApi.getState();
                          const result=await store.sendCommand({type:"git_branch",name});
                          if(result.type==="done"){
                            store.toast(copy.zh?"已创建 Git 分支 "+name:"Created Git branch "+name,"success");
                            setForkOpen(false);
                          }
                        } finally { setCreating(false) }
                      }}>
                        <input autoFocus className="min-w-0 flex-1 rounded-md border px-2 py-1" placeholder={copy.zh?"分支名称":"Branch name"} value={branchName} onChange={e=>setBranchName(e.target.value)}/>
                        <button type="submit" className="cursor-pointer rounded-md bg-primary px-2 py-1 text-primary-foreground disabled:opacity-40" disabled={creating||!branchName.trim()}>{copy.zh?"创建":"Create"}</button>
                      </form>
                    )}
                  </div>
                </PopoverPopup>
              </Popover>
            ):place?.kind==="draft"&&place.conversation?<button className="cursor-pointer hover:underline" onClick={()=>workspaceApi.getState().selectSession(place.conversation!.source)}>{copy.zh?"返回原聊天":"Back to original chat"}</button>:gitStatus?.branch}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {terminalSession && <button type="button" className="cursor-pointer rounded-md p-1 hover:bg-accent"
              title={copy.zh ? "查看原终端" : "View original terminal"}
              aria-label={copy.zh ? "查看原终端" : "View original terminal"}
              aria-expanded={terminalView?.session === terminalSession}
              onClick={() => workspaceApi.setState({terminalView:terminalView?.session === terminalSession ? null : {session:terminalSession,command:""}})}>
              <TerminalIcon className="size-3.5"/>
            </button>}
            <span className="font-medium">{copy.agents[activeAgent] ?? activeAgent}</span>
            <ContextMeter key={chat?.session} data={chat?.context} zh={copy.zh} />
          </div>
        </div>
      </div>
    </div>
  );
}
