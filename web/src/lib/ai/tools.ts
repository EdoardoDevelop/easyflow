// Strumenti dell'assistente: leggono e modificano i dati attraverso la copia locale (funzionano anche offline) e,
// quando il server risponde, ticket e Microsoft 365. Le modifiche passano dagli stessi controlli dell'interfaccia.

import type Anthropic from "@anthropic-ai/sdk";
import {
  api,
  type CategoryDef,
  type Customer,
  type Priority,
  type Project,
  type Status,
  type User,
  type WorkItem,
  type WorkItemDetail,
} from "../api";
import { localGet } from "../local/sync";
import { emailsIn, replyAllCc, type DeskTicket } from "../zammad";
import { defaultSignature, withSignature } from "../signature";
import { textToHtml } from "../richtext";
import type { MyDayEntry } from "../local/replica";
import { addDays, todayISO } from "../dates";
import { scheduledToday } from "../myDay";
import { ACTIVE_STATUSES, PRIORITY_LABEL, PRIORITY_RANK, STATUS_LABEL, involves } from "../labels";
import { dueKey, isOverdue } from "../workload";
import type { AiSource } from "./prefs";

type Json = Record<string, unknown>;
type Schema = Anthropic.Beta.BetaTool["input_schema"];

export interface ToolDef {
  name: string;
  description: string;
  input_schema: Schema;
  /** Modifica i dati: in «Solo consigli» non si usa, in «Chiede conferma» aspetta il sì. */
  write?: boolean;
  /** Fonte da cui dipende (se spenta nelle preferenze lo strumento non c'è). */
  source?: AiSource;
  /** Modifiche che chiedono sempre il sì, in ogni modalità (email al cliente, eliminazioni). */
  mustConfirm?: (input: Json) => boolean;
  /** Testo breve per la conferma e per l'elenco delle azioni. */
  describe: (input: Json, ctx: ToolCtx) => string;
  /** Testo della conferma quando servono dati dal server (per esempio i destinatari di un'email). */
  confirmText?: (input: Json, ctx: ToolCtx) => Promise<string>;
  run: (input: Json, ctx: ToolCtx) => Promise<unknown>;
}

export interface ToolCtx {
  me: User;
}

export class ToolError extends Error {}

// ---------------------------------------------------------------- dati

const users = () => localGet<User[]>("/users");
const customers = () => localGet<Customer[]>("/customers");
const projects = () => localGet<Project[]>("/projects");
const categories = () => localGet<CategoryDef[]>("/categories");
const allItems = () => localGet<WorkItem[]>("/work-items?scope=all");

const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim();

function findOne<T extends { id: number; name: string }>(list: T[], q: string, what: string): T {
  const n = norm(q);
  const exact = list.filter((x) => norm(x.name) === n);
  if (exact.length === 1) return exact[0];
  const part = list.filter((x) => norm(x.name).includes(n));
  if (part.length === 1) return part[0];
  if (part.length === 0) throw new ToolError(`${what} «${q}» non trovato`);
  throw new ToolError(
    `${what} «${q}» ambiguo: ${part
      .slice(0, 6)
      .map((x) => x.name)
      .join(", ")}`,
  );
}

function person(q: unknown, me: User): User | null {
  if (q === undefined || q === null || q === "") return null;
  const s = String(q);
  if (["io", "me", "mio", "mia"].includes(norm(s))) return me;
  return findOne(
    users().filter((u) => u.active),
    s,
    "Persona",
  );
}

function compact(i: WorkItem) {
  const L = (id: number | null) => (id ? users().find((u) => u.id === id)?.name : undefined);
  return {
    id: i.id,
    titolo: i.title,
    stato: STATUS_LABEL[i.status],
    priorita: i.priority === "normal" ? undefined : PRIORITY_LABEL[i.priority],
    responsabile: L(i.owner_id),
    collaboratori: i.collaborators?.length ? i.collaborators.map(L).filter(Boolean) : undefined,
    cliente: i.customer_id ? customers().find((c) => c.id === i.customer_id)?.name : undefined,
    progetto: i.project_id ? projects().find((p) => p.id === i.project_id)?.name : undefined,
    inizio: i.start_date ? `${i.start_date}${i.start_time ? ` ${i.start_time}` : ""}` : undefined,
    scadenza: i.due_date ? `${i.due_date}${i.due_time ? ` ${i.due_time}` : ""}` : undefined,
    scaduto: isOverdue(i) || undefined,
    attivita: i.tasks_total ? `${i.tasks_done}/${i.tasks_total}` : undefined,
    host: i.host || undefined,
  };
}

const byUrgency = (a: WorkItem, b: WorkItem) =>
  Number(isOverdue(b)) - Number(isOverdue(a)) ||
  dueKey(a).localeCompare(dueKey(b)) ||
  PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];

// ---------------------------------------------------------------- campi dei lavori

const STATUS_IDS = Object.keys(STATUS_LABEL) as Status[];
const PRIORITY_IDS = Object.keys(PRIORITY_LABEL) as Priority[];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{2}:\d{2}$/;

const itemFields = {
  titolo: { type: "string", description: "Titolo breve" },
  descrizione: { type: "string", description: "Descrizione (Markdown)" },
  stato: {
    type: "string",
    enum: STATUS_IDS,
    description: "inbox = Da fare (senza data), planned = Pianificato, in_progress, waiting, blocked, done, cancelled",
  },
  priorita: { type: "string", enum: PRIORITY_IDS },
  responsabile: { type: "string", description: "Nome della persona, o «io»; stringa vuota per togliere" },
  cliente: { type: "string", description: "Nome del cliente; stringa vuota per togliere" },
  progetto: { type: "string", description: "Nome del progetto; stringa vuota per togliere" },
  inizio: { type: "string", description: "Data di inizio AAAA-MM-GG; vuota per togliere" },
  ora_inizio: { type: "string", description: "HH:MM; vuota = tutto il giorno" },
  scadenza: { type: "string", description: "Data di scadenza AAAA-MM-GG; vuota per togliere" },
  ora_scadenza: { type: "string", description: "HH:MM; vuota = entro la giornata" },
  stima_ore: { type: "number" },
  categoria: { type: "string", description: "Chiave o nome della categoria" },
} as const;

function str(v: unknown, field: string): string {
  if (typeof v !== "string") throw new ToolError(`Il campo «${field}» deve essere un testo`);
  return v.trim();
}

/** Campi dell'assistente → campi di EasyFlow (con nomi già risolti in id). */
function itemBody(input: Json, me: User): Json {
  const b: Json = {};
  const has = (k: string) => input[k] !== undefined && input[k] !== null;
  if (has("titolo")) b.title = str(input.titolo, "titolo");
  if (has("descrizione")) b.description = str(input.descrizione, "descrizione");
  if (has("stato")) {
    if (!STATUS_IDS.includes(input.stato as Status)) throw new ToolError("Stato non valido");
    b.status = input.stato;
  }
  if (has("priorita")) {
    if (!PRIORITY_IDS.includes(input.priorita as Priority)) throw new ToolError("Priorità non valida");
    b.priority = input.priorita;
  }
  if (has("responsabile")) b.owner_id = person(str(input.responsabile, "responsabile"), me)?.id ?? null;
  if (has("cliente")) {
    const c = str(input.cliente, "cliente");
    b.customer_id = c
      ? findOne(
          customers().filter((x) => !x.archived),
          c,
          "Cliente",
        ).id
      : null;
  }
  if (has("progetto")) {
    const p = str(input.progetto, "progetto");
    b.project_id = p ? findOne(projects(), p, "Progetto").id : null;
  }
  for (const [k, field, re] of [
    ["inizio", "start_date", DATE],
    ["scadenza", "due_date", DATE],
    ["ora_inizio", "start_time", TIME],
    ["ora_scadenza", "due_time", TIME],
  ] as const) {
    if (!has(k)) continue;
    const v = str(input[k], k);
    if (v && !re.test(v)) throw new ToolError(`«${k}» non valido: ${re === DATE ? "AAAA-MM-GG" : "HH:MM"}`);
    b[field] = v || null;
  }
  if (has("stima_ore")) {
    if (typeof input.stima_ore !== "number" || input.stima_ore < 0) throw new ToolError("Stima non valida");
    b.estimate_hours = input.stima_ore;
  }
  if (has("categoria")) {
    const q = norm(str(input.categoria, "categoria"));
    const c = categories().find((x) => !x.archived && (norm(x.key) === q || norm(x.name) === q));
    if (!c)
      throw new ToolError(
        `Categoria «${input.categoria}» non trovata: ${categories()
          .filter((x) => !x.archived)
          .map((x) => x.name)
          .join(", ")}`,
      );
    b.category = c.key;
  }
  return b;
}

function needItem(id: unknown): WorkItem {
  const n = typeof id === "number" ? id : Number(id);
  const w = allItems().find((i) => i.id === n);
  if (!w) throw new ToolError(`Lavoro ${id} non trovato`);
  return w;
}

// ---------------------------------------------------------------- Microsoft 365 e ticket (con copia per l'offline)

function cacheGet(key: string): { at: string; data: unknown } | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}
function cacheSet(key: string, data: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify({ at: new Date().toISOString(), data }));
  } catch {
    /* pieno */
  }
}

/** Dal server se risponde; altrimenti l'ultima copia di questo dispositivo, con l'ora a cui risale. */
async function withCache(key: string, load: () => Promise<unknown>) {
  try {
    const data = await load();
    cacheSet(key, data);
    return data;
  } catch (e) {
    const c = cacheGet(key);
    if (c) return { nota: `Dati non aggiornati (${e instanceof Error ? e.message : e}): copia del ${c.at}`, ...((c.data as Json) ?? {}) };
    throw new ToolError(e instanceof Error ? e.message : String(e));
  }
}

async function tickets(me: User, view?: string) {
  const { overviews } = await api.get<{ overviews: { link: string; name: string; count: number }[] }>("/zammad/desk/overviews");
  const want = view
    ? overviews.find((o) => norm(o.name).includes(norm(view)))
    : (overviews.find((o) => /mie|miei|assegnat/i.test(o.name)) ?? overviews[0]);
  const out: Json = { viste: overviews.map((o) => `${o.name}: ${o.count}`) };
  if (want) {
    const { tickets } = await api.get<{
      tickets: {
        id: number;
        number: string;
        title: string;
        customer: string;
        state: string;
        priority: string;
        owner: string;
        updated_at: string;
        escalated: boolean;
        work_item_id: number | null;
      }[];
    }>(`/zammad/desk/overviews/${encodeURIComponent(want.link)}`);
    out.vista = want.name;
    out.ticket = tickets.slice(0, 40).map((t) => ({
      id: t.id,
      numero: t.number,
      titolo: t.title,
      cliente: t.customer,
      stato: t.state,
      priorita: t.priority,
      responsabile: t.owner,
      aggiornato: t.updated_at?.slice(0, 16),
      in_ritardo: t.escalated || undefined,
      lavoro_collegato: t.work_item_id ?? undefined,
    }));
  }
  void me;
  return out;
}

async function ticket(id: unknown): Promise<DeskTicket> {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) throw new ToolError("Id del ticket non valido");
  return api.get<DeskTicket>(`/zammad/desk/tickets/${n}`);
}

/** Destinatari dell'email: chi ha aperto il ticket e, con «rispondi a tutti», chi era nell'ultima email del cliente. */
function recipients(d: DeskTicket, all: boolean) {
  return { to: emailsIn(d.reply_to)[0] ?? d.reply_to.trim(), cc: all ? replyAllCc(d) : [] };
}

function ticketView(d: DeskTicket, messages = 15) {
  const name = (list: { id: number; name: string }[], id: number) => list.find((o) => o.id === id)?.name;
  return {
    id: d.id,
    numero: d.number,
    titolo: d.title,
    cliente: d.customer?.name,
    email_cliente: d.customer?.email || undefined,
    organizzazione: d.org || undefined,
    gruppo: d.group,
    stato: name(d.states, d.state_id),
    priorita: name(d.priorities, d.priority_id),
    responsabile: name(d.owners, d.owner_id),
    in_attesa_fino: d.pending_time || undefined,
    in_ritardo: d.escalated || undefined,
    lavoro_collegato: d.work_item_id ?? undefined,
    ...(messages
      ? {
          rispondi_a: d.reply_to,
          in_copia_con_rispondi_a_tutti: replyAllCc(d),
          stati_possibili: d.states.map((o) => o.name),
          priorita_possibili: d.priorities.map((o) => o.name),
          messaggi: d.articles.slice(-messages).map((a) => ({
            data: a.created_at?.slice(0, 16),
            da: a.from,
            a: a.to || undefined,
            cc: a.cc || undefined,
            tipo: a.kind,
            mittente: a.sender,
            interno: a.internal || undefined,
            testo: a.text.length > 3000 ? `${a.text.slice(0, 3000)}…` : a.text,
          })),
        }
      : {}),
  };
}

// ---------------------------------------------------------------- elenco degli strumenti

const obj = (properties: Json, required: string[] = []): Schema =>
  ({ type: "object", properties, required, additionalProperties: false }) as Schema;

export const TOOLS: ToolDef[] = [
  {
    name: "riepilogo_lavori",
    source: "lavori",
    description:
      "Situazione dei lavori aperti di una persona (predefinita: chi ti parla) o di tutto il team: scaduti, in scadenza oggi e nei prossimi 7 giorni, bloccati/in attesa, Da fare senza data. Da usare per primo per capire la situazione.",
    input_schema: obj({ persona: { type: "string", description: "Nome, «io» (predefinito) o «team»" } }),
    describe: () => "Riepilogo dei lavori",
    run: async (input, { me }) => {
      const today = todayISO();
      const team = typeof input.persona === "string" && norm(input.persona) === "team";
      const who = team ? null : (person(input.persona ?? "io", me) ?? me);
      const open = allItems()
        .filter((i) => ACTIVE_STATUSES.includes(i.status) && (team || involves(i, who!.id)))
        .sort(byUrgency);
      const week = addDays(today, 7);
      const pick = (f: (i: WorkItem) => boolean, n = 30) => open.filter(f).slice(0, n).map(compact);
      return {
        persona: team ? "team" : who!.name,
        oggi: today,
        aperti: open.length,
        scaduti: pick((i) => isOverdue(i)),
        oggi_in_scadenza: pick((i) => !isOverdue(i) && i.due_date === today),
        prossimi_7_giorni: pick((i) => !!i.due_date && i.due_date > today && i.due_date <= week),
        bloccati_o_in_attesa: pick((i) => i.status === "blocked" || i.status === "waiting"),
        in_corso: pick((i) => i.status === "in_progress", 20),
        da_fare_senza_data: pick((i) => !i.due_date && i.status === "inbox", 30),
      };
    },
  },
  {
    name: "cerca_lavori",
    source: "lavori",
    description:
      "Cerca lavori per testo (titolo, descrizione, host, tag) e filtri. Restituisce al massimo 50 risultati, i più urgenti prima.",
    input_schema: obj({
      testo: { type: "string" },
      stato: { type: "string", enum: [...STATUS_IDS, "aperti", "tutti"], description: "Predefinito: aperti" },
      persona: { type: "string", description: "Responsabile o collaboratore (nome o «io»)" },
      cliente: { type: "string" },
      scadenza_entro: { type: "string", description: "AAAA-MM-GG" },
    }),
    describe: () => "Ricerca nei lavori",
    run: async (input, { me }) => {
      const t = typeof input.testo === "string" ? norm(input.testo) : "";
      const st = (input.stato as string) ?? "aperti";
      const who = person(input.persona, me);
      const cust = typeof input.cliente === "string" && input.cliente ? findOne(customers(), input.cliente, "Cliente") : null;
      const until = typeof input.scadenza_entro === "string" ? input.scadenza_entro : null;
      const list = allItems()
        .filter((i) => (st === "tutti" ? true : st === "aperti" ? ACTIVE_STATUSES.includes(i.status) : i.status === st))
        .filter((i) => !who || involves(i, who.id))
        .filter((i) => !cust || i.customer_id === cust.id)
        .filter((i) => !until || (!!i.due_date && i.due_date <= until))
        .filter((i) => !t || norm(`${i.title} ${i.description} ${i.host ?? ""} ${i.tags.join(" ")}`).includes(t))
        .sort(byUrgency);
      return { trovati: list.length, lavori: list.slice(0, 50).map(compact) };
    },
  },
  {
    name: "dettaglio_lavoro",
    source: "lavori",
    description: "Tutto di un lavoro: descrizione, attività, ultimi commenti, ore.",
    input_schema: obj({ id: { type: "integer" } }, ["id"]),
    describe: (i) => `Lettura del lavoro ${i.id}`,
    run: async (input) => {
      const w = await api.get<WorkItemDetail>(`/work-items/${needItem(input.id).id}`);
      return {
        ...compact(w),
        descrizione: w.description.slice(0, 4000),
        tag: w.tags,
        stima_ore: w.estimate_hours,
        ore_registrate: w.actual_hours,
        attivita: w.tasks.map((t) => `${t.done ? "[x]" : "[ ]"} ${t.title}`),
        commenti: w.comments.slice(-8).map((c) => `${c.created_at.slice(0, 16)} ${c.author_name ?? ""}: ${c.body.slice(0, 600)}`),
      };
    },
  },
  {
    name: "elenchi",
    description: "Persone del team (con ruolo), clienti, progetti aperti e categorie: per usare i nomi giusti.",
    input_schema: obj({}),
    describe: () => "Elenchi di persone, clienti e progetti",
    run: async () => ({
      persone: users()
        .filter((u) => u.active)
        .map((u) => ({ nome: u.name, ruolo: u.title || u.role, ore_settimanali: u.capacity_hours })),
      clienti: customers()
        .filter((c) => !c.archived)
        .map((c) => c.name),
      progetti: projects()
        .filter((p) => p.status !== "done")
        .map((p) => ({ nome: p.name, aperti: p.open_items, fine: p.end_date })),
      categorie: categories()
        .filter((c) => !c.archived)
        .map((c) => ({ chiave: c.key, nome: c.name })),
    }),
  },
  {
    name: "la_mia_giornata",
    source: "giornata",
    description:
      "Lavori nella giornata di oggi di chi ti parla: quelli scelti con il sole, quelli nel suo calendario di oggi (entrano da soli) e quelli rimasti dai giorni scorsi.",
    input_schema: obj({}),
    describe: () => "Lettura della giornata",
    run: async (_input, { me }) => {
      const today = todayISO();
      const entries = localGet<MyDayEntry[]>("/my-day");
      const items = allItems();
      const get = (id: number) => items.find((i) => i.id === id);
      const chosen = entries
        .filter((e) => e.day === today)
        .map((e) => get(e.work_item_id))
        .filter((i): i is NonNullable<typeof i> => !!i);
      const calendar = items.filter((i) => !chosen.includes(i) && scheduledToday(i, me.id, today));
      return {
        oggi: chosen.map((i) => compact(i)),
        nel_calendario_di_oggi: calendar.map((i) => compact(i)),
        rimasti: entries
          .filter((e) => e.day < today)
          .map((e) => get(e.work_item_id))
          .filter((i) => i && ACTIVE_STATUSES.includes(i.status))
          .map((i) => compact(i!)),
      };
    },
  },
  {
    name: "ticket_zammad",
    source: "ticket",
    description: "Ticket di Zammad di chi ti parla: conteggi delle viste e i ticket di una vista (predefinita: i propri).",
    input_schema: obj({ vista: { type: "string", description: "Nome (o parte) della vista di Zammad" } }),
    describe: () => "Lettura dei ticket",
    run: async (input, { me }) => withCache(`ef_ai_tickets_${me.id}`, () => tickets(me, input.vista as string | undefined)),
  },
  {
    name: "dettaglio_ticket",
    source: "ticket",
    description:
      "Un ticket di Zammad per intero: cliente, stato, priorità, responsabile, gli ultimi messaggi e gli stati e le priorità possibili.",
    input_schema: obj({ id: { type: "integer", description: "Id del ticket (da ticket_zammad)" } }, ["id"]),
    describe: (i) => `Lettura del ticket ${i.id}`,
    run: async (input) => ticketView(await ticket(input.id)),
  },
  {
    name: "rispondi_ticket",
    write: true,
    source: "ticket",
    description:
      "Scrive in un ticket di Zammad: una nota interna (tipo note), un'email al cliente (tipo email, chiede sempre conferma) o una telefonata (tipo phone). Per l'email il destinatario è chi ha aperto il ticket; con rispondi_a_tutti anche chi era in copia.",
    input_schema: obj(
      {
        id: { type: "integer" },
        tipo: { type: "string", enum: ["note", "email", "phone"] },
        testo: { type: "string" },
        rispondi_a_tutti: { type: "boolean", description: "Solo email: in copia anche chi era nell'ultima email del cliente" },
        pubblica: { type: "boolean", description: "Solo note: visibile anche al cliente" },
        minuti: { type: "number", description: "Tempo da contabilizzare (e, se il ticket ha un lavoro, da registrare come ore)" },
      },
      ["id", "tipo", "testo"],
    ),
    mustConfirm: (i) => i.tipo === "email" || i.pubblica === true,
    describe: (i) =>
      `${i.tipo === "email" ? "Email al cliente" : i.tipo === "phone" ? "Telefonata" : "Nota"} nel ticket ${i.id}: ${String(i.testo).slice(0, 160)}`,
    confirmText: async (i) => {
      const d = await ticket(i.id);
      const head = `Ticket #${d.number} «${d.title}»`;
      if (i.tipo !== "email")
        return `${head}: ${i.tipo === "phone" ? "telefonata" : i.pubblica ? "nota visibile al cliente" : "nota interna"}\n\n${i.testo}`;
      const { to, cc } = recipients(d, i.rispondi_a_tutti === true);
      const sig = await defaultSignature(d);
      return `${head}: Zammad invia subito l'email a ${to}${cc.length ? `, in copia a ${cc.join(", ")}` : ""} (in fondo: ${sig.label}).\n\n${i.testo}`;
    },
    run: async (input) => {
      const d = await ticket(input.id);
      const kind = str(input.tipo, "tipo");
      if (!["note", "email", "phone"].includes(kind)) throw new ToolError("Tipo non valido: note, email o phone");
      const { to, cc } = recipients(d, input.rispondi_a_tutti === true);
      if (kind === "email" && !to) throw new ToolError("Il ticket non ha l'indirizzo del cliente");
      const min = typeof input.minuti === "number" && input.minuti > 0 ? input.minuti : null;
      const text = str(input.testo, "testo");
      // Le email partono con la firma scelta in Impostazioni, come quelle scritte a mano.
      const sig = kind === "email" ? (await defaultSignature(d)).html : "";
      const n = await api.post<DeskTicket>(`/zammad/desk/tickets/${d.id}/articles`, {
        kind,
        text,
        html: sig ? withSignature(textToHtml(text), sig) : "",
        to: kind === "email" ? to : "",
        cc: kind === "email" ? cc.join(", ") : "",
        subject: d.title,
        public: input.pubblica === true,
        time_unit: min,
        log_hours: d.work_item_id && min ? Math.round((min / 60) * 100) / 100 : null,
        files: [],
      });
      return { inviato: true, ticket: n.number, a: kind === "email" ? to : undefined, cc: kind === "email" && cc.length ? cc : undefined };
    },
  },
  {
    name: "aggiorna_ticket",
    write: true,
    source: "ticket",
    description:
      "Cambia stato, priorità o responsabile di un ticket di Zammad (nomi come in dettaglio_ticket). Per gli stati «in attesa» serve in_attesa_fino (AAAA-MM-GG o data e ora).",
    input_schema: obj(
      {
        id: { type: "integer" },
        stato: { type: "string" },
        priorita: { type: "string" },
        responsabile: { type: "string" },
        in_attesa_fino: { type: "string" },
      },
      ["id"],
    ),
    describe: (i) =>
      `Ticket ${i.id}: ${["stato", "priorita", "responsabile", "in_attesa_fino"]
        .filter((k) => i[k] !== undefined)
        .map((k) => `${k} → ${String(i[k])}`)
        .join(", ")}`,
    run: async (input) => {
      const d = await ticket(input.id);
      const pick = (list: { id: number; name: string }[], q: unknown, what: string) =>
        q === undefined || q === null ? undefined : findOne(list, String(q), what).id;
      const body: Json = {
        state_id: pick(d.states, input.stato, "stato"),
        priority_id: pick(d.priorities, input.priorita, "priorità"),
        owner_id: pick(d.owners, input.responsabile, "responsabile"),
      };
      if (typeof input.in_attesa_fino === "string" && input.in_attesa_fino.trim()) {
        const v = input.in_attesa_fino.trim();
        const t = new Date(/^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T09:00:00` : v);
        if (Number.isNaN(t.getTime())) throw new ToolError("Data dell'attesa non valida");
        body.pending_time = t.toISOString();
      }
      for (const k of Object.keys(body)) if (body[k] === undefined) delete body[k];
      if (!Object.keys(body).length) throw new ToolError("Nessun campo da modificare");
      return { aggiornato: ticketView(await api.put<DeskTicket>(`/zammad/desk/tickets/${d.id}`, body), 0) };
    },
  },
  {
    name: "calendario_email_todo",
    description:
      "Da Microsoft 365 di chi ti parla: appuntamenti del calendario (da oggi per N giorni), attività aperte di To Do e, solo se l'amministratore ha attivato la lettura della posta, email non lette recenti. Gli eventi con da_easyflow=true sono lavori di EasyFlow già in calendario.",
    input_schema: obj({ giorni: { type: "integer", description: "1-14, predefinito 1" } }),
    describe: () => "Lettura di calendario, email e To Do",
    run: async (input, { me }) => {
      const days = typeof input.giorni === "number" ? Math.min(14, Math.max(1, Math.round(input.giorni))) : 1;
      return withCache(`ef_ai_m365_${me.id}_${days}`, () => api.get(`/m365/context?days=${days}`));
    },
  },
  {
    name: "crea_lavoro",
    write: true,
    source: "lavori",
    description:
      "Crea un lavoro (o una cosa da fare: stato inbox senza data). Responsabile predefinito: chi ti parla. Usa nomi esatti di persone, clienti e progetti.",
    input_schema: obj({ ...itemFields }, ["titolo"]),
    describe: (i) =>
      `Nuovo lavoro «${i.titolo}»${i.scadenza ? ` entro il ${i.scadenza}` : ""}${i.responsabile ? ` per ${i.responsabile}` : ""}`,
    run: async (input, { me }) => {
      const b = itemBody(input, me);
      if (!b.title) throw new ToolError("Manca il titolo");
      if (b.owner_id === undefined) b.owner_id = me.id;
      if (!b.category)
        b.category =
          (categories().find((c) => c.key === "assistance" && !c.archived) ?? categories().find((c) => !c.archived))?.key ?? "internal";
      if (!b.status) b.status = b.due_date || b.start_date ? "planned" : "inbox";
      const w = await api.post<WorkItem>("/work-items", b);
      return { creato: compact(w) };
    },
  },
  {
    name: "aggiorna_lavoro",
    write: true,
    source: "lavori",
    description: "Modifica un lavoro esistente: solo i campi indicati (stato, priorità, date, responsabile, cliente, titolo, ...).",
    input_schema: obj({ id: { type: "integer" }, ...itemFields }, ["id"]),
    describe: (i) => {
      const w = allItems().find((x) => x.id === Number(i.id));
      const what = Object.keys(i).filter((k) => k !== "id");
      return `Modifica di «${w?.title ?? i.id}»: ${what.map((k) => `${k} → ${String(i[k]) || "nessuno"}`).join(", ")}`;
    },
    run: async (input, { me }) => {
      const w = needItem(input.id);
      const b = itemBody(input, me);
      if (!Object.keys(b).length) throw new ToolError("Nessun campo da modificare");
      const n = await api.patch<WorkItem>(`/work-items/${w.id}`, b);
      return { aggiornato: compact(n) };
    },
  },
  {
    name: "commenta_lavoro",
    write: true,
    source: "lavori",
    description: "Aggiunge un commento a un lavoro (visibile al team).",
    input_schema: obj({ id: { type: "integer" }, testo: { type: "string" } }, ["id", "testo"]),
    describe: (i) => `Commento su «${allItems().find((x) => x.id === Number(i.id))?.title ?? i.id}»: ${String(i.testo).slice(0, 120)}`,
    run: async (input) => {
      const w = needItem(input.id);
      await api.post(`/work-items/${w.id}/comments`, { body: str(input.testo, "testo") });
      return { ok: true };
    },
  },
  {
    name: "imposta_giornata",
    write: true,
    source: "giornata",
    description: "Mette o toglie lavori dalla giornata di oggi di chi ti parla (il sole di «La mia giornata»).",
    input_schema: obj(
      { aggiungi: { type: "array", items: { type: "integer" } }, togli: { type: "array", items: { type: "integer" } } },
      [],
    ),
    describe: (i) => {
      const t = (ids: unknown) => (Array.isArray(ids) ? ids.map((id) => allItems().find((x) => x.id === id)?.title ?? id).join(", ") : "");
      return [i.aggiungi && `Nella giornata: ${t(i.aggiungi)}`, i.togli && `Fuori dalla giornata: ${t(i.togli)}`]
        .filter(Boolean)
        .join(" · ");
    },
    run: async (input) => {
      const today = todayISO();
      const ids = (v: unknown) => (Array.isArray(v) ? v.map((x) => needItem(x).id) : []);
      for (const id of ids(input.aggiungi)) await api.put(`/my-day/${id}`, { day: today });
      for (const id of ids(input.togli)) await api.del(`/my-day/${id}`);
      return { ok: true };
    },
  },
];

/** Strumenti del server che fanno quello che fa già uno di questi (si tiene il nostro, che lavora sulla copia locale). */
const SAME_AS_MINE = new Set(["aggiungi_commento"]);

/** Strumenti per queste preferenze: senza quelli che modificano in «Solo consigli», senza le fonti spente. */
export function toolsFor(mode: string, sources: Record<AiSource, boolean>, readOnly = false, extra: ToolDef[] = []): ToolDef[] {
  const mine = new Set(TOOLS.map((t) => t.name));
  return [...TOOLS, ...extra.filter((t) => !mine.has(t.name) && !SAME_AS_MINE.has(t.name))]
    .filter((t) => !(t.write && (mode === "advise" || readOnly)))
    .filter((t) => !t.source || sources[t.source])
    .filter((t) => t.name !== "calendario_email_todo" || sources.calendario || sources.email || sources.todo);
}

export function apiTools(list: ToolDef[]): Anthropic.Beta.BetaTool[] {
  return list.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema, eager_input_streaming: true }));
}

/** Controllo leggero dell'input (con eager_input_streaming il server non lo valida): tipi dei campi dichiarati. */
export function checkInput(t: ToolDef, input: unknown): string | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return "Input non valido";
  const props = (t.input_schema as { properties?: Record<string, { type?: string }>; required?: string[] }).properties ?? {};
  for (const r of (t.input_schema as { required?: string[] }).required ?? []) if ((input as Json)[r] === undefined) return `Manca «${r}»`;
  for (const [k, v] of Object.entries(input as Json)) {
    const p = props[k];
    if (!p) return `Campo sconosciuto «${k}»`;
    if (v === null) continue;
    const ok =
      p.type === "string"
        ? typeof v === "string"
        : p.type === "integer"
          ? Number.isInteger(v)
          : p.type === "number"
            ? typeof v === "number"
            : p.type === "array"
              ? Array.isArray(v)
              : true;
    if (!ok) return `Tipo non valido per «${k}»`;
  }
  return null;
}
