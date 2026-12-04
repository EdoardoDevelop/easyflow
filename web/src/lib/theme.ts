// Tema chiaro/scuro: la scelta resta su questo dispositivo; «sistema» segue l'impostazione del sistema operativo.

import { useSyncExternalStore } from "react";

export type ThemeChoice = "light" | "dark" | "system";
const KEY = "ef_theme";
const listeners = new Set<() => void>();
const media = typeof window !== "undefined" ? window.matchMedia("(prefers-color-scheme: dark)") : null;

function read(): ThemeChoice {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

/** Tema effettivo applicato alla pagina. */
function resolved(choice = read()): "light" | "dark" {
  return choice === "system" ? (media?.matches ? "dark" : "light") : choice;
}

export function applyTheme() {
  if (typeof document === "undefined") return;
  const dark = resolved() === "dark";
  document.documentElement.classList.toggle("dark", dark);
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#0b1120" : "#2563EB");
}

export function setTheme(choice: ThemeChoice) {
  try {
    if (choice === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, choice);
  } catch {
    /* archiviazione non disponibile */
  }
  applyTheme();
  listeners.forEach((l) => l());
}

media?.addEventListener("change", () => {
  applyTheme();
  listeners.forEach((l) => l());
});

/** Scelta attuale («system» compreso). */
export function useTheme(): ThemeChoice {
  return useSyncExternalStore((l) => {
    listeners.add(l);
    return () => listeners.delete(l);
  }, read);
}
