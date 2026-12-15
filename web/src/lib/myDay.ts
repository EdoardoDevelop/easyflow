// «La mia giornata»: i propri lavori fissati per oggi nel calendario (date di inizio e scadenza) entrano da soli;
// gli altri si scelgono con il sole. L'elenco è personale, si sincronizza tra i propri dispositivi (e con l'elenco
// «EasyFlow» di Microsoft To Do) e riparte ogni giorno: quanto era stato scelto nei giorni prima e non è ancora
// chiuso viene riproposto («Rimasti dai giorni scorsi»), insieme ai suggerimenti presi dai propri lavori.

import { useQuery } from "@tanstack/react-query";
import { api, type WorkItem } from "./api";
import { localGet } from "./local/sync";
import type { MyDayEntry } from "./local/replica";
import { addDays, toISO, todayISO } from "./dates";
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

/** Il lavoro è nel calendario quel giorno: tra la data di inizio e la scadenza (o in quella sola data). */
export function scheduledOn(i: Pick<WorkItem, "start_date" | "due_date">, day: string): boolean {
  const first = i.start_date ?? i.due_date;
  const last = i.due_date ?? i.start_date;
  if (!first || !last) return false;
  return first.slice(0, 10) <= day && day <= (last > first ? last : first).slice(0, 10);
}

/** Nella giornata di oggi da solo: proprio, aperto e nel calendario di oggi. */
export const scheduledToday = (i: WorkItem, me: number, today: string) => !isClosed(i) && involves(i, me) && scheduledOn(i, today);

/** Quanti lavori aperti ci sono nella giornata di oggi (scelti o nel calendario di oggi). */
export function myDayOpenCount(active: WorkItem[], chosen: Set<number>, me: number, today: string): number {
  // Stessa regola di myDayView: scelti, nel calendario di oggi, oppure propri e scaduti, in scadenza oggi o urgenti.
  const pressing = (i: WorkItem) => i.owner_id === me && ((!!i.due_date && i.due_date <= today) || i.priority === "urgent");
  return active.filter((i) => !isClosed(i) && (chosen.has(i.id) || scheduledToday(i, me, today) || pressing(i))).length;
}

/** Id dei lavori scelti con il sole per oggi. */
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
  /** Scelti per oggi o nel calendario di oggi, ancora aperti (prima i più urgenti). */
  open: WorkItem[];
  /** Id di quelli entrati da soli perché nel calendario di oggi (non scelti con il sole). */
  fromCalendar: Set<number>;
  /** Id di quelli entrati da soli perché propri e scaduti, in scadenza oggi o urgenti. */
  pressing: Set<number>;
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

  const picked = chosen((d) => d === today);
  const pickedIds = new Set(picked.map((i) => i.id));
  // Completati oggi restano tra i completati anche se erano entrati dal calendario.
  const calendar = items.filter(
    (i) =>
      !pickedIds.has(i.id) &&
      involves(i, me) &&
      scheduledOn(i, today) &&
      (!isClosed(i) || (i.status === "done" && !!i.completed_at && toISO(new Date(i.completed_at)) === today)),
  );
  // Il lavoro di cui si è responsabili e che non può aspettare entra da solo: scaduto, in scadenza oggi o urgente.
  const calendarIds = new Set(calendar.map((i) => i.id));
  const doneToday = (i: WorkItem) => i.status === "done" && !!i.completed_at && toISO(new Date(i.completed_at)) === today;
  const pressing = items.filter(
    (i) =>
      !pickedIds.has(i.id) &&
      !calendarIds.has(i.id) &&
      i.owner_id === me &&
      (!isClosed(i) || doneToday(i)) &&
      ((!!i.due_date && i.due_date <= today) || i.priority === "urgent"),
  );
  const todays = [...picked, ...calendar, ...pressing];
  const inToday = new Set(todays.map((i) => i.id));
  const sort = byUrgency(today);
  const tomorrow = addDays(today, 1);
  return {
    open: todays.filter((i) => !isClosed(i)).sort(sort),
    fromCalendar: calendarIds,
    pressing: new Set(pressing.map((i) => i.id)),
    done: todays.filter(isClosed).sort((a, b) => (b.completed_at ?? "").localeCompare(a.completed_at ?? "")),
    leftover: chosen((d) => d < today)
      .filter((i) => !isClosed(i) && !inToday.has(i.id))
      .sort(sort),
    suggested: items
      .filter((i) => !day.has(i.id) && !inToday.has(i.id) && !isClosed(i) && involves(i, me))
      .filter((i) => isOverdue(i, today) || (!!i.due_date && i.due_date <= tomorrow) || i.status === "in_progress")
      .sort(sort)
      .slice(0, 8),
  };
}
