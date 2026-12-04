// Timer delle ore su questo dispositivo: si avvia da un lavoro e, fermandolo, si registrano le ore
// già calcolate (arrotondate al quarto d'ora). Resta attivo anche chiudendo l'app.

import { useEffect, useState, useSyncExternalStore } from "react";

export interface RunningTimer {
  work_item_id: number;
  title: string;
  started_at: number;
}

const KEY = "ef_timer";
const listeners = new Set<() => void>();
let cache: RunningTimer | null | undefined;

function read(): RunningTimer | null {
  if (cache !== undefined) return cache;
  try {
    cache = JSON.parse(localStorage.getItem(KEY) ?? "null");
  } catch {
    cache = null;
  }
  return cache ?? null;
}

function write(t: RunningTimer | null) {
  cache = t;
  try {
    if (t) localStorage.setItem(KEY, JSON.stringify(t));
    else localStorage.removeItem(KEY);
  } catch {
    /* archiviazione non disponibile */
  }
  listeners.forEach((l) => l());
}

// Un'altra scheda avvia o ferma il timer.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key === KEY) {
      cache = undefined;
      listeners.forEach((l) => l());
    }
  });
}

export function startTimer(work_item_id: number, title: string) {
  write({ work_item_id, title, started_at: Date.now() });
}

/** Ferma il timer e restituisce le ore trascorse, arrotondate al quarto d'ora (minimo 0,25). */
export function stopTimer(): { timer: RunningTimer; hours: number } | null {
  const t = read();
  if (!t) return null;
  write(null);
  return { timer: t, hours: Math.max(0.25, Math.round((Date.now() - t.started_at) / 900_000) / 4) };
}

export function useTimer(): RunningTimer | null {
  return useSyncExternalStore((l) => {
    listeners.add(l);
    return () => listeners.delete(l);
  }, read);
}

/** "0:23" oppure "1:05:12" (aggiornato ogni secondo). */
export function useElapsed(since: number | undefined): string {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!since) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [since]);
  if (!since) return "";
  const s = Math.max(0, Math.floor((now - since) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
}
