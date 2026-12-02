import type { User, WorkItem } from "./api";
import { addDays, isWeekend, nowHM, startOfWeek, todayISO } from "./dates";

export interface WeekLoad {
  hours: number;
  unestimated: number;
  items: { item: WorkItem; hours: number }[];
}

/**
 * Ore pianificate per persona e per settimana.
 * Le ore rimanenti di ogni lavoro (stima − ore registrate) sono distribuite
 * in parti uguali sui giorni lavorativi tra max(inizio, oggi) e la scadenza.
 * I lavori scaduti pesano tutti sulla settimana corrente.
 */
export function computeWorkload(items: WorkItem[], weekStarts: string[]): Map<number, Map<string, WeekLoad>> {
  const today = todayISO();
  const result = new Map<number, Map<string, WeekLoad>>();
  const slot = (user: number, week: string) => {
    let m = result.get(user);
    if (!m) result.set(user, (m = new Map()));
    let w = m.get(week);
    if (!w) m.set(week, (w = { hours: 0, unestimated: 0, items: [] }));
    return w;
  };
  const weeks = new Set(weekStarts);

  for (const it of items) {
    if (!it.owner_id || !it.due_date) continue;
    if (["inbox", "done", "cancelled"].includes(it.status)) continue;

    if (it.estimate_hours === null) {
      const from = it.start_date && it.start_date > today ? it.start_date : today;
      const to = it.due_date < from ? from : it.due_date;
      for (let wk = startOfWeek(from); wk <= startOfWeek(to); wk = addDays(wk, 7)) {
        if (weeks.has(wk)) {
          const w = slot(it.owner_id, wk);
          w.unestimated += 1;
          w.items.push({ item: it, hours: 0 });
        }
      }
      continue;
    }

    const remaining = Math.max(it.estimate_hours - it.actual_hours, 0);
    if (remaining <= 0) continue;
    const from = it.start_date && it.start_date > today ? it.start_date : today;
    const to = it.due_date < from ? from : it.due_date;
    const days: string[] = [];
    for (let d = from; d <= to; d = addDays(d, 1)) if (!isWeekend(d)) days.push(d);
    if (days.length === 0) days.push(from);
    const perDay = remaining / days.length;
    const perWeek = new Map<string, number>();
    for (const d of days) {
      const wk = startOfWeek(d);
      perWeek.set(wk, (perWeek.get(wk) ?? 0) + perDay);
    }
    for (const [wk, h] of perWeek) {
      if (!weeks.has(wk)) continue;
      const w = slot(it.owner_id, wk);
      w.hours += h;
      w.items.push({ item: it, hours: h });
    }
  }
  return result;
}

export function loadOf(map: Map<number, Map<string, WeekLoad>>, user: number, week: string): WeekLoad {
  return map.get(user)?.get(week) ?? { hours: 0, unestimated: 0, items: [] };
}

export function loadTone(hours: number, user: User) {
  const pct = user.capacity_hours > 0 ? hours / user.capacity_hours : 0;
  if (pct > 1) return { bar: "bg-danger", text: "text-danger-text", cell: "bg-danger-bg", pct };
  if (pct >= 0.85) return { bar: "bg-warning", text: "text-warning-text", cell: "bg-warning-bg", pct };
  return { bar: "bg-success", text: "text-success-text", cell: "bg-success-bg/60", pct };
}

/** Scaduto: data passata, oppure oggi con l'ora già passata (senza ora vale fino a fine giornata). */
export function isOverdue(it: WorkItem, today = todayISO()) {
  if (!it.due_date || ["done", "cancelled"].includes(it.status)) return false;
  return it.due_date < today || (it.due_date === today && !!it.due_time && today === todayISO() && it.due_time < nowHM());
}

/** Chiave per ordinare per scadenza: data, poi ora (senza ora in fondo alla giornata), poi senza data. */
export function dueKey(it: WorkItem): string {
  return it.due_date ? `${it.due_date} ${it.due_time ?? "99:99"}` : "9999";
}
