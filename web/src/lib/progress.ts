// Avanzamento calcolato sulle attività (non sulle ore): un lavoro è al 60% se 3 attività su 5 sono completate.
// Un lavoro senza attività vale come un'attività sola: 100% se completato, altrimenti 0%.

import type { WorkItem } from "./api";
import { diffDays, todayISO } from "./dates";

type ItemLike = Pick<WorkItem, "status" | "tasks_total" | "tasks_done">;

export interface ProgressInfo {
  /** 0–100, arrotondato. */
  pct: number;
  /** Attività completate e totali (per un lavoro senza attività: 1 se completato, su 1). */
  done: number;
  total: number;
}

const units = (i: ItemLike): [number, number] => {
  const total = i.tasks_total ?? 0;
  if (total > 0) return [i.status === "done" ? total : Math.min(i.tasks_done ?? 0, total), total];
  return [i.status === "done" ? 1 : 0, 1];
};

export function itemProgress(i: ItemLike): ProgressInfo {
  const [done, total] = units(i);
  return { pct: Math.round((done / total) * 100), done, total };
}

/** Avanzamento di un gruppo di lavori (un progetto): tutte le attività insieme, i lavori annullati non contano. */
export function groupProgress(items: ItemLike[]): ProgressInfo {
  let done = 0;
  let total = 0;
  for (const i of items) {
    if (i.status === "cancelled") continue;
    const [d, t] = units(i);
    done += d;
    total += t;
  }
  return { pct: total ? Math.round((done / total) * 100) : 0, done, total };
}

/** «3/5 attività» oppure «completato»/«da fare» per i lavori senza attività. */
export function progressText(p: ProgressInfo, i?: ItemLike): string {
  if (i && !(i.tasks_total ?? 0)) return i.status === "done" ? "completato" : "nessuna attività";
  return `${p.done}/${p.total} attività`;
}

/** «tra 5 giorni», «oggi», «scaduto da 3 giorni». */
export function deadlineText(date: string, today = todayISO()): { text: string; late: boolean; soon: boolean } {
  const d = diffDays(date, today);
  if (d < 0) return { text: d === -1 ? "scaduto ieri" : `scaduto da ${-d} giorni`, late: true, soon: false };
  if (d === 0) return { text: "scade oggi", late: false, soon: true };
  if (d === 1) return { text: "scade domani", late: false, soon: true };
  return { text: `tra ${d} giorni`, late: false, soon: d <= 7 };
}
