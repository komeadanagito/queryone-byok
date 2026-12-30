//! Remembers explicit local trust separately for each project directory.
import { useReducer } from "react";

export function useTrust(root: string, local: boolean) {
  const [, refresh] = useReducer((v: number) => v + 1, 0);
  const key = "ide.trusted:" + root;
  const trusted = local && localStorage.getItem(key) === "true";
  const trust = (value: boolean) => {
    if (value) localStorage.setItem(key, "true");
    else localStorage.removeItem(key);
    refresh();
  };
  return { trusted, trust };
}
