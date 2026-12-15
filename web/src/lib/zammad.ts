// Collegamento con Zammad: tipi delle risposte del server (server/src/zammad.rs) e controllo dell'indirizzo.
// Tutto passa dal server (rotte /zammad/…, solo in rete): il token personale salvato lì non arriva mai al browser.
// A server spento le stesse rotte si possono fare direttamente da questo dispositivo, con un token scritto qui
// (zammadDirect.ts).

export interface ZammadStatus {
  url: string | null;
  connected: boolean;
  name: string | null;
  since: string | null;
}

export interface ZammadTicket {
  id: number;
  number: string;
  title: string;
  state: string;
  priority: string;
  org_id: number | null;
  org_name: string;
  customer: string;
  updated_at: string;
  /** Lavoro di EasyFlow già collegato al ticket. */
  work_item_id?: number;
}

export interface ZammadLink {
  ticket_id: number;
  number: string;
  title: string;
  state: string;
  closed: boolean;
  error: string | null;
  checked_at: string | null;
  url: string | null;
}

export interface NeedsCustomer {
  org_id: number;
  org_name: string;
  suggestions: { id: number; name: string }[];
}

export type ImportResult =
  { item_id: number; existing: boolean; needs_customer?: undefined } | { needs_customer: NeedsCustomer; item_id?: undefined };

export interface ZammadContact {
  id: number;
  name: string;
  email: string;
  org_name: string;
}

/** Stato del ticket in italiano (gli stati standard di Zammad; gli altri restano come sono). */
export function stateLabel(s: string): string {
  const map: Record<string, string> = {
    new: "Nuovo",
    open: "Aperto",
    "pending reminder": "In attesa (promemoria)",
    "pending close": "In chiusura",
    closed: "Chiuso",
    merged: "Unito",
    removed: "Rimosso",
  };
  return map[s.toLowerCase()] ?? s;
}

/** Stesso controllo del server (`check_url` in zammad.rs): null se va bene. */
export function zammadUrlError(raw: string): string | null {
  const v = raw.trim();
  if (!v) return null;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return "Indirizzo di Zammad non valido (es. https://supporto.azienda.it)";
  }
  const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
  if (!(u.protocol === "https:" || (u.protocol === "http:" && local))) return "L'indirizzo di Zammad deve iniziare con https://";
  if (u.search || u.hash || u.username) return "Indirizzo di Zammad non valido: solo l'indirizzo del sito, senza altro";
  return null;
}

/** Indirizzo come lo salva il server: senza barra finale. */
export function normalizeZammadUrl(raw: string): string {
  const v = raw.trim();
  if (!v) return "";
  return new URL(v).href.replace(/\/+$/, "");
}

// ---------------------------------------------------------------- ticket nel programma (server/src/zammad_desk.rs)

export interface DeskOpt {
  id: number;
  name: string;
  /** Solo per gli stati: new, open, pending, closed, hidden. */
  kind?: string;
}

export interface DeskOverview {
  link: string;
  name: string;
  count: number;
}

export interface DeskRow {
  id: number;
  number: string;
  title: string;
  who: string;
  customer: string;
  state: string;
  kind: string;
  priority: string;
  priority_id: number;
  owner: string;
  owner_id: number;
  group: string;
  created_at: string;
  updated_at: string;
  articles: number;
  escalated: boolean;
  work_item_id: number | null;
}

export interface DeskAttachment {
  id: number;
  name: string;
  size: number;
  mime: string;
  inline: boolean;
}

export interface DeskArticle {
  id: number;
  from: string;
  to: string;
  cc: string;
  sender: "Customer" | "Agent" | "System" | string;
  kind: string;
  internal: boolean;
  created_at: string;
  subject: string;
  text: string;
  attachments: DeskAttachment[];
  time_unit: number | null;
}

export interface DeskTicket {
  id: number;
  number: string;
  title: string;
  url: string;
  customer: { id: number; name: string; email: string; phone: string };
  org_id: number | null;
  org: string;
  group_id: number;
  group: string;
  state_id: number;
  kind: string;
  priority_id: number;
  owner_id: number;
  pending_time: string;
  created_at: string;
  updated_at: string;
  escalation_at: string;
  escalated: boolean;
  time_unit: number;
  tags: string[];
  states: DeskOpt[];
  priorities: DeskOpt[];
  owners: DeskOpt[];
  groups: DeskOpt[];
  articles: DeskArticle[];
  me: number;
  reply_to: string;
  /** Indirizzi email di Zammad (le caselle dell'assistenza): «Rispondi a tutti» non li mette in copia. */
  own_addresses?: string[];
  work_item_id: number | null;
}

export interface DeskHistoryLine {
  at: string;
  who: string;
  what: string;
}

export interface TextModule {
  id: number;
  name: string;
  keywords: string;
  text: string;
}

/** Colori dello stato secondo il suo tipo (new/open/pending/closed). */
export const KIND_TONE: Record<string, string> = {
  new: "bg-info-bg text-info-text",
  open: "bg-primary/10 text-primary",
  pending: "bg-warning-bg text-warning-text",
  closed: "bg-subtle text-subtle-fg",
  hidden: "bg-subtle text-subtle-fg",
};

/** Priorità di Zammad ("1 low", "2 normal", "3 high") come priorità di EasyFlow. */
export function deskPriority(name: string): "low" | "normal" | "high" | "urgent" {
  const n = name.toLowerCase();
  if (/urgent|urgente|4/.test(n)) return "urgent";
  if (/high|alta|3/.test(n)) return "high";
  if (/low|bassa|1/.test(n)) return "low";
  return "normal";
}

/** Etichetta della priorità senza il numero davanti ("2 normal" → "Normale"). */
export function priorityLabel(name: string): string {
  const map: Record<string, string> = { low: "Bassa", normal: "Normale", high: "Alta", urgent: "Urgente" };
  const bare = name.replace(/^\d+\s*/, "");
  return map[bare.toLowerCase()] ?? bare;
}

/** Titoli delle viste standard di Zammad in italiano (le viste create dagli utenti restano come sono). */
export function overviewLabel(o: DeskOverview): string {
  const map: Record<string, string> = {
    my_assigned: "Assegnati a me",
    all_unassigned: "Non assegnati",
    my_pending_reached: "I miei promemoria scaduti",
    my_subscribed_tickets: "Che seguo",
    all_open: "Tutti aperti",
    all_pending_reached: "Promemoria scaduti",
    all_escalated: "In ritardo (SLA)",
    my_replacement_tickets: "Che sostituisco",
  };
  return map[o.link] ?? o.name;
}

/** Il contenuto di un file come base64 (senza il prefisso "data:"). */
export function fileBase64(f: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ""));
    r.onerror = () => reject(new Error(`«${f.name}» non leggibile`));
    r.readAsDataURL(f);
  });
}

/** Le parole di un titolo che servono a cercare ticket simili (le più lunghe che dicono qualcosa). */
export function keywords(title: string, max = 2): string[] {
  const generic = new Set(
    "problema problemi richiesta assistenza supporto urgente ticket info informazioni aiuto della delle dello degli nella nelle sulla dalla come dopo prima sono questo questa quando anche ancora funziona riesco please issue request help with from".split(
      " ",
    ),
  );
  const words = title
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 4 && !generic.has(w) && !/^\d+$/.test(w));
  return [...new Set(words)].sort((a, b) => b.length - a.length).slice(0, max);
}

/** Gli indirizzi email (solo `nome@dominio`, minuscoli) contenuti in un elenco come «Mario <mario@x.it>, b@y.it». */
export function emailsIn(list: string): string[] {
  return [...list.matchAll(/[^\s<>,;"'()]+@[^\s<>,;"'()]+\.[^\s<>,;"'()]+/g)].map((m) => m[0].toLowerCase());
}

/**
 * «Rispondi a tutti»: chi era nell'ultima email del cliente (A e Cc), tolti il destinatario principale, le caselle
 * dell'assistenza e gli indirizzi da cui hanno scritto gli agenti.
 */
export function replyAllCc(t: Pick<DeskTicket, "articles" | "reply_to" | "own_addresses">): string[] {
  const last = [...t.articles].reverse().find((a) => a.sender === "Customer" && !a.internal && a.kind === "email");
  if (!last) return [];
  const skip = new Set([
    ...emailsIn(t.reply_to),
    ...(t.own_addresses ?? []).map((a) => a.toLowerCase()),
    ...t.articles.filter((a) => a.sender === "Agent").flatMap((a) => emailsIn(a.from)),
  ]);
  const out: string[] = [];
  for (const a of [...emailsIn(last.from), ...emailsIn(last.to), ...emailsIn(last.cc)]) if (!skip.has(a) && !out.includes(a)) out.push(a);
  return out;
}
