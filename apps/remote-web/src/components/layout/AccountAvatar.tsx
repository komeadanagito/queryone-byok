//! Shows the bound Query1API picture or the account initial in the workspace sidebar.
import { useState } from "react";

export type SidebarAccount = { bound: boolean; email: string; avatar_url?: string | null };

export function AccountAvatar({ account }: { account?: SidebarAccount }) {
  const [failed, setFailed] = useState<string>();
  if (!account?.bound) return "Q";
  const src = account.avatar_url;
  const url = src && URL.canParse(src) ? new URL(src) : null;
  if (!url || url.protocol !== "https:" || url.username || url.password || failed === url.href) {
    return account.email.trim().charAt(0).toUpperCase() || "Q";
  }
  return (
    <img
      alt=""
      className="size-8 rounded-full object-cover"
      referrerPolicy="no-referrer"
      src={url.href}
      onError={() => setFailed(url.href)}
    />
  );
}
