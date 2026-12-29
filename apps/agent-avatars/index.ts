//! Synchronizes the composer pet mode between desktop and remote clients.
export const petOptions = ["pixel", "still"] as const;
export type PetTheme = (typeof petOptions)[number];
function valid(value: string): value is PetTheme {
  return petOptions.some(option => option === value);
}
const key = "queryone.petTheme";
const listeners = new Set<() => void>();
let selected: PetTheme = "pixel";

function read(): PetTheme {
  try {
    const saved = window.localStorage.getItem(key);
    if (saved && valid(saved)) return saved;
  } catch { /* Private windows may block storage. */ }
  return "pixel";
}

function apply(theme: PetTheme) {
  selected = theme;
  if (typeof document !== "undefined") document.documentElement.dataset.petTheme = theme;
  listeners.forEach((notify) => notify());
}

if (typeof window !== "undefined") {
  apply(read());
  window.addEventListener("storage", (event) => {
    if (event.key === key || event.key === null) apply(read());
  });
}

export const petTheme = {
  get: () => selected,
  subscribe(notify: () => void) {
    listeners.add(notify);
    return () => { listeners.delete(notify); };
  },
  set(value: string) {
    if (!valid(value) || value === selected) return;
    try { window.localStorage.setItem(key, value); } catch { /* Keep the in-memory choice. */ }
    apply(value);
  },
};
