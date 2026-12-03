// Date "di calendario" come stringhe YYYY-MM-DD, interpretate in ora locale.

const DAY = 86_400_000;

export function parseDate(s: string): Date {
  const [y, m, d] = s.slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, d);
}

export function toISO(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function todayISO(): string {
  return toISO(new Date());
}

/** Ora attuale "HH:MM". */
export function nowHM(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** "2 dic" oppure "2 dic 9:30" se c'è l'ora. */
export function fmtShortAt(date: string, time?: string | null): string {
  return time ? `${fmtShort(date)} ${fmtHM(time)}` : fmtShort(date);
}

/** "09:30" -> "9:30". */
export function fmtHM(time: string): string {
  return time.replace(/^0(\d)/, "$1");
}

export function addDays(s: string, n: number): string {
  const d = parseDate(s);
  d.setDate(d.getDate() + n);
  return toISO(d);
}

export function diffDays(a: string, b: string): number {
  return Math.round((parseDate(a).getTime() - parseDate(b).getTime()) / DAY);
}

/** Lunedì della settimana che contiene la data. */
export function startOfWeek(s: string): string {
  const d = parseDate(s);
  const dow = (d.getDay() + 6) % 7;
  return addDays(s, -dow);
}

export function isWeekend(s: string): boolean {
  const dow = parseDate(s).getDay();
  return dow === 0 || dow === 6;
}

export function isoWeek(s: string): number {
  const d = parseDate(s);
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return Math.ceil(((t.getTime() - yearStart.getTime()) / DAY + 1) / 7);
}

const fmtDay = new Intl.DateTimeFormat("it-IT", { day: "numeric", month: "short" });
const fmtFull = new Intl.DateTimeFormat("it-IT", { day: "numeric", month: "short", year: "numeric" });
const fmtLong = new Intl.DateTimeFormat("it-IT", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
const fmtWeekday = new Intl.DateTimeFormat("it-IT", { weekday: "short" });
const fmtTime = new Intl.DateTimeFormat("it-IT", { hour: "2-digit", minute: "2-digit" });

/** "2 dic" */
export function fmtShort(s: string | null | undefined): string {
  return s ? fmtDay.format(parseDate(s)).replace(".", "") : "—";
}
/** "2 dic 2026" */
export function fmtDate(s: string | null | undefined): string {
  return s ? fmtFull.format(parseDate(s)).replace(".", "") : "—";
}
/** "mercoledì 2 dicembre 2026" */
export function fmtLongDate(d: Date): string {
  return fmtLong.format(d);
}
export function fmtWeekdayShort(s: string): string {
  return fmtWeekday.format(parseDate(s)).replace(".", "");
}

/** "2 dic → 9 dic 2026" */
export function fmtRange(a: string | null, b: string | null): string {
  if (!a && !b) return "Date da definire";
  if (!a) return `entro ${fmtDate(b)}`;
  if (!b) return `dal ${fmtDate(a)}`;
  return `${fmtShort(a)} → ${fmtDate(b)}`;
}

/** Tempo relativo per timestamp ISO completi: "18 min fa", "ieri". */
export function fmtAgo(ts: string): string {
  const d = new Date(ts);
  const sec = Math.round((Date.now() - d.getTime()) / 1000);
  if (sec < 60) return "adesso";
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} min fa`;
  const h = Math.round(min / 60);
  if (h < 24 && d.getDate() === new Date().getDate()) return `${h} h fa`;
  const days = diffDays(todayISO(), toISO(d));
  if (days <= 1) return `ieri, ${fmtTime.format(d)}`;
  if (days < 7) return `${days} giorni fa`;
  return fmtDate(toISO(d));
}

export function fmtDateTime(ts: string): string {
  const d = new Date(ts);
  return `${fmtShort(toISO(d))}, ${fmtTime.format(d)}`;
}

export function fmtHours(h: number | null | undefined, empty = "—"): string {
  if (h === null || h === undefined) return empty;
  return `${h.toLocaleString("it-IT", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} h`;
}

export function greeting(): string {
  const h = new Date().getHours();
  if (h < 13) return "Buongiorno";
  if (h < 18) return "Buon pomeriggio";
  return "Buonasera";
}

/** Vista della Timeline. */
export type Zoom = "week" | "month" | "semester" | "year";

/** Periodo della Timeline: settimana da lunedì, mese di calendario, semestre (gen–giu, lug–dic) o anno solare. */
export function period(zoom: Zoom, offset: number, today: string): { from: string; days: number } {
  if (zoom === "week") return { from: addDays(startOfWeek(today), offset * 7), days: 7 };
  const t = parseDate(today);
  const months = zoom === "month" ? 1 : zoom === "semester" ? 6 : 12;
  const first = zoom === "month" ? t.getMonth() : zoom === "semester" ? (t.getMonth() < 6 ? 0 : 6) : 0;
  const start = new Date(t.getFullYear(), first + offset * months, 1);
  const end = new Date(start.getFullYear(), start.getMonth() + months, 0);
  const from = toISO(start);
  return { from, days: diffDays(toISO(end), from) + 1 };
}
