// Consumi dell'assistente con Claude Code, come in EasyIsland: per ogni risposta i passi (una richiesta al modello
// ciascuno, che rilegge tutta la conversazione) e i token letti; il contesto della conversazione rispetto alla finestra
// del modello; i limiti del piano di Claude (5 ore, settimana), che Claude Code manda a ogni turno. I limiti si tengono
// sul server (`/api/ai/limits`, uguali su telefono e PC) e sul dispositivo per la VPS spenta.

import { useEffect, useState } from "react";
import { net } from "../local/sync";

export interface TurnUsage {
  steps: number;
  read: number;
  out: number;
  /** Token della conversazione dopo l'ultimo passo. */
  context: number;
  /** Finestra di contesto del modello (0 se non nota). */
  window: number;
}

export interface PlanWindow {
  /** 0–100 */
  pct: number;
  /** Rinnovo, in secondi dal 1970. */
  resets: number;
}

export interface PlanLimits {
  windows: Record<string, PlanWindow>;
  /** Quando sono arrivati (ISO). */
  at: string;
}

/** Oltre questa percentuale (contesto e limiti) l'indicatore diventa ambra. */
export const HIGH = 80;

export const WINDOW_LABEL: Record<string, { short: string; long: string }> = {
  five_hour: { short: "5h", long: "Ogni 5 ore" },
  seven_day: { short: "7g", long: "Settimana" },
  seven_day_opus: { short: "Opus", long: "Settimana, Opus" },
  seven_day_sonnet: { short: "Sonnet", long: "Settimana, Sonnet" },
};

export const ORDER = ["five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet"];

/** «12k», «1,2M». */
export function kTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(".", ",").replace(",0", "")}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}k`;
  return String(n);
}

export function isUsage(u: unknown): u is TurnUsage {
  const x = u as TurnUsage | null;
  return !!x && typeof x === "object" && typeof x.steps === "number" && x.steps > 0 && typeof x.read === "number";
}

/** Il consumo dell'ultima risposta con i numeri (per l'anello del contesto). */
export function lastUsage(usage: Record<string, TurnUsage> | undefined): TurnUsage | null {
  let best: [number, TurnUsage] | null = null;
  for (const [k, u] of Object.entries(usage ?? {})) if (isUsage(u) && (!best || Number(k) > best[0])) best = [Number(k), u];
  return best?.[1] ?? null;
}

/** Percentuale del contesto usato, o null se la finestra non è nota. */
export function contextPct(u: TurnUsage): number | null {
  return u.window > 0 ? Math.min(100, Math.round((u.context / u.window) * 100)) : null;
}

/** I limiti da `rate_limit_info` di Claude Code (come `limits_from` sul server). */
export function limitsFrom(info: unknown): PlanLimits | null {
  const w = (info as { unifiedWindows?: Record<string, { utilization?: unknown; resetsAt?: unknown }> } | null)?.unifiedWindows;
  if (!w || typeof w !== "object") return null;
  const windows: Record<string, PlanWindow> = {};
  for (const [k, x] of Object.entries(w).slice(0, 8)) {
    if (!/^[a-z0-9_]{1,30}$/.test(k) || typeof x?.utilization !== "number" || typeof x.resetsAt !== "number") continue;
    if (x.utilization < 0 || x.utilization > 2 || x.resetsAt <= 0) continue;
    windows[k] = { pct: Math.round(Math.min(100, x.utilization * 100) * 10) / 10, resets: x.resetsAt };
  }
  return Object.keys(windows).length ? { windows, at: new Date().toISOString().replace(/\.\d+Z$/, "Z") } : null;
}

const key = (user: number) => `easyflow.ai.limits.${user}`;
const EVENT = "easyflow-ai-limits";

function local(user: number): PlanLimits | null {
  try {
    const v = JSON.parse(localStorage.getItem(key(user)) ?? "null") as PlanLimits | null;
    return v && typeof v.windows === "object" && typeof v.at === "string" ? v : null;
  } catch {
    return null;
  }
}

function keep(user: number, l: PlanLimits) {
  const cur = local(user);
  if (cur && cur.at > l.at) return;
  try {
    localStorage.setItem(key(user), JSON.stringify(l));
  } catch {
    /* spazio pieno: restano in memoria */
  }
  window.dispatchEvent(new CustomEvent(EVENT, { detail: { user, limits: l } }));
}

/** Limiti arrivati con una risposta: già normalizzati (dal server) o `rate_limit_info` del PC, che va anche al server. */
export function gotLimits(user: number, l: PlanLimits | null, raw?: unknown) {
  if (raw) {
    l = limitsFrom(raw);
    void net("PUT", "/ai/limits", raw).catch(() => undefined);
  }
  if (l?.windows && typeof l.at === "string") keep(user, l);
}

/** I limiti del piano: quelli del dispositivo subito, poi quelli del server se più recenti; si aggiornano a ogni risposta. */
export function usePlanLimits(user: number): PlanLimits | null {
  const [l, setL] = useState<PlanLimits | null>(() => local(user));
  useEffect(() => {
    setL(local(user));
    let alive = true;
    void net<PlanLimits | null>("GET", "/ai/limits")
      .then((r) => {
        if (alive && r?.windows && typeof r.at === "string") keep(user, r);
      })
      .catch(() => undefined);
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ user: number; limits: PlanLimits }>).detail;
      if (d.user === user) setL(local(user));
    };
    window.addEventListener(EVENT, on);
    return () => {
      alive = false;
      window.removeEventListener(EVENT, on);
    };
  }, [user]);
  return l;
}
