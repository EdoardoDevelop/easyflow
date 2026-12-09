// Copia locale del database: risponde alle letture come farebbe il server e applica
// subito le modifiche (anche offline), che poi vengono inviate alla VPS.

import {
  ApiError,
  type Activity,
  type CategoryDef,
  type Comment,
  type Customer,
  type Milestone,
  type Project,
  type Settings,
  type Task,
  type TimeEntry,
  type User,
  type WorkItem,
} from "../api";
import { addDays, diffDays } from "../dates";
import { displayConfigError } from "../displayConfig";
import { normalizeRecurrence } from "../recurrence";
import { mentioned } from "../mentions";
import { normalizeZammadUrl, zammadUrlError } from "../zammad";

type Rows<T> = Record<string, T>;

/** Impostazioni proprie di uno schermo in ufficio (solo sui dispositivi collegati come schermo). */
export interface DisplayScreen {
  id: number;
  /** Configurazione propria (JSON); null = quella predefinita del workspace. */
  config: string | null;
  /** Cambia quando un amministratore chiede di ricaricare questo schermo. */
  reload: number;
}

export interface Replica {
  /** Solo per gli schermi in ufficio. */
  display_screen?: DisplayScreen | null;
  cursor: number;
  synced_at: string | null;
  me: User | null;
  users: User[];
  customers: Customer[];
  categories: CategoryDef[];
  settings: Settings;
  projects: Rows<Project>;
  milestones: Rows<Milestone>;
  work_items: Rows<WorkItem>;
  tasks: Rows<Task>;
  comments: Rows<Comment>;
  time_entries: Rows<TimeEntry>;
  activity: Rows<Activity>;
  /** work_item_id → id degli utenti collaboratori */
  collaborators: Rows<number[]>;
  /** «La mia giornata» di chi usa il dispositivo: work_item_id → giorno in cui è stato aggiunto. */
  my_day?: Rows<string>;
  /** Viste salvate di «Tutti i lavori» di chi usa il dispositivo (assenti con i server precedenti alla 0.5.6). */
  saved_views?: SavedView[];
}

export interface SavedView {
  name: string;
  /** Filtri, come nell'indirizzo della pagina (es. `priorita=urgent&responsabile=3`). */
  qs: string;
}

export interface MyDayEntry {
  work_item_id: number;
  day: string;
}

export const TABLES = ["projects", "milestones", "work_items", "tasks", "comments", "time_entries", "activity"] as const;
export type Table = (typeof TABLES)[number];

/** Attività tenute in locale (le più recenti). */
const ACTIVITY_KEEP = 500;

export function emptyReplica(): Replica {
  return {
    cursor: 0,
    synced_at: null,
    me: null,
    users: [],
    customers: [],
    categories: [],
    settings: {},
    projects: {},
    milestones: {},
    work_items: {},
    tasks: {},
    comments: {},
    time_entries: {},
    activity: {},
    collaborators: {},
    my_day: {},
  };
}

// ------------------------------------------------------------------ dati dal server

interface Delta<T> {
  upsert: T[];
  delete: number[];
}

export interface SyncResponse {
  cursor: number;
  full: boolean;
  server_time: string;
  me: User;
  /** Collegato come schermo in ufficio (sola lettura). */
  display?: boolean;
  display_screen?: DisplayScreen | null;
  users: User[];
  customers: Customer[];
  categories: CategoryDef[];
  settings: Settings;
  /** Sempre completo (assente dai server precedenti alla 0.5.4). */
  my_day?: MyDayEntry[];
  /** Sempre completo (assente dai server precedenti alla 0.5.6). */
  saved_views?: SavedView[];
  changes: {
    projects: Delta<Project>;
    milestones: Delta<Milestone>;
    work_items: Delta<WorkItem>;
    tasks: Delta<Task>;
    comments: Delta<Comment>;
    time_entries: Delta<TimeEntry>;
    activity: Delta<Activity>;
    collaborators: { upsert: { work_item_id: number; user_ids: number[] }[]; delete: number[] };
  };
}

/** Applica alla copia confermata quanto ricevuto da `GET /api/sync`. */
export function mergeSync(r: Replica, s: SyncResponse) {
  r.cursor = s.cursor;
  r.synced_at = new Date().toISOString();
  r.me = s.me;
  r.users = s.users;
  r.customers = s.customers;
  r.categories = s.categories ?? [];
  r.settings = s.settings;
  r.display_screen = s.display_screen ?? null;
  for (const t of TABLES) {
    const delta = s.changes[t] as Delta<{ id: number }>;
    const rows: Rows<{ id: number }> = s.full ? {} : (r[t] as Rows<{ id: number }>);
    for (const id of delta.delete) delete rows[id];
    for (const row of delta.upsert) rows[row.id] = row;
    (r as unknown as Record<Table, Rows<unknown>>)[t] = rows;
  }
  if (s.full) r.collaborators = {};
  for (const c of s.changes.collaborators.upsert) {
    if (c.user_ids.length) r.collaborators[c.work_item_id] = c.user_ids;
    else delete r.collaborators[c.work_item_id];
  }
  // Righe rimaste orfane (es. il loro lavoro è stato cancellato mentre si era offline).
  for (const t of ["tasks", "comments", "time_entries"] as const) {
    for (const [id, row] of Object.entries(r[t])) if (!r.work_items[row.work_item_id]) delete r[t][id];
  }
  for (const [id, m] of Object.entries(r.milestones)) if (!r.projects[m.project_id]) delete r.milestones[id];
  for (const id of Object.keys(r.collaborators)) if (!r.work_items[id]) delete r.collaborators[id];
  r.my_day = {};
  for (const e of s.my_day ?? []) if (r.work_items[e.work_item_id]) r.my_day[e.work_item_id] = e.day;
  if (s.saved_views) r.saved_views = s.saved_views;
  const acts = Object.values(r.activity).sort((a, b) => b.id - a.id);
  for (const a of acts.slice(ACTIVITY_KEEP)) delete r.activity[a.id];
}

// ------------------------------------------------------------------ letture

const vals = <T>(rows: Rows<T>) => Object.values(rows);

/** Ordine per id decrescente, con gli elementi appena creati offline (id negativi) in cima. */
function newestFirst(a: { id: number }, b: { id: number }) {
  if (a.id < 0 || b.id < 0) {
    if (a.id < 0 && b.id < 0) return a.id - b.id;
    return a.id < 0 ? -1 : 1;
  }
  return b.id - a.id;
}

function itemStats(r: Replica) {
  const hours = new Map<number, number>();
  const tasks = new Map<number, [number, number]>();
  for (const t of vals(r.time_entries)) hours.set(t.work_item_id, (hours.get(t.work_item_id) ?? 0) + t.hours);
  for (const k of vals(r.tasks)) {
    const c = tasks.get(k.work_item_id) ?? [0, 0];
    c[0]++;
    if (k.done) c[1]++;
    tasks.set(k.work_item_id, c);
  }
  return (w: WorkItem): WorkItem => {
    const [total, done] = tasks.get(w.id) ?? [0, 0];
    return {
      ...w,
      tags: [...(w.tags ?? [])],
      actual_hours: hours.get(w.id) ?? 0,
      tasks_total: total,
      tasks_done: done,
      collaborators: [...(r.collaborators[w.id] ?? [])],
    };
  };
}

function projectView(r: Replica) {
  const items = vals(r.work_items);
  const hoursByItem = new Map<number, number>();
  for (const t of vals(r.time_entries)) hoursByItem.set(t.work_item_id, (hoursByItem.get(t.work_item_id) ?? 0) + t.hours);
  return (p: Project): Project => {
    const mine = items.filter((w) => w.project_id === p.id);
    const live = mine.filter((w) => w.status !== "cancelled");
    return {
      ...p,
      open_items: mine.filter((w) => w.status !== "done" && w.status !== "cancelled").length,
      done_items: mine.filter((w) => w.status === "done").length,
      total_items: live.length,
      estimate_hours: live.reduce((s, w) => s + (w.estimate_hours ?? 0), 0),
      actual_hours: mine.reduce((s, w) => s + (hoursByItem.get(w.id) ?? 0), 0),
    };
  };
}

const userName = (r: Replica, id: number | null) => (id === null ? null : (r.users.find((u) => u.id === id)?.name ?? null));

function commentView(r: Replica, c: Comment): Comment {
  return { ...c, author_name: userName(r, c.author_id) ?? c.author_name };
}

function activityView(r: Replica, a: Activity): Activity {
  const w = a.work_item_id !== null ? r.work_items[a.work_item_id] : undefined;
  return {
    ...a,
    actor_name: userName(r, a.actor_id) ?? a.actor_name,
    work_item_title: w?.title ?? a.work_item_title,
    project_id: a.project_id ?? w?.project_id ?? null,
  };
}

const PROJECT_ORDER: Record<string, number> = { active: 0, planned: 1, on_hold: 2 };

const notFound = () => new ApiError(404, "Elemento non trovato");

/** Risponde a una `GET /api/...` usando solo la copia locale. */
export function query(r: Replica, path: string): unknown {
  const url = new URL(path, "http://locale");
  const p = url.pathname;
  const q = url.searchParams;
  const num = (k: string) => (q.get(k) ? Number(q.get(k)) : undefined);
  let m: RegExpMatchArray | null;

  if (p === "/auth/me") {
    if (!r.me) throw new ApiError(401, "Accesso richiesto");
    return r.me;
  }
  if (p === "/setup") return { needs_setup: false };
  if (p === "/users") return [...r.users].sort((a, b) => Number(b.active) - Number(a.active) || a.id - b.id);
  if (p === "/customers") return [...r.customers].sort((a, b) => a.name.localeCompare(b.name));
  if (p === "/settings") return { ...r.settings };
  if (p === "/display-screen") return r.display_screen ?? null;
  if (p === "/my-day")
    return Object.entries(r.my_day ?? {})
      .filter(([id]) => r.work_items[id])
      .map(([id, day]): MyDayEntry => ({ work_item_id: Number(id), day }))
      .sort((a, b) => a.day.localeCompare(b.day) || a.work_item_id - b.work_item_id);
  if (p === "/views") return (r.saved_views ?? []).map((v) => ({ ...v }));
  if (p === "/categories") return [...(r.categories ?? [])].sort((a, b) => a.position - b.position || a.id - b.id);

  if (p === "/projects") {
    const view = projectView(r);
    return vals(r.projects)
      .map(view)
      .sort((a, b) => (PROJECT_ORDER[a.status] ?? 3) - (PROJECT_ORDER[b.status] ?? 3) || a.name.localeCompare(b.name));
  }
  if ((m = p.match(/^\/projects\/(-?\d+)$/))) {
    const pr = r.projects[m[1]];
    if (!pr) throw notFound();
    const milestones = vals(r.milestones)
      .filter((x) => x.project_id === pr.id)
      .sort((a, b) => a.date.localeCompare(b.date));
    return { ...projectView(r)(pr), milestones };
  }

  if (p === "/work-items") {
    const scope = q.get("scope") ?? "active";
    const project = num("project_id");
    const view = itemStats(r);
    return vals(r.work_items)
      .filter((w) => {
        const closed = w.status === "done" || w.status === "cancelled";
        if (scope === "archive" && !closed) return false;
        if (scope !== "archive" && scope !== "all" && closed) return false;
        return project === undefined || w.project_id === project;
      })
      .sort(newestFirst)
      .map(view);
  }
  if ((m = p.match(/^\/work-items\/(-?\d+)$/))) {
    const w = r.work_items[m[1]];
    if (!w) throw notFound();
    const id = w.id;
    return {
      ...itemStats(r)(w),
      tasks: vals(r.tasks)
        .filter((k) => k.work_item_id === id)
        .sort((a, b) => a.position - b.position || a.id - b.id),
      comments: vals(r.comments)
        .filter((c) => c.work_item_id === id)
        .map((c) => commentView(r, c))
        .sort((a, b) => a.created_at.localeCompare(b.created_at)),
      time_entries: vals(r.time_entries)
        .filter((t) => t.work_item_id === id)
        .sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id),
      collaborators: [...(r.collaborators[id] ?? [])],
    };
  }

  if (p === "/tasks") {
    const project = num("project_id");
    return vals(r.tasks)
      .filter((k) => {
        const w = r.work_items[k.work_item_id];
        return w && w.status !== "cancelled" && (project === undefined || w.project_id === project);
      })
      .sort((a, b) => a.work_item_id - b.work_item_id || a.position - b.position || a.id - b.id);
  }

  if (p === "/time-entries") {
    const user = num("user_id");
    const item = num("work_item_id");
    const from = q.get("from");
    const to = q.get("to");
    return vals(r.time_entries)
      .filter(
        (t) =>
          (user === undefined || t.user_id === user) &&
          (item === undefined || t.work_item_id === item) &&
          (!from || t.date >= from) &&
          (!to || t.date <= to),
      )
      .sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  }

  if (p === "/activity") {
    const limit = Math.min(Math.max(num("limit") ?? 20, 1), 200);
    const project = num("project_id");
    const item = num("work_item_id");
    return vals(r.activity)
      .map((a) => activityView(r, a))
      .filter((a) => (project === undefined || a.project_id === project) && (item === undefined || a.work_item_id === item))
      .sort((a, b) => b.created_at.localeCompare(a.created_at) || newestFirst(a, b))
      .slice(0, limit);
  }

  throw notFound();
}

// ------------------------------------------------------------------ modifiche

export interface ApplyCtx {
  me: User;
  /** Id da dare all'elemento creato (temporaneo negativo, o quello reale restituito dal server). */
  newId: () => number;
  /** Se registrare le voci di cronologia (solo nella vista locale). */
  activityId?: () => number;
  now: string;
}

const bad = (msg: string) => new ApiError(400, msg);
const forbidden = () => new ApiError(403, "Non hai i permessi per questa operazione");

function need<T>(rows: Rows<T>, id: string): T {
  const row = rows[id];
  if (!row) throw notFound();
  return row;
}

function notEmpty(v: unknown, what: string) {
  if (typeof v !== "string" || !v.trim()) throw bad(`Il campo ${what} è obbligatorio`);
}

/**
 * Data di calendario `AAAA-MM-GG` che esiste davvero (niente 31 febbraio, anni bisestili corretti).
 * Stessa regola di `valid_date` nel server: i casi di prova comuni sono in `server/tests/fixtures/validation.json`.
 */
export function isValidDate(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const [y, m, d] = v.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  // Date.UTC tratta gli anni 0–99 come 1900–1999: si corregge per confrontare l'anno vero.
  dt.setUTCFullYear(y);
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** Ora `H:MM`, `HH:MM` o `HH:MM:SS` normalizzata in `HH:MM`; `null` se non valida (stessa regola di `parse_time` nel server). */
export function parseTime(v: string): string | null {
  const m = v.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59 || (m[3] !== undefined && Number(m[3]) > 59)) return null;
  return `${m[1].padStart(2, "0")}:${m[2]}`;
}

function checkDate(v: unknown, what: string) {
  if (v !== null && v !== undefined && !isValidDate(v)) throw bad(`Data di ${what} non valida`);
}
function normTime(v: unknown, what: string): string | null {
  if (v === null || v === undefined || (typeof v === "string" && !v.trim())) return null;
  const t = typeof v === "string" ? parseTime(v.trim()) : null;
  if (!t) throw bad(`Ora di ${what} non valida`);
  return t;
}
/** Testo breve facoltativo: spazi tolti, vuoto = nessuno, al massimo 200 caratteri (come `short_text` nel server). */
function shortText(v: unknown, what: string): string | null {
  const t = typeof v === "string" ? v.trim() : "";
  if (!t) return null;
  if ([...t].length > 200) throw bad(`Il campo ${what} è troppo lungo (max 200 caratteri)`);
  return t;
}

function checkRange(a: string | null, b: string | null) {
  if (a && b && b < a) throw bad("La data di fine è precedente all'inizio");
}

/** Sovrappone al record corrente i campi presenti nella richiesta (come il server). */
function overlay<T extends object>(cur: T, body: unknown): T {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw bad("Il corpo della richiesta deve essere un oggetto JSON");
  const next = { ...cur } as Record<string, unknown>;
  for (const [k, v] of Object.entries(body)) if (k !== "id" && k in next) next[k] = v;
  return next as T;
}

function normTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  return [...new Set(tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean))].sort();
}

function logActivity(r: Replica, ctx: ApplyCtx, a: Pick<Activity, "work_item_id" | "project_id" | "action" | "detail">, actor?: number) {
  if (!ctx.activityId) return;
  const id = ctx.activityId();
  r.activity[id] = { id, actor_id: actor ?? ctx.me.id, actor_name: null, work_item_title: null, created_at: ctx.now, ...a };
}

function validateTask(t: Task) {
  notEmpty(t.title, "titolo attività");
  checkDate(t.start_date, "inizio");
  if (t.duration_days !== null && (t.duration_days < 0 || t.duration_days > 3650)) throw bad("Durata non valida");
  t.progress = Math.min(Math.max(Math.round(Number(t.progress) || 0), 0), 100);
  if (t.done) t.progress = 100;
  else if (t.progress === 100) t.done = true;
  if (t.is_milestone) t.duration_days = 0;
}

/** Fine di un'attività: inizio + durata − 1 (milestone e durata 0 finiscono il giorno d'inizio). Come `task_end` nel server. */
export function taskEnd(start: string, duration: number | null): string {
  return addDays(start, Math.max((duration ?? 1) - 1, 0));
}

/**
 * Controlla il predecessore scelto per un'attività (`taskId` assente per una nuova attività): deve esistere,
 * appartenere allo stesso lavoro o allo stesso progetto e non creare un ciclo. Come `check_predecessor` nel server.
 */
function checkPredecessor(r: Replica, taskId: number | null, itemId: number, pred: number | null) {
  if (pred === null || pred === undefined) return;
  if (pred === taskId) throw bad("Un'attività non può precedere sé stessa");
  const p = r.tasks[pred];
  if (!p) throw bad("Il predecessore indicato non esiste");
  if (p.work_item_id !== itemId) {
    const project = r.work_items[itemId]?.project_id ?? null;
    if (project === null || project !== (r.work_items[p.work_item_id]?.project_id ?? null)) {
      throw bad("Il predecessore deve essere un'attività dello stesso lavoro o dello stesso progetto");
    }
  }
  if (taskId === null) return;
  let cur: number | null = pred;
  for (let steps = 0; cur !== null && steps <= 10_000; steps++) {
    if (cur === taskId) throw bad("Dipendenza circolare: questa attività verrebbe a precedere sé stessa");
    cur = r.tasks[cur]?.predecessor_id ?? null;
  }
}

/**
 * Quando la fine di un'attività si sposta di `delta` giorni, le attività che la seguono (non completate e con una
 * data d'inizio) si spostano dello stesso numero di giorni; se così inizierebbero prima della fine del predecessore,
 * partono il giorno dopo. Lo spostamento si propaga a catena. Come `reschedule` nel server.
 */
export function reschedule(r: Replica, id: number, delta: number) {
  const stack: [number, number][] = [[id, delta]];
  const seen = new Set([id]);
  while (stack.length) {
    const [pred, d] = stack.pop()!;
    const p = r.tasks[pred];
    if (!p?.start_date) continue;
    const predEnd = taskEnd(p.start_date, p.duration_days);
    const next = vals(r.tasks)
      .filter((k) => k.predecessor_id === pred && !k.done && k.start_date)
      .sort((a, b) => a.id - b.id);
    for (const k of next) {
      if (seen.has(k.id)) continue;
      seen.add(k.id);
      const moved = addDays(k.start_date!, d);
      const min = addDays(predEnd, 1);
      const start = moved < min ? min : moved;
      const shift = diffDays(start, k.start_date!);
      if (shift !== 0) {
        r.tasks[k.id] = { ...k, start_date: start };
        stack.push([k.id, shift]);
      }
    }
  }
}

function validateTime(t: TimeEntry, me: User) {
  checkDate(t.date, "data");
  if (!(t.hours > 0 && t.hours <= 24)) throw bad("Le ore devono essere tra 0 e 24");
  if (t.user_id !== me.id && me.role === "member") throw forbidden();
}

const CLOSED = new Set(["done", "cancelled"]);

function cleanCustomer(r: Replica, c: Customer): Customer {
  const out = { ...c };
  for (const k of ["name", "contact", "email", "phone", "notes"] as const) out[k] = String(out[k] ?? "").trim();
  out.archived = !!out.archived;
  notEmpty(out.name, "nome cliente");
  if (out.email && !out.email.includes("@")) throw bad("Email del cliente non valida");
  const dup = r.customers.some((x) => x.id !== out.id && x.name.toLowerCase() === out.name.toLowerCase());
  if (dup) throw new ApiError(409, `Esiste già un cliente «${out.name}»`);
  return out;
}

function deleteItemCascade(r: Replica, id: number) {
  delete r.work_items[id];
  delete r.collaborators[id];
  if (r.my_day) delete r.my_day[id];
  for (const t of ["tasks", "comments", "time_entries"] as const) {
    for (const [k, row] of Object.entries(r[t])) if (row.work_item_id === id) delete r[t][k];
  }
  for (const [k, a] of Object.entries(r.activity)) if (a.work_item_id === id) delete r.activity[k];
}

/**
 * Applica una modifica (`POST`/`PATCH`/`PUT`/`DELETE` su `/api/...`) alla copia locale
 * e restituisce la stessa risposta che darebbe il server.
 */
export function apply(r: Replica, method: string, path: string, body: unknown, ctx: ApplyCtx): unknown {
  const p = path.split("?")[0];
  const me = ctx.me;
  const b = (body ?? {}) as Record<string, unknown>;
  let m: RegExpMatchArray | null;

  // ---- clienti
  if (method === "POST" && p === "/customers") {
    const c = cleanCustomer(
      r,
      overlay({ id: ctx.newId(), name: "", contact: "", email: "", phone: "", notes: "", archived: false } as Customer, b),
    );
    c.archived = false;
    r.customers = [...r.customers, c];
    return c;
  }
  if ((m = p.match(/^\/customers\/(-?\d+)$/))) {
    const cur = r.customers.find((c) => c.id === Number(m![1]));
    if (!cur) throw notFound();
    if (method === "PATCH") {
      const c = cleanCustomer(r, overlay(cur, b));
      r.customers = r.customers.map((x) => (x.id === c.id ? c : x));
      return c;
    }
    if (method === "DELETE") {
      if (me.role === "member") throw forbidden();
      const items = vals(r.work_items).filter((w) => w.customer_id === cur.id).length;
      const projects = vals(r.projects).filter((x) => x.customer_id === cur.id).length;
      if (items + projects > 0)
        throw new ApiError(409, `«${cur.name}» ha ${items} lavori e ${projects} progetti: archivialo invece di eliminarlo`);
      r.customers = r.customers.filter((x) => x.id !== cur.id);
      return { ok: true };
    }
  }

  // ---- progetti
  if (method === "POST" && p === "/projects") {
    const pr: Project = overlay(
      {
        id: ctx.newId(),
        name: "",
        description: "",
        customer_id: null,
        owner_id: null,
        status: "planned",
        start_date: null,
        end_date: null,
        created_at: ctx.now,
        open_items: 0,
        done_items: 0,
        total_items: 0,
        estimate_hours: 0,
        actual_hours: 0,
      } as Project,
      b,
    );
    notEmpty(pr.name, "nome progetto");
    checkDate(pr.start_date, "inizio");
    checkDate(pr.end_date, "fine");
    checkRange(pr.start_date, pr.end_date);
    pr.name = pr.name.trim();
    pr.description = (pr.description ?? "").trim();
    r.projects[pr.id] = pr;
    logActivity(r, ctx, { work_item_id: null, project_id: pr.id, action: "project_created", detail: "" });
    return projectView(r)(pr);
  }
  if ((m = p.match(/^\/projects\/(-?\d+)$/))) {
    const cur = need(r.projects, m[1]);
    if (method === "PATCH") {
      const pr = overlay(cur, b);
      notEmpty(pr.name, "nome progetto");
      checkDate(pr.start_date, "inizio");
      checkDate(pr.end_date, "fine");
      checkRange(pr.start_date, pr.end_date);
      pr.name = pr.name.trim();
      r.projects[pr.id] = pr;
      if (pr.status !== cur.status)
        logActivity(r, ctx, { work_item_id: null, project_id: pr.id, action: "project_status", detail: pr.status });
      return projectView(r)(pr);
    }
    if (method === "DELETE") {
      if (me.role === "member") throw forbidden();
      delete r.projects[cur.id];
      for (const [k, ms] of Object.entries(r.milestones)) if (ms.project_id === cur.id) delete r.milestones[k];
      for (const w of vals(r.work_items)) if (w.project_id === cur.id) r.work_items[w.id] = { ...w, project_id: null };
      for (const [k, a] of Object.entries(r.activity)) if (a.project_id === cur.id) delete r.activity[k];
      return { ok: true };
    }
  }
  if (method === "POST" && (m = p.match(/^\/projects\/(-?\d+)\/milestones$/))) {
    const pr = need(r.projects, m[1]);
    notEmpty(b.title, "titolo");
    checkDate(b.date ?? "", "data");
    const ms: Milestone = { id: ctx.newId(), project_id: pr.id, title: String(b.title).trim(), date: String(b.date), done: !!b.done };
    r.milestones[ms.id] = ms;
    return ms;
  }
  if ((m = p.match(/^\/milestones\/(-?\d+)$/))) {
    if (method === "DELETE") {
      delete r.milestones[m[1]];
      return { ok: true };
    }
    if (method === "PATCH") {
      const ms = overlay(need(r.milestones, m[1]), b);
      notEmpty(ms.title, "titolo");
      checkDate(ms.date ?? "", "data");
      r.milestones[ms.id] = ms;
      return ms;
    }
  }

  // ---- lavori
  if (method === "POST" && p === "/work-items") {
    const w: WorkItem = overlay(
      {
        id: ctx.newId(),
        title: "",
        description: "",
        category: "internal",
        status: "inbox",
        priority: "normal",
        owner_id: null,
        project_id: null,
        customer_id: null,
        start_date: null,
        due_date: null,
        start_time: null,
        due_time: null,
        host: null,
        external_ref: null,
        estimate_hours: null,
        tags: [],
        recurrence: null,
        recurrence_prev_id: null,
        created_by: me.id,
        created_at: ctx.now,
        updated_at: ctx.now,
        completed_at: null,
        actual_hours: 0,
        tasks_total: 0,
        tasks_done: 0,
      } as WorkItem,
      b,
    );
    validateItem(w, r);
    w.created_by = me.id;
    w.recurrence_prev_id = null; // lo imposta solo il server quando genera un'occorrenza
    if (w.customer_id === null && w.project_id !== null) w.customer_id = r.projects[w.project_id]?.customer_id ?? null;
    w.completed_at = CLOSED.has(w.status) ? ctx.now : null;
    r.work_items[w.id] = w;
    logActivity(r, ctx, { work_item_id: w.id, project_id: w.project_id, action: "created", detail: w.status });
    return itemStats(r)(w);
  }
  if ((m = p.match(/^\/work-items\/(-?\d+)$/))) {
    const cur = need(r.work_items, m[1]);
    if (method === "PATCH") {
      // Le righe scaricate prima dell'aggiornamento non hanno ancora i campi nuovi.
      const w = overlay(
        { start_time: null, due_time: null, host: null, external_ref: null, recurrence: null, recurrence_prev_id: null, ...cur },
        b,
      );
      validateItem(w, r);
      // La prossima occorrenza di un lavoro ricorrente la crea solo il server (arriva con la sincronizzazione).
      w.recurrence_prev_id = cur.recurrence_prev_id ?? null;
      if (w.project_id !== cur.project_id && w.project_id !== null && w.customer_id === null)
        w.customer_id = r.projects[w.project_id]?.customer_id ?? null;
      w.completed_at = CLOSED.has(w.status) ? (cur.completed_at ?? ctx.now) : null;
      w.updated_at = ctx.now;
      r.work_items[w.id] = w;
      if (w.owner_id !== cur.owner_id && w.owner_id !== null && r.collaborators[w.id]) {
        // Il nuovo responsabile non resta anche tra i collaboratori.
        const rest = r.collaborators[w.id].filter((u) => u !== w.owner_id);
        if (rest.length) r.collaborators[w.id] = rest;
        else delete r.collaborators[w.id];
      }
      const base = { work_item_id: w.id, project_id: w.project_id };
      if (w.status !== cur.status) logActivity(r, ctx, { ...base, action: "status", detail: w.status });
      else if (w.owner_id !== cur.owner_id)
        logActivity(r, ctx, { ...base, action: "assigned", detail: w.owner_id ? String(w.owner_id) : "" });
      else logActivity(r, ctx, { ...base, action: "updated", detail: "" });
      return itemStats(r)(w);
    }
    if (method === "DELETE") {
      if (me.role === "member" && cur.created_by !== me.id) throw forbidden();
      deleteItemCascade(r, cur.id);
      return { ok: true };
    }
  }
  if (method === "POST" && (m = p.match(/^\/work-items\/(-?\d+)\/tasks$/))) {
    const w = need(r.work_items, m[1]);
    const siblings = vals(r.tasks).filter((k) => k.work_item_id === w.id);
    const t: Task = overlay(
      {
        id: ctx.newId(),
        work_item_id: w.id,
        title: "",
        assignee_id: null,
        done: false,
        start_date: null,
        duration_days: null,
        progress: 0,
        predecessor_id: null,
        is_milestone: false,
        position: siblings.reduce((mx, k) => Math.max(mx, k.position), 0) + 1,
      } as Task,
      b,
    );
    t.work_item_id = w.id;
    validateTask(t);
    checkPredecessor(r, null, w.id, t.predecessor_id);
    t.title = t.title.trim();
    r.tasks[t.id] = t;
    return t;
  }
  if (method === "POST" && (m = p.match(/^\/work-items\/(-?\d+)\/comments$/))) {
    const w = need(r.work_items, m[1]);
    notEmpty(b.body, "commento");
    const c: Comment = {
      id: ctx.newId(),
      work_item_id: w.id,
      author_id: me.id,
      author_name: me.name,
      body: String(b.body).trim(),
      created_at: ctx.now,
    };
    r.comments[c.id] = c;
    logActivity(r, ctx, { work_item_id: w.id, project_id: w.project_id, action: "commented", detail: "" });
    // Come il server: chi è menzionato («@Nome») riceve un avviso.
    for (const who of mentioned(
      c.body,
      r.users.filter((u) => u.active),
    ))
      if (who !== me.id) logActivity(r, ctx, { work_item_id: w.id, project_id: w.project_id, action: "mentioned", detail: String(who) });
    return c;
  }
  // ---- la mia giornata (personale)
  // ---- viste salvate (personali): l'elenco intero sostituisce quello di prima
  if (method === "PUT" && p === "/views") {
    r.saved_views = cleanViews(body);
    return r.saved_views.map((v) => ({ ...v }));
  }
  if ((m = p.match(/^\/my-day\/(-?\d+)$/))) {
    const id = Number(m[1]);
    r.my_day ??= {};
    if (method === "PUT") {
      need(r.work_items, String(id));
      if (!isValidDate(b.day)) throw bad("data non valida");
      r.my_day[id] = b.day as string;
      return { work_item_id: id, day: b.day };
    }
    if (method === "DELETE") {
      delete r.my_day[id];
      return { ok: true };
    }
  }

  if (method === "PUT" && (m = p.match(/^\/work-items\/(-?\d+)\/collaborators$/))) {
    const w = need(r.work_items, m[1]);
    const known = new Set(r.users.map((u) => u.id));
    const ids = Array.isArray(body)
      ? [...new Set(body.map(Number))].filter((u) => known.has(u) && u !== w.owner_id).sort((a, b) => a - b)
      : [];
    if (ids.length) r.collaborators[w.id] = ids;
    else delete r.collaborators[w.id];
    return ids;
  }

  // ---- attività (sotto-compiti)
  if ((m = p.match(/^\/tasks\/(-?\d+)$/))) {
    const cur = need(r.tasks, m[1]);
    if (method === "PATCH") {
      const patch = { ...b };
      if (typeof patch.done === "boolean" && patch.progress === undefined) patch.progress = patch.done ? 100 : 0;
      const t = overlay(cur, patch);
      validateTask(t);
      // Il predecessore si controlla quando cambia (i dati già salvati restano modificabili).
      if (t.predecessor_id !== cur.predecessor_id) checkPredecessor(r, t.id, t.work_item_id, t.predecessor_id);
      t.title = t.title.trim();
      r.tasks[t.id] = t;
      if (cur.start_date && t.start_date) {
        const delta = diffDays(taskEnd(t.start_date, t.duration_days), taskEnd(cur.start_date, cur.duration_days));
        if (delta !== 0) reschedule(r, t.id, delta);
      }
      return t;
    }
    if (method === "DELETE") {
      delete r.tasks[cur.id];
      for (const k of vals(r.tasks)) if (k.predecessor_id === cur.id) r.tasks[k.id] = { ...k, predecessor_id: null };
      for (const t of vals(r.time_entries)) if (t.task_id === cur.id) r.time_entries[t.id] = { ...t, task_id: null };
      return { ok: true };
    }
  }

  // ---- ore
  if (method === "POST" && p === "/time-entries") {
    const t: TimeEntry = overlay(
      { id: ctx.newId(), work_item_id: 0, task_id: null, user_id: me.id, date: "", hours: 0, note: "", created_at: ctx.now } as TimeEntry,
      b,
    );
    t.user_id = (b.user_id as number | null | undefined) ?? me.id;
    t.hours = Number(t.hours);
    validateTime(t, me);
    const w = need(r.work_items, String(t.work_item_id));
    t.note = (t.note ?? "").trim();
    r.time_entries[t.id] = t;
    logActivity(r, ctx, { work_item_id: w.id, project_id: w.project_id, action: "logged", detail: String(t.hours) }, t.user_id);
    return t;
  }
  if ((m = p.match(/^\/time-entries\/(-?\d+)$/))) {
    const cur = need(r.time_entries, m[1]);
    if (cur.user_id !== me.id && me.role === "member") throw forbidden();
    if (method === "PATCH") {
      const t = overlay(cur, b);
      t.hours = Number(t.hours);
      if (t.user_id === null) t.user_id = me.id;
      validateTime(t, me);
      t.note = (t.note ?? "").trim();
      r.time_entries[t.id] = t;
      return t;
    }
    if (method === "DELETE") {
      delete r.time_entries[cur.id];
      return { ok: true };
    }
  }

  // ---- impostazioni
  if (method === "PUT" && p === "/settings") {
    if (me.role !== "admin") throw forbidden();
    const next = { ...r.settings };
    for (const [k, v] of Object.entries(b)) {
      // Stesse chiavi e stesso controllo del server (SETTING_KEYS e check_display_config in api.rs).
      if (!SETTING_KEYS.includes(k)) throw bad(`Valore non valido per impostazione: ${k}`);
      let value = String(v).trim();
      const err = k === "display_config" ? displayConfigError(value) : k === "zammad_url" ? zammadUrlError(value) : null;
      if (err) throw bad(err);
      if (k === "zammad_url") value = normalizeZammadUrl(value);
      next[k] = value;
    }
    r.settings = next;
    return { ...next };
  }

  throw new ApiError(400, "Operazione non disponibile offline");
}

/** Stessa regola di `clean_views` nel server: al massimo 50, nomi non vuoti, senza doppioni, lunghezze limitate. */
export function cleanViews(body: unknown): SavedView[] {
  if (!Array.isArray(body)) throw bad("Elenco di viste non valido");
  if (body.length > 50) throw bad("Al massimo 50 viste salvate");
  const seen = new Set<string>();
  return body.map((v) => {
    const name = String((v as SavedView)?.name ?? "").trim();
    const qs = String((v as SavedView)?.qs ?? "");
    if (!name) throw bad("Il nome della vista è obbligatorio");
    if ([...name].length > 60 || [...qs].length > 1000) throw bad("Nome o filtri della vista troppo lunghi");
    if (seen.has(name.toLowerCase())) throw bad(`Esiste già una vista «${name}»`);
    seen.add(name.toLowerCase());
    return { name, qs };
  });
}

const SETTING_KEYS = ["team_name", "weekly_capacity", "billable_flag", "timesheet_approval", "display_config", "zammad_url", "zammad_group"];
const STATUSES = ["inbox", "planned", "in_progress", "waiting", "blocked", "done", "cancelled"];
const PRIORITIES = ["urgent", "high", "normal", "low"];

function validateItem(w: WorkItem, r: Replica) {
  notEmpty(w.title, "titolo");
  const cats = r.categories ?? [];
  if (cats.length && !cats.some((c) => c.key === w.category)) throw bad("Categoria non valida");
  if (!STATUSES.includes(w.status)) throw bad("Stato non valido");
  if (!PRIORITIES.includes(w.priority)) throw bad("Priorità non valida");
  checkDate(w.start_date, "inizio");
  checkDate(w.due_date, "scadenza");
  checkRange(w.start_date, w.due_date);
  // Come il server: l'ora vale solo con la sua data.
  w.start_time = w.start_date ? normTime(w.start_time, "inizio") : null;
  w.due_time = w.due_date ? normTime(w.due_time, "scadenza") : null;
  if (w.start_date && w.start_date === w.due_date && w.start_time && w.due_time && w.due_time < w.start_time)
    throw bad("L'ora di scadenza non può precedere quella di inizio");
  if (w.estimate_hours !== null && (w.estimate_hours < 0 || w.estimate_hours > 10000)) throw bad("Stima ore non valida");
  w.host = shortText(w.host, "host / asset");
  w.external_ref = shortText(w.external_ref, "riferimento esterno");
  w.recurrence = normalizeRecurrence(w.recurrence, w.due_date ?? w.start_date);
  w.title = w.title.trim();
  w.description = (w.description ?? "").trim();
  w.tags = normTags(w.tags);
}
