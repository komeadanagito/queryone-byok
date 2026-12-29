//! Projects authenticated workspace snapshots into the same queue on every surface.
type Chat = {
  id: string;
  agent?: string | null;
  label?: string | null;
  state?: string;
  updatedAt?: number;
  activity?: string;
};
type Snapshot = {
  workspaces: { id: string; title?: string | null; chats: Chat[] }[];
  phases?: Record<string, string>;
};
export const states = ["waiting", "running", "failed", "completed"] as const;
export function tasks(snapshot: Snapshot, now = Date.now()) {
  return snapshot.workspaces
    .flatMap((w) =>
      w.chats.flatMap((c) => {
        const phase = snapshot.phases?.[c.id] ?? c.state;
        const state =
          phase === "waiting_for_approval" || phase === "waiting_for_input"
            ? "waiting"
            : phase === "starting"
              ? "running"
              : states.find((s) => s === phase);
        if (
          !state ||
          ((state === "completed" || state === "failed") &&
            c.updatedAt &&
            now - c.updatedAt >= 900000)
        )
          return [];
        return [
          {
            id: c.id,
            agent: c.agent ?? "cursor",
            label:
              c.label?.replace(/^(?:\s*\[Image #\d+\]\s*)+/i, "").trim() ||
              c.agent ||
              "Agent",
            activity: c.activity,
            project: w.title || w.id,
            state,
            updated: c.updatedAt ?? 0,
          },
        ];
      }),
    )
    .sort(
      (a, b) =>
        states.indexOf(a.state) - states.indexOf(b.state) ||
        b.updated - a.updated,
    );
}
