// Configurazione degli schermi in ufficio, unica per tutti gli schermi e gestita dagli amministratori in
// Impostazioni → Schermi in ufficio. Sta nelle impostazioni del workspace (chiave `display_config`, testo JSON),
// quindi arriva agli schermi con la normale sincronizzazione: le modifiche valgono entro 30 secondi, senza toccarli.
// Valori mancanti o fuori limite vengono sostituiti da quelli predefiniti, così uno schermo non si blocca mai.

export type DisplayPageKey = "panoramica" | "settimana" | "oggi" | "scadenze" | "lavori";
/** Come raggruppare «Tutti i lavori da fare». */
export type AllGroup = "person" | "status" | "customer";
export type TodayColumn = "due" | "progress" | "overdue" | "stuck";

export interface DisplayConfig {
  /** Pagine nell'ordine di rotazione, ognuna attivabile e con la sua durata (secondi). */
  pages: { key: DisplayPageKey; on: boolean; seconds: number }[];
  week: {
    /** «auto»: sabato e domenica solo se qualcosa inizia o scade nel fine settimana. */
    days: "auto" | "5" | "7";
    /** Persone da mostrare (vuoto = tutte le persone attive). */
    people: number[];
    /** Riga «Non assegnati». */
    unassigned: boolean;
    /** Attività del Gantt assegnate su lavori di altri. */
    tasks: boolean;
    /** Giornata lavorativa per la linea di «adesso» (ore). */
    dayStart: number;
    dayEnd: number;
  };
  today: { columns: TodayColumn[] };
  upcoming: { days: number };
  all: { group: AllGroup };
  look: {
    theme: "dark" | "light";
    /** Dimensione del testo in percentuale rispetto a quella calcolata (70–160). */
    scale: number;
    clock: boolean;
  };
  /** Avviso fisso in alto su tutti gli schermi (vuoto = nessuno). */
  message: string;
  /** Cambiandolo, tutti gli schermi si ricaricano. */
  reload: number;
}

export const PAGE_LABEL: Record<DisplayPageKey, string> = {
  panoramica: "Panoramica: numeri, persone, stati e clienti",
  settimana: "Settimana del team",
  oggi: "Oggi: scadenze, in corso, scaduti, bloccati",
  scadenze: "Prossime scadenze",
  lavori: "Tutti i lavori da fare",
};

export const ALL_GROUP_LABEL: Record<AllGroup, string> = {
  person: "Per persona",
  status: "Per stato",
  customer: "Per cliente",
};

export const TODAY_COLUMN_LABEL: Record<TodayColumn, string> = {
  due: "Scadono oggi",
  progress: "In corso",
  overdue: "Scaduti",
  stuck: "Bloccati e in attesa",
};

export const DEFAULT_DISPLAY: DisplayConfig = {
  pages: [
    { key: "panoramica", on: true, seconds: 30 },
    { key: "settimana", on: true, seconds: 30 },
    { key: "oggi", on: true, seconds: 30 },
    { key: "scadenze", on: true, seconds: 30 },
    { key: "lavori", on: true, seconds: 30 },
  ],
  week: { days: "auto", people: [], unassigned: true, tasks: true, dayStart: 8, dayEnd: 19 },
  today: { columns: ["due", "progress", "overdue", "stuck"] },
  upcoming: { days: 14 },
  all: { group: "person" },
  look: { theme: "dark", scale: 100, clock: true },
  message: "",
  reload: 0,
};

/** Massima dimensione del testo salvato (le impostazioni sono sincronizzate su tutti i dispositivi). */
export const MAX_CONFIG_CHARS = 8000;

const clamp = (v: unknown, min: number, max: number, def: number) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= min && n <= max ? n : def;
};
const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/** Legge la configurazione salvata (o una qualsiasi), con i valori predefiniti dove manca o non è valida. */
export function parseDisplayConfig(raw: unknown): DisplayConfig {
  let src: Record<string, unknown> = {};
  if (typeof raw === "string" && raw.trim()) {
    try {
      src = obj(JSON.parse(raw));
    } catch {
      src = {};
    }
  } else src = obj(raw);
  const D = DEFAULT_DISPLAY;

  const pages: DisplayConfig["pages"] = [];
  for (const p of Array.isArray(src.pages) ? src.pages : []) {
    const o = obj(p);
    const key = o.key as DisplayPageKey;
    if (!(key in PAGE_LABEL) || pages.some((x) => x.key === key)) continue;
    pages.push({ key, on: o.on !== false, seconds: clamp(o.seconds, 5, 600, 30) });
  }
  // Pagine nuove o mancanti in fondo, attive.
  for (const p of D.pages) if (!pages.some((x) => x.key === p.key)) pages.push({ ...p });

  const w = obj(src.week);
  const dayStart = clamp(w.dayStart, 0, 23, D.week.dayStart);
  const dayEnd = clamp(w.dayEnd, 1, 24, D.week.dayEnd);
  const t = obj(src.today);
  const cols = (Array.isArray(t.columns) ? t.columns : D.today.columns).filter(
    (c, i, a): c is TodayColumn => typeof c === "string" && c in TODAY_COLUMN_LABEL && a.indexOf(c) === i,
  );
  const look = obj(src.look);
  const group = obj(src.all).group as AllGroup;

  return {
    pages,
    week: {
      days: w.days === "5" || w.days === "7" ? w.days : "auto",
      people: Array.isArray(w.people) ? [...new Set(w.people.map(Number).filter((n) => Number.isInteger(n) && n > 0))] : [],
      unassigned: w.unassigned !== false,
      tasks: w.tasks !== false,
      dayStart: dayStart < dayEnd ? dayStart : D.week.dayStart,
      dayEnd: dayStart < dayEnd ? dayEnd : D.week.dayEnd,
    },
    today: { columns: cols.length ? cols : [...D.today.columns] },
    upcoming: { days: clamp(obj(src.upcoming).days, 1, 90, D.upcoming.days) },
    all: { group: Object.hasOwn(ALL_GROUP_LABEL, group) ? group : D.all.group },
    look: {
      theme: look.theme === "light" ? "light" : "dark",
      scale: clamp(look.scale, 70, 160, 100),
      clock: look.clock !== false,
    },
    message: typeof src.message === "string" ? src.message.trim().slice(0, 200) : "",
    reload: clamp(src.reload, 0, Number.MAX_SAFE_INTEGER, 0),
  };
}

/**
 * Controllo del testo salvato, uguale a quello del server (`check_display_config` in api.rs): deve essere un
 * oggetto JSON di al massimo 8000 caratteri. I singoli valori li normalizza `parseDisplayConfig`.
 */
export function displayConfigError(raw: string): string | null {
  if ([...raw].length > MAX_CONFIG_CHARS) return "La configurazione degli schermi è troppo grande";
  try {
    const v = JSON.parse(raw);
    if (!v || typeof v !== "object" || Array.isArray(v)) return "Configurazione degli schermi non valida";
  } catch {
    return "Configurazione degli schermi non valida";
  }
  return null;
}
