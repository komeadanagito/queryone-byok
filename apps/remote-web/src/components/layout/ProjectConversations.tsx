//! Lists every conversation in the current IDE project using the Agent sidebar rows.
import { Divider } from "./Divider";
import { useRemoteStore } from "~/transport/store";
import { SidebarThreadRow } from "./AppSidebar";

export function ProjectConversations({
  root,
  zh,
}: {
  root: string;
  zh: boolean;
}) {
  const workspace = useRemoteStore((s) =>
    s.overview?.workspaces.find((w) => w.id === root),
  );
  const place = useRemoteStore((s) => s.place);
  const pinned = useRemoteStore((s) => s.pinnedIds);
  const togglePin = useRemoteStore((s) => s.togglePin);
  const select = useRemoteStore((s) => s.selectSession);
  return (
    <nav
      id="ide-project-conversations"
      aria-label={zh ? "项目对话" : "Project conversations"}
      className="absolute right-0 top-9 bottom-[30px] flex flex-col border-l bg-sidebar text-sidebar-foreground"
    >
      <Divider pane="list" label={zh ? "项目对话" : "Project conversations"} />
      <div className="flex h-10 shrink-0 items-center gap-2 border-b px-3 font-medium">
        {zh ? "项目对话" : "Project conversations"}
        <span className="text-muted-foreground">
          {workspace?.chats.length ?? 0}
        </span>
      </div>
      <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto p-2">
        {workspace?.chats.map((chat) => (
          <SidebarThreadRow
            key={chat.id}
            chat={chat}
            workspace={workspace}
            active={place?.kind === "session" && place.session === chat.id}
            pinned={pinned.includes(chat.id)}
            zh={zh}
            onSelect={() => select(chat.id)}
            onTogglePin={() => togglePin(chat.id)}
          />
        ))}
        {!workspace?.chats.length && (
          <p className="p-2 text-muted-foreground">
            {zh ? "暂无对话" : "No conversations"}
          </p>
        )}
      </div>
    </nav>
  );
}
