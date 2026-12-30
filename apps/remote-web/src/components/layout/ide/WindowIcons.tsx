//! Draws the IDE's panel positions and chat bubble on the same pixel grid.
export function PanelIcon({ side }: { side: "bottom" | "right" }) {
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden>
      <rect x="3.5" y="4.5" width="13" height="10" rx="1.5" stroke="currentColor" />
      {side === "bottom" ? (
        <rect x="5" y="9.5" width="10" height="4" rx="0.5" fill="currentColor" fillOpacity="0.4" />
      ) : (
        <rect x="12" y="6" width="3" height="7" rx="0.5" fill="currentColor" />
      )}
    </svg>
  );
}

export function ChatIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" fill="currentColor" aria-hidden>
      <path d="M6 4h8a3 3 0 0 1 3 3v4a3 3 0 0 1-3 3H9l-2.3 2.3A.7.7 0 0 1 5.5 16v-2A3 3 0 0 1 3 11V7a3 3 0 0 1 3-3Z" />
    </svg>
  );
}
