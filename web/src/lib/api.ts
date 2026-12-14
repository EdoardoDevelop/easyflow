// Tipi e client delle API del server EasyFlow.

import { afterNetworkChange, localGet, localMutate, localMutateMany, net } from "./local/sync";
import type { Recurrence } from "./recurrence";

/** Chiave di una categoria (es. `assistance`): le categorie sono gestibili dalle impostazioni. */
export type Category = string;

export interface CategoryDef {
  id: number;
  key: string;
  name: string;
  color: string;
  position: number;
  archived: boolean;
}
export type Status = "inbox" | "planned" | "in_progress" | "waiting" | "blocked" | "done" | "cancelled";
export type Priority = "urgent" | "high" | "normal" | "low";
export type Role = "admin" | "planner" | "member";
export type ProjectStatus = "planned" | "active" | "on_hold" | "done";

export interface User {
  id: number;
  name: string;
  email: string;
  role: Role;
  title: string;
  capacity_hours: number;
  active: boolean;
  /** Colore scelto (chiave di PERSON_COLORS in labels.ts); vuoto o assente = automatico. */
  color?: string;
  /** Verifica in due passaggi configurata. */
  otp?: boolean;
}

export interface Customer {
  id: number;
  name: string;
  contact: string;
  email: string;
  phone: string;
  notes: string;
  archived: boolean;
}

export interface Project {
  id: number;
  name: string;
  description: string;
  customer_id: number | null;
  owner_id: number | null;
  status: ProjectStatus;
  start_date: string | null;
  end_date: string | null;
  created_at: string;
  open_items: number;
  done_items: number;
  total_items: number;
  estimate_hours: number;
  actual_hours: number;
}

export interface Milestone {
  id: number;
  project_id: number;
  title: string;
  date: string;
  done: boolean;
}

export interface ProjectDetail extends Project {
  milestones: Milestone[];
}

export interface WorkItem {
  id: number;
  title: string;
  description: string;
  category: Category;
  status: Status;
  priority: Priority;
  owner_id: number | null;
  project_id: number | null;
  customer_id: number | null;
  start_date: string | null;
  due_date: string | null;
  /** Ora facoltativa "HH:MM" (senza ora: tutta la giornata). */
  start_time?: string | null;
  due_time?: string | null;
  /** Host o asset coinvolti (nomi, IP, apparati). */
  host?: string | null;
  /** Riferimento a un ticket esterno o indirizzo. */
  external_ref?: string | null;
  /** Regola di ripetizione (lavoro ricorrente), vedi lib/recurrence.ts. */
  recurrence?: Recurrence | null;
  /** Occorrenza da cui il server ha generato questo lavoro. */
  recurrence_prev_id?: number | null;
  estimate_hours: number | null;
  tags: string[];
  created_by: number | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  actual_hours: number;
  tasks_total: number;
  tasks_done: number;
  /** Persone che collaborano oltre al responsabile. */
  collaborators?: number[];
}

export interface Task {
  id: number;
  work_item_id: number;
  title: string;
  assignee_id: number | null;
  done: boolean;
  start_date: string | null;
  duration_days: number | null;
  progress: number;
  predecessor_id: number | null;
  is_milestone: boolean;
  position: number;
}

export interface Comment {
  id: number;
  work_item_id: number;
  author_id: number | null;
  author_name: string | null;
  body: string;
  created_at: string;
}

export interface TimeEntry {
  id: number;
  work_item_id: number;
  task_id: number | null;
  user_id: number;
  date: string;
  hours: number;
  note: string;
  created_at: string;
}

export interface WorkItemDetail extends WorkItem {
  tasks: Task[];
  comments: Comment[];
  time_entries: TimeEntry[];
  collaborators: number[];
}

export interface Activity {
  id: number;
  actor_id: number | null;
  actor_name: string | null;
  work_item_id: number | null;
  work_item_title: string | null;
  project_id: number | null;
  action: string;
  detail: string;
  created_at: string;
}

export type Settings = Record<string, string>;

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Rotte che parlano sempre col server (accesso e account): non vanno mai in coda offline. */
function networkOnly(method: string, path: string) {
  if (["/auth/", "/setup", "/tokens", "/displays", "/push/", "/zammad/", "/m365/", "/server-update"].some((p) => path.startsWith(p)))
    return true;
  return method !== "GET" && /^\/(users|categories)(\/|$|\?)/.test(path);
}

async function mutate<T>(method: "POST" | "PATCH" | "PUT" | "DELETE", path: string, body?: unknown): Promise<T> {
  if (networkOnly(method, path)) {
    const res = await net<T>(method, path, body);
    afterNetworkChange(method, path, res);
    return res;
  }
  return localMutate<T>(method, path, body);
}

/**
 * Le letture arrivano dalla copia locale (funzionano anche offline);
 * le modifiche si applicano subito in locale e vengono sincronizzate con la VPS.
 */
export const api = {
  get: async <T>(path: string) => (networkOnly("GET", path) && path !== "/auth/me" ? net<T>("GET", path) : localGet<T>(path)),
  post: <T>(path: string, body?: unknown) => mutate<T>("POST", path, body ?? {}),
  patch: <T>(path: string, body: unknown) => mutate<T>("PATCH", path, body),
  put: <T>(path: string, body: unknown) => mutate<T>("PUT", path, body),
  del: <T>(path: string) => mutate<T>("DELETE", path),
  /** Più modifiche insieme (solo dati della copia locale, es. lavori): tutte o nessuna. */
  batch: async (ops: { method: "POST" | "PATCH" | "PUT" | "DELETE"; path: string; body?: unknown }[]) => {
    if (ops.some((o) => networkOnly(o.method, o.path))) throw new ApiError(400, "Modifica di gruppo non disponibile per questi dati");
    return localMutateMany(ops);
  },
};

export function qs(params: Record<string, string | number | null | undefined>) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
}
