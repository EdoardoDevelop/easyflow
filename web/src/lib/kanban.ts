// Colonne del Kanban di «Tutti i lavori» secondo il raggruppamento scelto.
//
// Per stato le colonne sono gli stati (i completati degli ultimi 14 giorni nella loro colonna). Per gli altri
// raggruppamenti ogni colonna mostra i lavori aperti; i completati di recente restano in fondo, chiusi in un elenco
// da aprire. Trascinare un lavoro su una colonna ne cambia il campo corrispondente (`patch`); le colonne della
// scadenza sono solo da guardare (`patch` nullo), perché «questa settimana» non dice quale giorno.

import type { Priority, Status, User, WorkItem } from "./api";
import { addDays } from "./dates";
import { PRIORITIES, PRIORITY_LABEL, PRIORITY_RANK, STATUS_LABEL } from "./labels";
import { dueKey, isOverdue } from "./workload";

export type KanbanGroup = "stato" | "priorita" | "scadenza" | "responsabile";

export const KANBAN_GROUPS: { value: KanbanGroup; label: string }[] = [
  { value: "stato", label: "Stato" },
  { value: "priorita", label: "Priorità" },
  { value: "scadenza", label: "Scadenza" },
  { value: "responsabile", label: "Responsabile" },
];

export const parseKanbanGroup = (v: string | null): KanbanGroup =>
  KANBAN_GROUPS.some((g) => g.value === v) ? (v as KanbanGroup) : "stato";

export interface KanbanColumn {
  key: string;
  title: string;
  /** Stato della colonna (solo per il raggruppamento per stato), per il badge colorato. */
  status?: Status;
  priority?: Priority;
  /** Modifica da applicare al lavoro trascinato qui; `null` = non si può rilasciare. */
  patch: Partial<Pick<WorkItem, "status" | "priority" | "owner_id">> | null;
  /** Lavori mostrati. */
  items: WorkItem[];
  /** Completati di recente, chiusi in fondo alla colonna (vuoto nel raggruppamento per stato). */
  done: WorkItem[];
}

const STATUS_COLUMNS: Status[] = ["inbox", "planned", "in_progress", "waiting", "blocked", "done"];
/** Quanto restano visibili i lavori completati. */
export const KANBAN_DONE_DAYS = 14;

const isClosed = (i: WorkItem) => i.status === "done" || i.status === "cancelled";

const byUrgency = (a: WorkItem, b: WorkItem) =>
  PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || dueKey(a).localeCompare(dueKey(b)) || b.id - a.id;

const byRecentlyDone = (a: WorkItem, b: WorkItem) => (b.completed_at ?? "").localeCompare(a.completed_at ?? "");

/** Gruppo di scadenza: in ritardo, oggi, entro 7 giorni, più avanti, senza data. */
export function dueBucket(i: WorkItem, today: string): "late" | "today" | "week" | "later" | "none" {
  if (!i.due_date) return "none";
  if (isOverdue(i, today) || i.due_date < today) return "late";
  if (i.due_date === today) return "today";
  if (i.due_date <= addDays(today, 7)) return "week";
  return "later";
}

const DUE_COLUMNS: { key: ReturnType<typeof dueBucket>; title: string }[] = [
  { key: "late", title: "In ritardo" },
  { key: "today", title: "Oggi" },
  { key: "week", title: "Prossimi 7 giorni" },
  { key: "later", title: "Più avanti" },
  { key: "none", title: "Senza scadenza" },
];

export function kanbanColumns(items: WorkItem[], group: KanbanGroup, users: User[], today: string): KanbanColumn[] {
  const recent = addDays(today, -KANBAN_DONE_DAYS);
  const recentlyDone = (i: WorkItem) => i.status === "done" && (i.completed_at ?? "").slice(0, 10) >= recent;

  if (group === "stato") {
    return STATUS_COLUMNS.map((s) => ({
      key: s,
      title: STATUS_LABEL[s],
      status: s,
      patch: { status: s },
      items: items.filter((i) => i.status === s && (s !== "done" || recentlyDone(i))).sort(s === "done" ? byRecentlyDone : byUrgency),
      done: [],
    }));
  }

  const open = items.filter((i) => !isClosed(i));
  const done = items.filter(recentlyDone);
  const column = (key: string, title: string, test: (i: WorkItem) => boolean, patch: KanbanColumn["patch"], extra = {}) => ({
    key,
    title,
    patch,
    items: open.filter(test).sort(byUrgency),
    done: done.filter(test).sort(byRecentlyDone),
    ...extra,
  });

  if (group === "priorita")
    return PRIORITIES.map((p) => column(p, PRIORITY_LABEL[p], (i) => i.priority === p, { priority: p }, { priority: p }));

  if (group === "scadenza") return DUE_COLUMNS.map((c) => column(c.key, c.title, (i) => dueBucket(i, today) === c.key, null));

  // Responsabile: prima i non assegnati, poi le persone attive in ordine di nome; chi è disattivato compare solo
  // se ha ancora lavori.
  const owners = new Set(items.map((i) => i.owner_id));
  const people = users
    .filter((u) => u.active || owners.has(u.id))
    .sort((a, b) => a.name.localeCompare(b.name, "it"))
    .map((u) =>
      column(`u${u.id}`, u.name, (i) => i.owner_id === u.id, {
        owner_id: u.id,
      }),
    );
  return [column("none", "Non assegnati", (i) => !i.owner_id, { owner_id: null }), ...people];
}

// ------------------------------------------------------------------ gruppi della tabella

/** Raggruppamento della tabella: come il Kanban, più «nessuno» (elenco unico). */
export type ListGroup = KanbanGroup | "nessuno";

export const LIST_GROUPS: { value: ListGroup; label: string }[] = [...KANBAN_GROUPS, { value: "nessuno", label: "Nessuno" }];

export const parseListGroup = (v: string | null): ListGroup => (v === "nessuno" ? "nessuno" : parseKanbanGroup(v));

export interface ListSection {
  key: string;
  title: string;
  status?: Status;
  priority?: Priority;
  due?: ReturnType<typeof dueBucket> | "closed";
  /** Responsabile del gruppo (raggruppamento per responsabile; `null` = non assegnati). */
  owner?: number | null;
  items: WorkItem[];
}

/** Prima ciò che si sta facendo o è fermo, poi ciò che aspetta di partire, in fondo i chiusi. */
const LIST_STATUS_ORDER: Status[] = ["in_progress", "blocked", "waiting", "planned", "inbox", "done", "cancelled"];

/**
 * Divide i lavori (già filtrati e ordinati) in gruppi con un titolo, per la tabella di «Tutti i lavori». L'ordine
 * dentro ogni gruppo resta quello ricevuto; i gruppi vuoti non compaiono.
 */
export function listSections(items: WorkItem[], group: ListGroup, users: User[], today: string): ListSection[] {
  if (group === "nessuno") return [{ key: "all", title: "", items }];
  let out: ListSection[];
  if (group === "stato") {
    out = LIST_STATUS_ORDER.map((s) => ({ key: s, title: STATUS_LABEL[s], status: s, items: items.filter((i) => i.status === s) }));
  } else if (group === "responsabile") {
    const owners = new Set(items.map((i) => i.owner_id ?? null));
    out = [
      { key: "none", title: "Non assegnati", owner: null, items: items.filter((i) => !i.owner_id) },
      ...users
        .filter((u) => owners.has(u.id))
        .sort((a, b) => a.name.localeCompare(b.name, "it"))
        .map((u) => ({ key: `u${u.id}`, title: u.name, owner: u.id, items: items.filter((i) => i.owner_id === u.id) })),
    ];
  } else {
    const open = items.filter((i) => !isClosed(i));
    out =
      group === "priorita"
        ? PRIORITIES.map((p) => ({ key: p, title: PRIORITY_LABEL[p], priority: p, items: open.filter((i) => i.priority === p) }))
        : DUE_COLUMNS.map((c) => ({ key: c.key, title: c.title, due: c.key, items: open.filter((i) => dueBucket(i, today) === c.key) }));
    out.push({ key: "closed", title: "Chiusi", due: "closed", items: items.filter(isClosed) });
  }
  return out.filter((s) => s.items.length > 0);
}
