// «La mia giornata»: ognuno sceglie i lavori su cui concentrarsi oggi (il sole). L'elenco è personale, si
// sincronizza tra i propri dispositivi e riparte ogni giorno: quanto era stato scelto nei giorni prima e non è
// ancora chiuso viene riproposto («Rimasti dai giorni scorsi»), insieme ai suggerimenti presi dai propri lavori.

import { useQuery } from "@tanstack/react-query";
import { api, type WorkItem } from "./api";
import { localGet } from "./local/sync";
import type { MyDayEntry } from "./local/replica";
import { addDays, todayISO } from "./dates";
import { involves } from "./labels";
import { dueKey, isOverdue } from "./workload";
import { toast } from "../components/toast";

const isClosed = (i: WorkItem) => i.status === "done" || i.status === "cancelled";

export function useMyDayEntries() {
  return useQuery({
    queryKey: ["my-day"],
    queryFn: () => api.get<MyDayEntry[]>("/my-day"),
    initialData: () => {
      try {
        return localGet<MyDayEntry[]>("/my-day");
      } catch {
        return undefined;
      }
    },
  });
}

/** Id dei lavori nella giornata di oggi. */
export function useMyDayToday(): Set<number> {
  const today = todayISO();
  const entries = useMyDayEntries().data ?? [];
  return new Set(entries.filter((e) => e.day === today).map((e) => e.work_item_id));
}

export async function addToMyDay(item: Pick<WorkItem, "id" | "title">, quiet = false) {
  try {
    await api.put(`/my-day/${item.id}`, { day: todayISO() });
    if (!quiet) toast(`«${item.title}» nella tua giornata`);
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), { tone: "error" });
  }
}

export async function removeFromMyDay(item: Pick<WorkItem, "id" | "title">, quiet = false) {
  try {
    await api.del(`/my-day/${item.id}`);
    if (!quiet)
      toast(`«${item.title}» tolto dalla tua giornata`, {
        action: {
          label: "Annulla",
          onClick: () => void addToMyDay(item, true),
        },
      });
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), { tone: "error" });
  }
}

export interface MyDayView {
  /** Scelti per oggi, ancora aperti (prima i più urgenti). */
  open: WorkItem[];
  /** Scelti per oggi e già chiusi. */
  done: WorkItem[];
  /** Scelti nei giorni scorsi e ancora aperti. */
  leftover: WorkItem[];
  /** Propri lavori aperti da considerare: scaduti, in scadenza entro domani o in corso. */
  suggested: WorkItem[];
}

const byUrgency = (today: string) => (a: WorkItem, b: WorkItem) => {
  const rank = (i: WorkItem) =>
    isOverdue(i, today) ? 0 : i.priority === "urgent" ? 1 : i.status === "in_progress" ? 2 : i.priority === "high" ? 3 : 4;
  return rank(a) - rank(b) || dueKey(a).localeCompare(dueKey(b)) || a.id - b.id;
};

/** Divide i lavori per la pagina «La mia giornata». */
export function myDayView(items: WorkItem[], entries: MyDayEntry[], me: number, today: string): MyDayView {
  const byId = new Map(items.map((i) => [i.id, i]));
  const day = new Map(entries.map((e) => [e.work_item_id, e.day]));
  const chosen = (d: (day: string) => boolean) =>
    entries
      .filter((e) => d(e.day))
      .map((e) => byId.get(e.work_item_id))
      .filter((i): i is WorkItem => !!i);

  const todays = chosen((d) => d === today);
  const sort = byUrgency(today);
  const tomorrow = addDays(today, 1);
  return {
    open: todays.filter((i) => !isClosed(i)).sort(sort),
    done: todays.filter(isClosed).sort((a, b) => (b.completed_at ?? "").localeCompare(a.completed_at ?? "")),
    leftover: chosen((d) => d < today)
      .filter((i) => !isClosed(i))
      .sort(sort),
    suggested: items
      .filter((i) => !day.has(i.id) && !isClosed(i) && involves(i, me))
      .filter((i) => isOverdue(i, today) || (!!i.due_date && i.due_date <= tomorrow) || i.status === "in_progress")
      .sort(sort)
      .slice(0, 8),
  };
}
