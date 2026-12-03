// Lavori ricorrenti: stessa validazione, stesso calcolo della prossima data e stessa descrizione di
// server/src/recurrence.rs (casi comuni in server/tests/fixtures/recurrence.json).
//
// La prossima occorrenza la crea solo il server quando un lavoro ricorrente viene chiuso: qui si calcola
// la data solo per mostrarla («la prossima sarà il …»).

import { ApiError, type WorkItem } from "./api";
import { fmtDate, todayISO } from "./dates";
import { isValidDate } from "./local/replica";

export type Freq = "daily" | "weekly" | "monthly" | "yearly";

export interface Recurrence {
  freq: Freq;
  /** Ogni quanti giorni/settimane/mesi/anni (1-99). */
  interval: number;
  /** Solo settimanale: 1 = lunedì … 7 = domenica. */
  weekdays: number[];
  /** Solo mensile e annuale: giorno del mese (1-31). */
  day: number | null;
  /** Ultima data possibile per una nuova occorrenza (compresa). */
  until: string | null;
}

export const FREQS: Freq[] = ["daily", "weekly", "monthly", "yearly"];
export const WEEKDAY_NAMES = ["lunedì", "martedì", "mercoledì", "giovedì", "venerdì", "sabato", "domenica"];
const MONTH_NAMES = [
  "gennaio",
  "febbraio",
  "marzo",
  "aprile",
  "maggio",
  "giugno",
  "luglio",
  "agosto",
  "settembre",
  "ottobre",
  "novembre",
  "dicembre",
];

const DAY_MS = 86_400_000;
const bad = (msg: string) => new ApiError(400, msg);
const int = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);

const toT = (s: string) => {
  const [y, m, d] = s.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
};
const fromT = (t: number) => new Date(t).toISOString().slice(0, 10);
const isoDow = (t: number) => ((new Date(t).getUTCDay() + 6) % 7) + 1;
const lastDay = (y: number, m0: number) => new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();

/** Data di riferimento di un lavoro per la ripetizione: la scadenza, altrimenti l'inizio. */
export function recurrenceAnchor(w: { start_date: string | null; due_date: string | null }): string | null {
  return w.due_date ?? w.start_date ?? null;
}

/** Valida e completa la regola come il server; `null`/`undefined` = nessuna ripetizione. */
export function normalizeRecurrence(v: unknown, anchor: string | null | undefined): Recurrence | null {
  if (v === null || v === undefined) return null;
  if (typeof v !== "object" || Array.isArray(v)) throw bad("Regola di ripetizione non valida");
  const r = v as Record<string, unknown>;
  if (typeof r.freq !== "string") throw bad("Frequenza di ripetizione non valida");
  const interval = r.interval ?? 1;
  const weekdays = r.weekdays ?? [];
  const day = r.day ?? null;
  const until = r.until ?? null;
  if (!int(interval) || !Array.isArray(weekdays) || !weekdays.every((d) => int(d) && d >= 0) || (day !== null && !(int(day) && day >= 0)))
    throw bad("Regola di ripetizione non valida");
  if (until !== null && typeof until !== "string") throw bad("Regola di ripetizione non valida");
  if (!anchor || !isValidDate(anchor)) throw bad("Per ripetere un lavoro serve una data di inizio o di scadenza");
  if (!(FREQS as string[]).includes(r.freq)) throw bad("Frequenza di ripetizione non valida");
  if (interval < 1 || interval > 99) throw bad("Intervallo di ripetizione non valido (da 1 a 99)");
  const freq = r.freq as Freq;
  let days: number[] = [];
  if (freq === "weekly") {
    if (weekdays.some((d: number) => d < 1 || d > 7)) throw bad("Giorno della settimana non valido");
    days = [...new Set(weekdays as number[])].sort((a, b) => a - b);
    if (!days.length) days = [isoDow(toT(anchor))];
  }
  let dom: number | null = null;
  if (freq === "monthly" || freq === "yearly") {
    if (day !== null && (day < 1 || day > 31)) throw bad("Giorno del mese non valido");
    dom = day ?? Number(anchor.slice(8, 10));
  }
  const end = typeof until === "string" && until.trim() ? until.trim() : null;
  if (end !== null) {
    if (!isValidDate(end)) throw bad("Data di fine della ripetizione non valida");
    if (end < anchor) throw bad("La fine della ripetizione non può precedere la data del lavoro");
  }
  return { freq, interval, weekdays: days, day: dom, until: end };
}

function clampDay(y: number, m0: number, d: number) {
  return Date.UTC(y, m0, Math.min(d, lastDay(y, m0)));
}

/** Prima data della serie dopo `from` (esclusa). */
function step(from: number, r: Recurrence): number | null {
  const n = Math.max(1, r.interval);
  const f = new Date(from);
  switch (r.freq) {
    case "daily":
      return from + n * DAY_MS;
    case "weekly": {
      const monday = from - (isoDow(from) - 1) * DAY_MS;
      const days = r.weekdays.length ? r.weekdays : [isoDow(from)];
      for (let i = 1; i <= 7 * n + 7; i++) {
        const d = from + i * DAY_MS;
        const weeks = Math.floor(Math.round((d - monday) / DAY_MS) / 7);
        if (weeks % n === 0 && days.includes(isoDow(d))) return d;
      }
      return null;
    }
    case "monthly": {
      const total = f.getUTCFullYear() * 12 + f.getUTCMonth() + n;
      return clampDay(Math.floor(total / 12), total % 12, r.day ?? f.getUTCDate());
    }
    case "yearly":
      return clampDay(f.getUTCFullYear() + n, f.getUTCMonth(), r.day ?? f.getUTCDate());
  }
  return null;
}

/** Data della prossima occorrenza (non prima di oggi); `null` se la serie è finita. */
export function nextOccurrence(anchor: string, r: Recurrence, today: string): string | null {
  if (!isValidDate(anchor) || !isValidDate(today)) return null;
  const t = toT(today);
  let d = step(toT(anchor), r);
  for (let i = 0; d !== null && d < t && i < 5000; i++) d = step(d, r);
  if (d === null) return null;
  const next = fromT(d);
  return r.until && next > r.until ? null : next;
}

function andList(v: string[]) {
  return v.length <= 1 ? (v[0] ?? "") : `${v.slice(0, -1).join(", ")} e ${v[v.length - 1]}`;
}

/** «Ogni 2 settimane il lunedì e giovedì» (la data di fine si mostra a parte). `month` (1-12) per l'annuale. */
export function describeRecurrence(r: Recurrence, month?: number | null): string {
  const n = r.interval;
  switch (r.freq) {
    case "daily":
      return n === 1 ? "Ogni giorno" : `Ogni ${n} giorni`;
    case "weekly": {
      if (n === 1 && r.weekdays.join() === "1,2,3,4,5") return "Ogni giorno feriale";
      const every = n === 1 ? "Ogni settimana" : `Ogni ${n} settimane`;
      const days = r.weekdays.map((d) => WEEKDAY_NAMES[d - 1]).filter(Boolean);
      return days.length ? `${every} il ${andList(days)}` : every;
    }
    case "monthly":
      return `${n === 1 ? "Ogni mese" : `Ogni ${n} mesi`} il giorno ${r.day ?? 1}`;
    case "yearly": {
      const d = r.day ?? 1;
      const m = month ? (MONTH_NAMES[month - 1] ?? "") : "";
      return `${n === 1 ? "Ogni anno" : `Ogni ${n} anni`} il ${d === 1 ? "1°" : d} ${m}`.trimEnd();
    }
  }
  return "";
}

/** Testo da aggiungere al messaggio quando si chiude un lavoro ricorrente: « · il prossimo sarà per il 14 dic 2026». */
export function nextAfterClose(w: Pick<WorkItem, "recurrence" | "start_date" | "due_date">): string {
  const anchor = recurrenceAnchor(w);
  if (!w.recurrence || !anchor) return "";
  const next = nextOccurrence(anchor, w.recurrence, todayISO());
  return next ? ` · il prossimo sarà per il ${fmtDate(next)}` : " · era l'ultimo della serie";
}

/** Descrizione completa per i suggerimenti: «Ogni mese il giorno 15 fino al 30 giu 2027». */
export function describeItemRecurrence(w: Pick<WorkItem, "recurrence" | "start_date" | "due_date">): string {
  if (!w.recurrence) return "";
  const anchor = recurrenceAnchor(w);
  const text = describeRecurrence(w.recurrence, anchor ? Number(anchor.slice(5, 7)) : null);
  return w.recurrence.until ? `${text} fino al ${fmtDate(w.recurrence.until)}` : text;
}
