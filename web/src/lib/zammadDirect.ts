// Ticket di Zammad anche a server EasyFlow spento.
//
// Di solito ogni richiesta `/zammad/…` passa dal server (server/src/zammad.rs e zammad_desk.rs), che usa il token
// personale salvato cifrato. Se il server non risponde (errore di rete in `net()` di local/sync.ts) e su questo
// dispositivo è stato attivato l'accesso diretto, la stessa richiesta si fa qui, direttamente all'API di Zammad, e
// restituisce le stesse forme JSON del server: la pagina Ticket non se ne accorge.
//
// - Il token è uno solo, quello collegato sul server: l'app desktop ne tiene una copia (localStorage `ef_zammad_direct`),
//   presa da `GET /zammad/token` e rinnovata a ogni risposta di `/zammad/status` (`followServer`). Cambiato o
//   scollegato sul server, la copia cambia o sparisce; all'uscita dall'account viene cancellata. Nel browser nessuna
//   copia: da lì Zammad non risponde comunque (vedi sotto).
// - Zammad dal browser non si può chiamare: le sue risposte CORS non ammettono l'header Authorization. Nell'app
//   desktop le chiamate partono quindi da Rust (tauri-plugin-http); nel browser si prova lo stesso (funziona solo se
//   un proxy davanti a Zammad aggiunge i permessi CORS).
// - Quello che sta solo nel database del server si legge dalla copia locale se c'è: il lavoro collegato a un ticket
//   dal riferimento esterno «Zammad #numero», il gruppo predefinito dalle impostazioni. Il resto (creare o collegare
//   lavori, il proprio token sul server) dà «Serve il server EasyFlow: …».
//
// Le trasformazioni sono la traduzione di quelle del server, con gli stessi test (zammadDirect.test.ts).

import { useSyncExternalStore } from "react";
import { ApiError, type Settings, type WorkItem } from "./api";
import { isDesktop } from "./config";
import { todayISO } from "./dates";
import { localGet, localMutate } from "./local/sync";
import {
  normalizeZammadUrl,
  zammadUrlError,
  type DeskArticle,
  type DeskAttachment,
  type DeskHistoryLine,
  type DeskOpt,
  type DeskRow,
  type DeskTicket,
  type TextModule,
  type ZammadContact,
  type ZammadLink,
  type ZammadStatus,
  type ZammadTicket,
} from "./zammad";

// ---------------------------------------------------------------- credenziale su questo dispositivo

const ACCESS_KEY = "ef_zammad_direct";
const URL_KEY = "ef_zammad_url";

export interface DirectAccess {
  url: string;
  token: string;
  /** Il mio id in Zammad (per «Prendilo tu» e «Assegna a me»). */
  me: number;
  name: string;
  since: string;
}

function readLs(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeLs(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* archiviazione non disponibile */
  }
}

/** L'accesso diretto di questo dispositivo, se attivato. */
export function directAccess(): DirectAccess | null {
  try {
    const v = JSON.parse(readLs(ACCESS_KEY) ?? "null") as Partial<DirectAccess> | null;
    if (!v || typeof v.url !== "string" || typeof v.token !== "string" || !v.url || !v.token) return null;
    return { url: v.url, token: v.token, me: Number(v.me) || 0, name: String(v.name ?? ""), since: String(v.since ?? "") };
  } catch {
    return null;
  }
}

/** Ultimo indirizzo di Zammad saputo dal server (per proporlo quando si attiva l'accesso diretto). */
export function knownZammadUrl(): string {
  return readLs(URL_KEY) ?? "";
}

export function rememberZammadUrl(url: string | null | undefined) {
  if (url) writeLs(URL_KEY, url);
}

/** Prova indirizzo e token su Zammad (`/users/me`) e, se vanno, li salva su questo dispositivo. */
export async function enableDirect(rawUrl: string, rawToken: string): Promise<DirectAccess> {
  const err = zammadUrlError(rawUrl);
  if (err || !rawUrl.trim()) throw new ApiError(400, err ?? "Scrivi l'indirizzo di Zammad");
  const token = rawToken.trim();
  if (token.length < 10 || token.length > 200 || !/^[\x21-\x7e]+$/.test(token))
    throw new ApiError(400, "Token di Zammad non valido: copialo di nuovo da Zammad (Profilo → Token di accesso)");
  const url = normalizeZammadUrl(rawUrl);
  const me = await new Zammad(url, token).get("/api/v1/users/me");
  const acc: DirectAccess = { url, token, me: i(at(me, "id")), name: personName(me), since: new Date().toISOString() };
  writeLs(ACCESS_KEY, JSON.stringify(acc));
  rememberZammadUrl(url);
  emit();
  return acc;
}

export interface DeviceToken {
  url: string;
  token: string;
  me: number | null;
  name: string;
  since: string;
}

let following = false;

/**
 * Server raggiungibile: la copia del token su questo dispositivo segue quella del server. Solo nell'app desktop; nel
 * browser eventuali copie vecchie vengono tolte.
 */
export async function followServer(st: ZammadStatus | null, fetchToken: () => Promise<DeviceToken>): Promise<void> {
  const acc = directAccess();
  if (!isDesktop || !st?.url || !st.connected) {
    if (acc) disableDirect();
    return;
  }
  if ((acc && acc.url === st.url && acc.since === st.since) || following) return;
  following = true;
  try {
    const t = await fetchToken();
    const copy: DirectAccess = { url: t.url, token: t.token, me: Number(t.me) || 0, name: t.name, since: t.since };
    writeLs(ACCESS_KEY, JSON.stringify(copy));
    rememberZammadUrl(t.url);
    emit();
  } finally {
    following = false;
  }
}

export function disableDirect() {
  writeLs(ACCESS_KEY, null);
  setDirectMode(false);
  emit();
}

// ---------------------------------------------------------------- segnale «ticket letti direttamente da Zammad»

let directMode = false;
let version = 0;
const listeners = new Set<() => void>();

function emit() {
  version++;
  listeners.forEach((l) => l());
}

/** Acceso quando l'ultima richiesta di Zammad è andata direttamente a Zammad perché il server non rispondeva. */
export function setDirectMode(on: boolean) {
  if (directMode === on) return;
  directMode = on;
  emit();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useZammadDirectMode(): boolean {
  return useSyncExternalStore(subscribe, () => directMode);
}

/** Cambia quando si attiva o disattiva l'accesso diretto (per ridisegnare la scheda). */
export function useDirectAccessVersion(): number {
  return useSyncExternalStore(subscribe, () => version);
}

// ---------------------------------------------------------------- client delle API di Zammad

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;
let fetcher: Fetcher | null = null;

/** Per i test: un Zammad finto. */
export function setZammadFetch(f: Fetcher | null) {
  fetcher = f;
}

async function getFetch(): Promise<Fetcher> {
  if (fetcher) return fetcher;
  if (isDesktop) {
    // Dall'app desktop la richiesta parte da Rust: niente CORS. Nessun reindirizzamento: il token non deve finire
    // a un altro indirizzo (come fa il server).
    const http = await import("@tauri-apps/plugin-http");
    return (url, init) => http.fetch(url, { ...init, maxRedirections: 0, connectTimeout: 20_000 });
  }
  return (url, init) =>
    fetch(url, { ...init, redirect: "error", credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(20_000) });
}

const NET_ERROR = isDesktop
  ? "Zammad non risponde: controlla l'indirizzo o riprova tra poco"
  : "Zammad non risponde, oppure non accetta chiamate dirette da questo browser (CORS): usa l'app desktop di EasyFlow";

async function zErr(res: Response): Promise<ApiError> {
  if (res.status === 401)
    return new ApiError(
      400,
      "Zammad ha rifiutato il token salvato su questo dispositivo: attivalo di nuovo in Impostazioni → I tuoi collegamenti",
    );
  if (res.status === 403) return new ApiError(400, "Il tuo utente Zammad non ha il permesso per questa operazione");
  if (res.status === 404) return new ApiError(400, "Non trovato in Zammad");
  let msg = "";
  try {
    const v: V = JSON.parse(await res.text());
    msg = (str(at(v, "error_human")) ?? str(at(v, "error")) ?? "").slice(0, 200);
  } catch {
    /* risposta non JSON */
  }
  return new ApiError(
    400,
    msg ? `Zammad ha risposto con un errore (${res.status}): ${msg}` : `Zammad ha risposto con un errore (${res.status})`,
  );
}

export class Zammad {
  constructor(
    readonly base: string,
    private readonly token: string,
  ) {}

  private url(path: string, query: [string, string][]) {
    const qs = new URLSearchParams(query).toString();
    return `${this.base}${path}${qs ? `?${qs}` : ""}`;
  }

  async call(method: string, path: string, query: [string, string][] = [], body?: unknown): Promise<V> {
    const f = await getFetch();
    const headers: Record<string, string> = { Authorization: `Token token=${this.token}`, Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    let res: Response;
    try {
      res = await f(this.url(path, query), { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    } catch {
      throw new ApiError(400, NET_ERROR);
    }
    if (!res.ok) throw await zErr(res);
    const text = await res.text();
    if (!text.trim()) return null;
    try {
      return JSON.parse(text) as V;
    } catch {
      throw new ApiError(400, `Zammad ha risposto con un errore (${res.status}): risposta non valida`);
    }
  }

  get(path: string, query: [string, string][] = []) {
    return this.call("GET", path, query);
  }

  /** Un file (allegato): tipo e contenuto, al massimo `max` byte. */
  async bytes(path: string, max: number): Promise<{ mime: string; data: ArrayBuffer }> {
    const f = await getFetch();
    let res: Response;
    try {
      res = await f(this.url(path, []), { method: "GET", headers: { Authorization: `Token token=${this.token}` } });
    } catch {
      throw new ApiError(400, NET_ERROR);
    }
    if (!res.ok) throw await zErr(res);
    const big = new ApiError(400, "Zammad ha risposto con un errore (413): file troppo grande: aprilo in Zammad");
    if (Number(res.headers.get("content-length") ?? 0) > max) throw big;
    const mime = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    const data = await res.arrayBuffer();
    if (data.byteLength > max) throw big;
    return { mime, data };
  }
}

// ---------------------------------------------------------------- lettura dei JSON di Zammad (come serde_json::Value)

type V = unknown;

const isObj = (v: V): v is Record<string, V> => typeof v === "object" && v !== null && !Array.isArray(v);

/** `v[k1][k2]…`, undefined se manca un pezzo (come `pointer` del server). */
export function at(v: V, ...path: (string | number)[]): V {
  let x = v;
  for (const k of path) {
    if (Array.isArray(x) && typeof k === "number") x = x[k];
    else if (isObj(x)) x = x[String(k)];
    else return undefined;
  }
  return x;
}

const arr = (v: V): V[] => (Array.isArray(v) ? v : []);
/** `as_str` */
const str = (v: V): string | undefined => (typeof v === "string" ? v : undefined);
/** `as_i64` */
const int = (v: V): number | undefined => (typeof v === "number" && Number.isInteger(v) ? v : undefined);
/** `as_f64`, oppure un numero scritto come testo. */
const float = (v: V): number | undefined =>
  typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : undefined;
/** Testo pulito (anche da un numero). */
const s = (v: V): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
/** Numero intero, anche scritto come testo; 0 se manca. */
const i = (v: V): number => int(v) ?? (typeof v === "string" && /^[+-]?\d+$/.test(v) ? Number(v) : 0);
/** Minuscole solo per le lettere ASCII: la lunghezza non cambia, gli indici restano validi. */
const lowerAscii = (x: string) => x.replace(/[A-Z]/g, (c) => c.toLowerCase());

export function personName(v: V): string {
  const n = `${str(at(v, "firstname")) ?? ""} ${str(at(v, "lastname")) ?? ""}`.trim();
  return n || str(at(v, "login")) || str(at(v, "email")) || "";
}

const asset = (data: V, kind: string, id: number): V => at(data, "assets", kind, String(id));
const userOf = (data: V, id: number) => {
  const u = asset(data, "User", id);
  return u === undefined ? "" : personName(u);
};
const nameOf = (list: DeskOpt[], id: number) => list.find((o) => o.id === id)?.name ?? "";

// ---------------------------------------------------------------- testo dei messaggi (html_to_text di zammad.rs)

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  agrave: "à",
  Agrave: "À",
  egrave: "è",
  Egrave: "È",
  eacute: "é",
  Eacute: "É",
  igrave: "ì",
  ograve: "ò",
  ugrave: "ù",
  euro: "€",
  rsquo: "'",
  lsquo: "'",
  ldquo: '"',
  rdquo: '"',
  laquo: '"',
  raquo: '"',
  ndash: "–",
  mdash: "–",
  hellip: "…",
  deg: "°",
};

function decodeEntities(x: string): string {
  let out = "";
  let rest = x;
  for (let k = rest.indexOf("&"); k >= 0; k = rest.indexOf("&")) {
    out += rest.slice(0, k);
    rest = rest.slice(k);
    const e = rest.indexOf(";");
    if (e < 0 || e > 10) {
      out += "&";
      rest = rest.slice(1);
      continue;
    }
    const ent = rest.slice(1, e);
    let ch: string | undefined = ENTITIES[ent];
    if (ch === undefined && /^#[xX][0-9a-fA-F]+$/.test(ent)) ch = codePoint(parseInt(ent.slice(2), 16));
    else if (ch === undefined && /^#\d+$/.test(ent)) ch = codePoint(parseInt(ent.slice(1), 10));
    if (ch !== undefined) {
      out += ch;
      rest = rest.slice(e + 1);
    } else {
      out += "&";
      rest = rest.slice(1);
    }
  }
  return out + rest;
}

function codePoint(n: number): string | undefined {
  if (!Number.isFinite(n) || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return undefined;
  return String.fromCodePoint(n);
}

/** Righe senza spazi in fondo, al massimo una riga vuota di fila, lunghezza limitata. */
function tidy(x: string): string {
  const lines = x.replace(/\r\n/g, "\n").split("\n");
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  let out = "";
  let blank = 0;
  for (const line of lines) {
    const l = line.replace(/\r$/, "").trimEnd();
    if (!l.trim()) {
      blank++;
      if (blank > 1 || !out) continue;
      out += "\n";
    } else {
      blank = 0;
      out += `${l}\n`;
    }
  }
  const t = out.trim();
  const chars = Array.from(t);
  return chars.length > 20000 ? `${chars.slice(0, 20000).join("")}…` : t;
}

const BLOCK = new Set(["br", "p", "div", "tr", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "ul", "ol", "table"]);

/** Testo leggibile da un messaggio in HTML: a capo dove servono, niente tag, entità decodificate. */
export function htmlToText(html: string): string {
  let out = "";
  let rest = html;
  for (let start = rest.indexOf("<"); start >= 0; start = rest.indexOf("<")) {
    out += rest.slice(0, start);
    // «3 < 4»: un «<» che non apre un tag resta nel testo.
    const next = rest[start + 1] ?? "";
    if (!/[A-Za-z/!]/.test(next)) {
      out += "<";
      rest = rest.slice(start + 1);
      continue;
    }
    const end = rest.indexOf(">", start);
    if (end < 0) {
      rest = "";
      break;
    }
    const tag = lowerAscii(rest.slice(start + 1, end).trim());
    const name = /^[a-z0-9]*/.exec(tag.replace(/^\/+/, ""))![0];
    rest = rest.slice(end + 1);
    // Stili e script non sono testo: si salta tutto fino alla chiusura.
    if (!tag.startsWith("/") && (name === "style" || name === "script" || name === "head")) {
      const k = lowerAscii(rest).indexOf(`</${name}`);
      if (k >= 0) {
        rest = rest.slice(k);
        const e = rest.indexOf(">");
        if (e >= 0) rest = rest.slice(e + 1);
      } else rest = "";
      continue;
    }
    if (BLOCK.has(name)) out += "\n";
    else if (name === "li" && !tag.startsWith("/")) out += "\n- ";
  }
  out += rest;
  return tidy(decodeEntities(out));
}

/** Testo semplice come HTML di un messaggio: caratteri speciali protetti, righe mantenute. */
export function textHtml(text: string): string {
  return text.trim().replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\r\n/g, "\n").replace(/\n/g, "<br>");
}

export function validAddresses(list: string): boolean {
  return list
    .split(/[,;]/)
    .map((a) => a.trim())
    .filter((a) => a)
    .every((a) => a.includes("@") && !/\s/.test(a) && a.length <= 254);
}

// ---------------------------------------------------------------- stati, priorità, righe degli elenchi

export interface Meta {
  states: DeskOpt[];
  priorities: DeskOpt[];
}

/** Il tipo di stato di Zammad: new, open, pending, closed o hidden (unito, rimosso). */
export function stateKind(kind: string): string {
  const k = kind.toLowerCase();
  if (k.startsWith("pending") || k.includes("attesa")) return "pending";
  if (k === "new" || k === "nuovo") return "new";
  if (k.includes("closed") || k.includes("chius")) return "closed";
  if (k === "merged" || k === "removed" || k.includes("unit")) return "hidden";
  return "open";
}

export function options(list: V, states: boolean): DeskOpt[] {
  const out: DeskOpt[] = [];
  for (const o of arr(list)) {
    if (at(o, "active") === false) continue;
    const name = str(at(o, "name"));
    const id = int(at(o, "id"));
    if (name === undefined || id === undefined) continue;
    out.push(states ? { id, name, kind: stateKind(str(at(o, "state_type")) ?? name) } : { id, name });
  }
  return out;
}

const META_TTL = 600_000;
const metaCache = new Map<string, { at: number; m: Meta }>();

async function meta(z: Zammad): Promise<Meta> {
  const c = metaCache.get(z.base);
  if (c && Date.now() - c.at < META_TTL) return c.m;
  const [st, pr] = await Promise.all([z.get("/api/v1/ticket_states", [["expand", "true"]]), z.get("/api/v1/ticket_priorities")]);
  const m = { states: options(st, true), priorities: options(pr, false) };
  metaCache.set(z.base, { at: Date.now(), m });
  return m;
}

function escalated(tk: V, kind: string, now: number): boolean {
  const when = s(at(tk, "escalation_at"));
  const t = when ? Date.parse(when) : NaN;
  return !!when && (kind === "new" || kind === "open") && Number.isFinite(t) && t < now;
}

export function rowOf(data: V, tk: V, m: Meta, now = Date.now()): DeskRow | null {
  const id = int(at(tk, "id"));
  if (id === undefined) return null;
  const state = m.states.find((o) => o.id === i(at(tk, "state_id")));
  const kind = state?.kind ?? "open";
  const customer = userOf(data, i(at(tk, "customer_id")));
  const orgAsset = asset(data, "Organization", i(at(tk, "organization_id")));
  const org = orgAsset === undefined ? "" : s(at(orgAsset, "name"));
  const ownerId = i(at(tk, "owner_id"));
  const group = asset(data, "Group", i(at(tk, "group_id")));
  return {
    id,
    number: s(at(tk, "number")),
    title: s(at(tk, "title")),
    who: org || customer,
    customer,
    state: state?.name ?? s(at(tk, "state")),
    kind,
    priority: nameOf(m.priorities, i(at(tk, "priority_id"))),
    priority_id: i(at(tk, "priority_id")),
    owner: ownerId > 1 ? userOf(data, ownerId) : "",
    owner_id: ownerId,
    group: group === undefined ? "" : s(at(group, "name")),
    created_at: s(at(tk, "created_at")),
    updated_at: s(at(tk, "updated_at")),
    articles: i(at(tk, "article_count")),
    escalated: escalated(tk, kind, now),
    work_item_id: null,
  };
}

/** I ticket di una risposta con `assets`, nell'ordine dato dagli id; con `expand=true` direttamente un elenco. */
export function rows(data: V, ids: V, m: Meta, now = Date.now()): DeskRow[] {
  if (Array.isArray(data)) return data.map((tk) => rowOf(null, tk, m, now)).filter((r): r is DeskRow => !!r);
  const out: DeskRow[] = [];
  for (const x of arr(ids)) {
    const id = int(at(x, "id")) ?? int(x);
    if (id === undefined) continue;
    const tk = asset(data, "Ticket", id);
    const r = tk === undefined ? null : rowOf(data, tk, m, now);
    if (r) out.push(r);
  }
  return out;
}

// ---------------------------------------------------------------- lavori collegati, dalla copia locale

/** Numero del ticket → lavoro, dal riferimento esterno «Zammad #numero» che il server scrive collegando. */
export function linkedByNumber(items: Pick<WorkItem, "id" | "external_ref">[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const w of items) {
    const n = /^Zammad #(\w+)$/.exec((w.external_ref ?? "").trim())?.[1];
    if (n && w.id > 0 && !out.has(n)) out.set(n, w.id);
  }
  return out;
}

function localLinks(): Map<string, number> {
  try {
    return linkedByNumber(localGet<WorkItem[]>("/work-items?scope=all"));
  } catch {
    return new Map();
  }
}

function mark<T extends { number: string; work_item_id?: number | null }>(list: T[], optional = false): T[] {
  const links = localLinks();
  for (const r of list) {
    const w = links.get(r.number);
    if (w !== undefined) r.work_item_id = w;
    else if (!optional) r.work_item_id = null;
  }
  return list;
}

// ---------------------------------------------------------------- il ticket

function attachmentOf(f: V): DeskAttachment | null {
  const id = int(at(f, "id"));
  if (id === undefined) return null;
  const mime = [str(at(f, "preferences", "Content-Type")) ?? "", str(at(f, "preferences", "Mime-Type")) ?? ""].find((x) => x) ?? "";
  return {
    id,
    name: str(at(f, "filename")) ?? "file",
    size: i(at(f, "size")),
    mime: mime.split(";")[0].trim().toLowerCase(),
    inline: false,
  };
}

/** Il valore di `src` di un tag `<img …>`. */
export function imgSrc(tag: string): string {
  const k = lowerAscii(tag).indexOf("src=");
  if (k < 0) return "";
  let rest = tag.slice(k + 4);
  const q = rest[0] === '"' || rest[0] === "'" ? rest[0] : null;
  if (q) rest = rest.slice(1);
  let end = q ? rest.indexOf(q) : rest.search(/[\s>]/);
  if (end < 0) end = rest.length;
  return rest.slice(0, end).trim().replace(/&amp;/g, "&");
}

/**
 * L'HTML del messaggio con ogni immagine al posto di una riga `[[img:ID]]` (il suo allegato, segnato «inline») o
 * «[immagine]» quando non è uno dei suoi file: un'immagine esterna non si carica mai.
 */
export function imagesAsMarks(html: string, raw: V[], files: DeskAttachment[]): string {
  let out = "";
  let rest = html;
  for (;;) {
    const low = lowerAscii(rest);
    const start = low.indexOf("<img");
    if (start < 0) break;
    const gt = low.indexOf(">", start);
    const end = gt < 0 ? rest.length : gt + 1;
    out += rest.slice(0, start);
    const src = imgSrc(rest.slice(start, end));
    let id: number | undefined;
    if (src.startsWith("cid:")) {
      const cid = src.slice(4).trim();
      for (const f of raw) {
        const c = str(at(f, "preferences", "Content-ID"));
        if (c !== undefined && c.trim().replace(/^[<>]+|[<>]+$/g, "") === cid) {
          id = int(at(f, "id"));
          if (id !== undefined) break;
        }
      }
    } else if (src.includes("/ticket_attachment/")) {
      const last = src.split("?")[0].split("/").pop() ?? "";
      if (/^[+-]?\d+$/.test(last)) id = Number(last);
    }
    const f = id === undefined ? undefined : files.find((x) => x.id === id);
    if (f) {
      f.inline = true;
      out += `<br>[[img:${f.id}]]<br>`;
    } else out += "<br>[immagine]<br>";
    rest = rest.slice(end);
  }
  return out + rest;
}

export function articles(list: V): DeskArticle[] {
  const out: DeskArticle[] = [];
  for (const a of arr(list)) {
    const id = int(at(a, "id"));
    if (id === undefined) continue;
    const raw = arr(at(a, "attachments"));
    const files = raw.map(attachmentOf).filter((f): f is DeskAttachment => !!f);
    const body = str(at(a, "body")) ?? "";
    const text = s(at(a, "content_type")).includes("html")
      ? htmlToText(imagesAsMarks(body, raw, files))
      : htmlToText(body.replace(/&/g, "&amp;").replace(/</g, "&lt;"));
    const time = float(at(a, "time_unit"));
    out.push({
      id,
      from: s(at(a, "from")),
      to: s(at(a, "to")),
      cc: s(at(a, "cc")),
      sender: s(at(a, "sender")),
      kind: s(at(a, "type")),
      internal: at(a, "internal") === true,
      created_at: s(at(a, "created_at")),
      subject: s(at(a, "subject")),
      text,
      attachments: files,
      time_unit: time !== undefined && time > 0 ? time : null,
    });
  }
  return out.sort((a, b) => a.id - b.id);
}

/** L'indirizzo di una risposta via email: l'ultimo messaggio del cliente (reply_to, altrimenti from). */
export function replyAddress(list: DeskArticle[], raw: V): string {
  for (const a of [...list].reverse()) {
    if (a.sender !== "Customer" || a.internal) continue;
    const r = s(
      at(
        arr(raw).find((x) => int(at(x, "id")) === a.id),
        "reply_to",
      ),
    );
    const addr = r || a.from;
    if (addr.includes("@")) return addr;
  }
  return "";
}

const idsAt = (all: V, ...path: string[]) =>
  arr(at(all, ...path))
    .map(i)
    .filter((x) => x > 0);

/** Gli agenti che possono avere un ticket del gruppo: `form_meta` di `?all=true`. */
export function ownersAllowed(all: V, group: number): number[] {
  return idsAt(all, "form_meta", "dependencies", "group_id", String(group), "owner_id").filter((x) => x > 1);
}

/** Gli stati che il ticket può prendere: il filtro di `form_meta`, altrimenti tutti quelli visibili. */
export function statesAllowed(all: V, states: DeskOpt[], current: number): DeskOpt[] {
  const filter = idsAt(all, "form_meta", "filter", "state_id");
  return states.filter((o) => o.id === current || (filter.length === 0 ? o.kind !== "hidden" : filter.includes(o.id)));
}

async function agents(z: Zammad): Promise<DeskOpt[]> {
  try {
    const v = await z.get("/api/v1/users/search", [
      ["query", "*"],
      ["limit", "200"],
      ["role_ids[]", "2"],
    ]);
    return arr(v)
      .filter((u) => at(u, "active") !== false)
      .map((u) => ({ id: int(at(u, "id")) ?? 0, name: personName(u) }))
      .filter((o) => o.id > 1);
  } catch {
    return [];
  }
}

async function groupsList(z: Zammad): Promise<DeskOpt[]> {
  try {
    return options(await z.get("/api/v1/groups"), false);
  } catch {
    return [];
  }
}

const byName = (a: DeskOpt, b: DeskOpt) => {
  const x = a.name.toLowerCase();
  const y = b.name.toLowerCase();
  return x < y ? -1 : x > y ? 1 : 0;
};

/** Il ticket come lo dà il server (`detail` di zammad_desk.rs), dalle risposte di Zammad. */
export function buildDetail(
  base: string,
  id: number,
  all: V,
  raw: V,
  m: Meta,
  me: number,
  tags: string[],
  everyone: DeskOpt[] | null,
  knownGroups: DeskOpt[] | null,
  workItemId: number | null,
  now = Date.now(),
): DeskTicket {
  const tk = asset(all, "Ticket", id);
  const n = (k: string) => i(at(tk, k));
  const list = articles(raw);

  // Chi può averlo: gli agenti del gruppo, altrimenti tutti gli agenti attivi; con me e il responsabile attuale.
  const group = n("group_id");
  let owners: DeskOpt[] = ownersAllowed(all, group).map((uid) => ({ id: uid, name: userOf(all, uid) }));
  if (owners.length === 0) owners = [...(everyone ?? [])];
  else for (const o of owners) if (!o.name) o.name = nameOf(everyone ?? [], o.id);
  for (const uid of [n("owner_id"), me]) if (uid > 1 && !owners.some((o) => o.id === uid)) owners.push({ id: uid, name: userOf(all, uid) });
  for (const o of owners) if (!o.name) o.name = `#${o.id}`;
  owners.sort(byName);
  owners.unshift({ id: 1, name: "— nessuno —" });

  // Gruppi in cui si può spostare: quelli di `form_meta`, con i nomi dagli assets o dall'elenco dei gruppi.
  const deps = at(all, "form_meta", "dependencies", "group_id");
  const groupName = (g: number) => {
    const a = asset(all, "Group", g);
    return a === undefined ? undefined : s(at(a, "name"));
  };
  let groups: DeskOpt[] = (isObj(deps) ? Object.keys(deps) : [])
    .filter((k) => /^[+-]?\d+$/.test(k))
    .map(Number)
    .filter((g) => g > 0)
    .map((g) => ({ id: g, name: groupName(g) ?? "" }));
  if (groups.length === 0) groups = [...(knownGroups ?? [])];
  else if (groups.some((g) => !g.name)) {
    for (const g of groups) if (!g.name) g.name = nameOf(knownGroups ?? [], g.id);
    groups = groups.filter((g) => g.name);
  }
  if (!groups.some((g) => g.id === group)) groups.push({ id: group, name: groupName(group) ?? `#${group}` });
  groups.sort(byName);

  const cid = n("customer_id");
  const cu = asset(all, "User", cid);
  const field = (k: string) => (cu === undefined ? "" : s(at(cu, k)));
  const replyTo = replyAddress(list, raw) || field("email");
  const state = m.states.find((o) => o.id === n("state_id"));
  const kind = state?.kind ?? "open";
  const orgId = int(at(tk, "organization_id")) ?? null;
  const org = orgId === null ? undefined : asset(all, "Organization", orgId);
  return {
    id,
    number: s(at(tk, "number")),
    title: s(at(tk, "title")),
    url: `${base}/#ticket/zoom/${id}`,
    customer: {
      id: cid,
      name: cu === undefined ? "" : personName(cu),
      email: field("email"),
      phone: field("phone") || field("mobile"),
    },
    org_id: orgId,
    org: org === undefined ? "" : s(at(org, "name")),
    group_id: group,
    group: nameOf(groups, group),
    state_id: n("state_id"),
    kind,
    priority_id: n("priority_id"),
    owner_id: n("owner_id"),
    pending_time: s(at(tk, "pending_time")),
    created_at: s(at(tk, "created_at")),
    updated_at: s(at(tk, "updated_at")),
    escalation_at: s(at(tk, "escalation_at")),
    escalated: escalated(tk, kind, now),
    time_unit: float(at(tk, "time_unit")) ?? 0,
    tags,
    states: statesAllowed(all, m.states, n("state_id")),
    priorities: m.priorities,
    owners,
    groups,
    articles: list,
    me,
    reply_to: replyTo,
    work_item_id: workItemId,
  };
}

async function tagsOf(z: Zammad, id: number): Promise<string[]> {
  try {
    const v = await z.get("/api/v1/tags", [
      ["object", "Ticket"],
      ["o_id", String(id)],
    ]);
    return arr(at(v, "tags")).filter((x): x is string => typeof x === "string");
  } catch {
    return [];
  }
}

async function detail(z: Zammad, acc: DirectAccess, id: number): Promise<DeskTicket> {
  const [all, m, raw, tags] = await Promise.all([
    z.get(`/api/v1/tickets/${id}`, [["all", "true"]]),
    meta(z),
    z.get(`/api/v1/ticket_articles/by_ticket/${id}`, [["expand", "true"]]).catch(() => null),
    tagsOf(z, id),
  ]);
  if (asset(all, "Ticket", id) === undefined) throw new ApiError(404, "Ticket non trovato");
  const group = i(at(asset(all, "Ticket", id), "group_id"));
  const allowed = ownersAllowed(all, group);
  const needAgents = allowed.length === 0 || allowed.some((uid) => !userOf(all, uid));
  const deps = at(all, "form_meta", "dependencies", "group_id");
  const groupIds = isObj(deps) ? Object.keys(deps) : [];
  const needGroups = groupIds.length === 0 || groupIds.some((g) => asset(all, "Group", Number(g)) === undefined);
  const [everyone, known, own] = await Promise.all([needAgents ? agents(z) : null, needGroups ? groupsList(z) : null, emailAddresses(z)]);
  const number = s(at(asset(all, "Ticket", id), "number"));
  return { ...buildDetail(z.base, id, all, raw, m, acc.me, tags, everyone, known, localLinks().get(number) ?? null), own_addresses: own };
}

/** Le caselle email configurate in Zammad; vuoto se l'account non può leggerle. */
async function emailAddresses(z: Zammad): Promise<string[]> {
  try {
    return arr(await z.get("/api/v1/email_addresses"))
      .map((a) => s(at(a, "email")).trim().toLowerCase())
      .filter((e) => e.includes("@"));
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------- cronologia

function attributeLabel(a: string): string {
  const map: Record<string, string> = {
    state: "stato",
    state_id: "stato",
    priority: "priorità",
    priority_id: "priorità",
    owner: "responsabile",
    owner_id: "responsabile",
    group: "gruppo",
    group_id: "gruppo",
    title: "titolo",
    pending_time: "in attesa fino al",
    customer: "cliente",
    customer_id: "cliente",
    organization: "organizzazione",
    organization_id: "organizzazione",
    tag: "tag",
  };
  return map[a] ?? a;
}

/** Le righe della cronologia di Zammad, in italiano e dalla più recente. */
export function historyLines(v: V): DeskHistoryLine[] {
  const out: DeskHistoryLine[] = [];
  for (const h of arr(at(v, "history"))) {
    const kind = s(at(h, "type"));
    const object = s(at(h, "object"));
    const attr = s(at(h, "attribute"));
    const from = s(at(h, "value_from"));
    const to = s(at(h, "value_to"));
    let what: string | null = null;
    if (kind === "created" && object === "Ticket") what = "ha creato il ticket";
    else if (kind === "created" && object === "Ticket::Article") what = "ha aggiunto un messaggio";
    else if (kind === "email") what = `email a ${to}`;
    else if (kind === "added" && attr === "tag") what = `ha aggiunto il tag «${to || from}»`;
    else if (kind === "removed" && attr === "tag") what = `ha tolto il tag «${from || to}»`;
    else if (kind === "updated" && object === "Ticket" && attr)
      what = from ? `${attributeLabel(attr)}: ${from} → ${to}` : `${attributeLabel(attr)}: ${to}`;
    else if (kind === "merged_into") what = `unito nel ticket ${to}`;
    else if (kind === "received_merge") what = `ha ricevuto il ticket ${from}`;
    if (what === null) continue;
    out.push({ at: s(at(h, "created_at")), who: userOf(v, i(at(h, "created_by_id"))), what });
  }
  return out.reverse();
}

// ---------------------------------------------------------------- ticket nel formato di zammad.rs (ricerca, collegamenti)

/** Un ticket come lo dà Zammad: con `expand=true` i nomi sono nei campi, altrimenti negli `assets`. */
export function ticketFrom(v: V, assets?: V): ZammadTicket | null {
  const id = int(at(v, "id"));
  if (id === undefined) return null;
  const assetOf = (kind: string, key: string) => {
    const k = int(at(v, key));
    return k === undefined ? undefined : at(assets, kind, String(k));
  };
  const named = (field: string, kind: string, key: string) => str(at(v, field)) ?? str(at(assetOf(kind, key), "name")) ?? "";
  const cu = assetOf("User", "customer_id");
  const num = at(v, "number");
  return {
    id,
    number: typeof num === "string" ? num : typeof num === "number" ? String(num) : "",
    title: str(at(v, "title")) ?? "",
    state: named("state", "TicketState", "state_id"),
    priority: named("priority", "TicketPriority", "priority_id"),
    org_id: int(at(v, "organization_id")) ?? null,
    org_name: named("organization", "Organization", "organization_id"),
    customer: cu !== undefined ? personName(cu) : (str(at(v, "customer")) ?? ""),
    updated_at: str(at(v, "updated_at")) ?? "",
  };
}

export function ticketsFrom(v: V): ZammadTicket[] {
  if (Array.isArray(v)) return v.map((t) => ticketFrom(t)).filter((t): t is ZammadTicket => !!t);
  const assets = at(v, "assets");
  return arr(at(v, "tickets"))
    .map(int)
    .filter((id): id is number => id !== undefined)
    .map((id) => {
      const t = at(assets, "Ticket", String(id));
      return t === undefined ? null : ticketFrom(t, assets);
    })
    .filter((t): t is ZammadTicket => !!t);
}

export function isClosed(state: string): boolean {
  const x = state.toLowerCase();
  return x.startsWith("closed") || x === "merged" || x === "removed";
}

async function searchTickets(z: Zammad, q: string): Promise<ZammadTicket[]> {
  return ticketsFrom(
    await z.get("/api/v1/tickets/search", [
      ["query", q],
      ["limit", "15"],
      ["expand", "true"],
    ]),
  );
}

function contactFrom(v: V): ZammadContact | null {
  const id = int(at(v, "id"));
  if (id === undefined) return null;
  return { id, name: personName(v), email: str(at(v, "email")) ?? "", org_name: str(at(v, "organization")) ?? "" };
}

// ---------------------------------------------------------------- allegati in uscita

interface NewFile {
  name: string;
  mime?: string;
  data: string;
}

const MAX_UPLOAD = 20 * 1024 * 1024;
/** Messaggio formattato con le immagini incollate (come il server). */
const MAX_HTML = MAX_UPLOAD;

export function filesJson(files: NewFile[] | undefined): { filename: string; data: string; "mime-type": string }[] {
  let total = 0;
  const out: { filename: string; data: string; "mime-type": string }[] = [];
  for (const f of (files ?? []).slice(0, 20)) {
    const name = Array.from(String(f.name ?? "").trim())
      // eslint-disable-next-line no-control-regex
      .filter((c) => !/[\u0000-\u001f\u007f-\u009f/\\]/.test(c))
      .slice(0, 200)
      .join("");
    if (!name) throw new ApiError(400, "Allegato senza nome");
    const data = String(f.data ?? "").trim();
    let size: number;
    try {
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data) || data.length % 4 !== 0) throw new Error();
      size = atob(data).length;
    } catch {
      throw new ApiError(400, `Allegato «${name}» non leggibile`);
    }
    total += size;
    if (total > MAX_UPLOAD) throw new ApiError(400, "Allegati troppo grandi: al massimo 20 MB per messaggio");
    const m = String(f.mime ?? "").trim();
    out.push({ filename: name, data, "mime-type": !m || m.length > 120 ? "application/octet-stream" : m });
  }
  return out;
}

// ---------------------------------------------------------------- le rotte /zammad/… del server, fatte qui

export function needServer(what: string): ApiError {
  return new ApiError(0, `Serve il server EasyFlow: ${what}. Ora non risponde; riprova quando torna raggiungibile.`);
}

const bad = (msg: string) => new ApiError(400, msg);

const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/i;

function body<T>(b: unknown): Partial<T> {
  return (isObj(b) ? b : {}) as Partial<T>;
}

/**
 * Una richiesta `/zammad/…` fatta direttamente a Zammad con l'accesso di questo dispositivo, con la stessa risposta
 * del server. Chiamata da `net()` quando il server non risponde.
 */
export async function zammadDirect<T>(method: string, path: string, payload?: unknown): Promise<T> {
  return (await route(method, path, payload)) as T;
}

async function route(method: string, path: string, payload: unknown): Promise<unknown> {
  const acc = directAccess();
  if (!acc) throw new ApiError(0, "Server non raggiungibile: questa operazione richiede la connessione.");
  const z = new Zammad(acc.url, acc.token);
  const u = new URL(path, "http://locale");
  const p = u.pathname;
  const q = u.searchParams;
  const GET = method === "GET";
  let m: RegExpMatchArray | null;

  // ---- collegamento e ticket per i lavori (zammad.rs)
  if (GET && p === "/zammad/status") return { url: acc.url, connected: true, name: acc.name, since: acc.since } satisfies ZammadStatus;
  if (p === "/zammad/token") throw needServer("il tuo account Zammad sul server si collega o scollega solo da lì");
  if (GET && p === "/zammad/tickets") {
    const text = (q.get("q") ?? "").trim();
    if (!text || Array.from(text).length > 100) return [];
    let list = await searchTickets(z, text);
    // Un numero di ticket: prima quello esatto.
    if (/^\d+$/.test(text)) {
      if (!list.some((t) => t.number === text)) {
        const more = await searchTickets(z, `number:${text}`).catch(() => []);
        list = [...more.filter((t) => t.number === text), ...list];
      }
      list = [...list.filter((t) => t.number === text), ...list.filter((t) => t.number !== text)];
    }
    return mark(list, true);
  }
  if (GET && p === "/zammad/contacts") {
    const text = (q.get("q") ?? "").trim();
    if (!text) return { contacts: [], org: null }; // l'abbinamento organizzazione ↔ cliente sta solo sul server
    const v = await z.get("/api/v1/users/search", [
      ["query", Array.from(text).slice(0, 100).join("")],
      ["limit", "15"],
      ["expand", "true"],
    ]);
    return {
      contacts: arr(v)
        .map(contactFrom)
        .filter((c) => !!c),
    };
  }
  if (GET && p === "/zammad/groups") {
    let groups: string[] = [];
    try {
      groups = arr(await z.get("/api/v1/groups"))
        .filter((g) => at(g, "active") !== false)
        .map((g) => str(at(g, "name")))
        .filter((n): n is string => n !== undefined);
    } catch {
      /* senza permesso: vale il gruppo predefinito */
    }
    return { groups, default: defaultGroup() };
  }
  if ((m = p.match(/^\/zammad\/items\/(-?\d+)$/))) {
    if (GET) return linkFromLocal(z, Number(m[1]));
    throw needServer("il collegamento tra lavoro e ticket si toglie sul server");
  }
  if (p === "/zammad/import") throw needServer("creare una cosa da fare o un lavoro da un ticket lo collega sul server");
  if (/^\/zammad\/items\/-?\d+\/(link|ticket)$/.test(p)) throw needServer("il collegamento tra lavoro e ticket si salva sul server");

  // ---- la pagina Ticket (zammad_desk.rs)
  if (GET && p === "/zammad/desk/overviews") {
    const list = arr(await z.get("/api/v1/ticket_overviews"))
      .map((o) => {
        const link = str(at(o, "link"));
        return link === undefined ? null : { link, name: s(at(o, "name")), count: int(at(o, "count")) ?? 0 };
      })
      .filter((o) => !!o);
    return { overviews: list, url: z.base };
  }
  if (GET && (m = p.match(/^\/zammad\/desk\/overviews\/([^/]+)$/))) {
    const link = decodeURIComponent(m[1]);
    if (!link || link.length > 80 || !/^[A-Za-z0-9_-]+$/.test(link)) throw bad("Vista non valida");
    const [mt, data] = await Promise.all([meta(z), z.get("/api/v1/ticket_overviews", [["view", link]])]);
    return { tickets: mark(rows(data, at(data, "index", "tickets"), mt)), me: acc.me };
  }
  if (GET && p === "/zammad/desk/search") {
    const text = (q.get("q") ?? "").trim();
    if (!text || Array.from(text).length > 120) return { tickets: [] };
    const [mt, data] = await Promise.all([
      meta(z),
      z.get("/api/v1/tickets/search", [
        ["query", text],
        ["limit", "50"],
      ]),
    ]);
    return { tickets: mark(rows(data, at(data, "tickets"), mt)) };
  }
  if (GET && p === "/zammad/desk/form") {
    const [mt, groups] = await Promise.all([meta(z), groupsList(z)]);
    return {
      groups,
      default_group: defaultGroup(),
      states: mt.states.filter((o) => o.kind === "new" || o.kind === "open" || o.kind === "closed"),
      priorities: mt.priorities,
    };
  }
  if (GET && p === "/zammad/desk/signature") {
    const group = Number(q.get("group"));
    const g = await z.get(`/api/v1/groups/${group}`).catch(() => null);
    const sid = i(at(g, "signature_id"));
    const sv = sid ? await z.get(`/api/v1/signatures/${sid}`).catch(() => null) : null;
    const html = sv && at(sv, "active") !== false ? s(at(sv, "body")) : "";
    const me = await z.get("/api/v1/users/me").catch(() => null);
    const user = Object.fromEntries(
      ["firstname", "lastname", "email", "phone", "mobile", "fax", "department"].map((k) => [k, s(at(me, k))]),
    );
    return { html: html.trim() ? html : null, user };
  }
  if (GET && p === "/zammad/desk/text-modules") {
    const v = await z.get("/api/v1/text_modules").catch(() => null);
    const list: TextModule[] = [];
    for (const t of arr(v)) {
      const id = int(at(t, "id"));
      if (at(t, "active") === false || id === undefined) continue;
      list.push({ id, name: s(at(t, "name")), keywords: s(at(t, "keywords")), text: htmlToText(str(at(t, "content")) ?? "") });
    }
    return list.sort(byName);
  }
  if (method === "POST" && p === "/zammad/desk/customers") return createCustomer(z, body(payload));
  if (method === "POST" && p === "/zammad/desk/tickets") return createTicket(z, acc, body(payload));
  if ((m = p.match(/^\/zammad\/desk\/tickets\/(\d+)$/))) {
    const id = Number(m[1]);
    if (GET) return detail(z, acc, id);
    if (method === "PUT") return updateTicket(z, acc, id, body(payload));
  }
  if (method === "POST" && (m = p.match(/^\/zammad\/desk\/tickets\/(\d+)\/articles$/)))
    return addArticle(z, acc, Number(m[1]), body(payload));
  if (method === "POST" && (m = p.match(/^\/zammad\/desk\/tickets\/(\d+)\/tags$/))) {
    const id = Number(m[1]);
    const b = body<{ tag: string; remove: boolean }>(payload);
    const tag = String(b.tag ?? "").trim();
    if (!tag || Array.from(tag).length > 100) throw bad("Tag non valido");
    const tb = { object: "Ticket", o_id: id, item: tag };
    if (b.remove) await z.call("DELETE", "/api/v1/tags/remove", [], tb);
    else await z.call("POST", "/api/v1/tags/add", [], tb);
    return { tags: await tagsOf(z, id) };
  }
  if (method === "POST" && (m = p.match(/^\/zammad\/desk\/tickets\/(\d+)\/merge$/))) {
    const target = String(body<{ into: string }>(payload).into ?? "")
      .trim()
      .replace(/^#+/, "")
      .trim();
    if (!target || target.length > 30 || !/^[A-Za-z0-9]+$/.test(target)) throw bad("Scrivi il numero del ticket in cui unirlo");
    const v = await z.call("PUT", `/api/v1/ticket_merge/${m[1]}/${target}`);
    return { ok: true, into: int(at(v, "target_ticket", "id")) ?? null };
  }
  if (GET && (m = p.match(/^\/zammad\/desk\/tickets\/(\d+)\/history$/))) return historyLines(await z.get(`/api/v1/ticket_history/${m[1]}`));

  throw needServer("questa operazione di Zammad non si può fare da qui");
}

function defaultGroup(): string | null {
  try {
    return localGet<Settings>("/settings").zammad_group?.trim() || null;
  } catch {
    return null;
  }
}

/** Il ticket collegato a un lavoro, dal riferimento esterno «Zammad #numero» della copia locale. */
async function linkFromLocal(z: Zammad, itemId: number): Promise<ZammadLink | null> {
  let ref = "";
  try {
    ref = localGet<WorkItem>(`/work-items/${itemId}`).external_ref ?? "";
  } catch {
    return null;
  }
  const number = /^Zammad #(\w+)$/.exec(ref.trim())?.[1];
  if (!number) return null;
  let found = await searchTickets(z, `number:${number}`).catch(() => [] as ZammadTicket[]);
  if (!found.some((t) => t.number === number)) found = await searchTickets(z, number);
  const t = found.find((x) => x.number === number);
  if (!t) return null;
  return {
    ticket_id: t.id,
    number: t.number,
    title: t.title,
    state: t.state,
    closed: isClosed(t.state),
    error: null,
    checked_at: null,
    url: `${z.base}/#ticket/zoom/${t.id}`,
  };
}

async function updateTicket(
  z: Zammad,
  acc: DirectAccess,
  id: number,
  b: Partial<{ title: string; state_id: number; priority_id: number; owner_id: number; group_id: number; pending_time: string }>,
) {
  const out: Record<string, unknown> = {};
  if (b.title !== undefined && b.title !== null) {
    const t = String(b.title).trim();
    if (!t || Array.from(t).length > 250) throw bad("Titolo del ticket non valido");
    out.title = t;
  }
  for (const k of ["state_id", "priority_id", "owner_id", "group_id"] as const) {
    const v = b[k];
    if (v === undefined || v === null) continue;
    if (!Number.isInteger(v) || v <= 0) throw bad("Valore non valido");
    out[k] = v;
  }
  const pending = String(b.pending_time ?? "").trim();
  if (pending) {
    if (!RFC3339.test(pending) || !Number.isFinite(Date.parse(pending))) throw bad("Data dell'attesa non valida");
    out.pending_time = pending;
  }
  if (Object.keys(out).length) await z.call("PUT", `/api/v1/tickets/${id}`, [], out);
  return detail(z, acc, id);
}

async function addArticle(
  z: Zammad,
  acc: DirectAccess,
  id: number,
  b: Partial<{
    kind: string;
    text: string;
    to: string;
    cc: string;
    subject: string;
    public: boolean;
    time_unit: number | null;
    log_hours: number | null;
    files: NewFile[];
    html: string;
  }>,
) {
  const text = String(b.text ?? "").trim();
  const html = String(b.html ?? "").trim();
  if (!text && !html.includes("<img") && !(b.files ?? []).length) throw bad("Scrivi il messaggio");
  if (Array.from(text).length > 50_000) throw bad("Messaggio troppo lungo");
  if (html.length > MAX_HTML) throw bad("Messaggio troppo grande: troppe immagini incollate");
  const article: Record<string, unknown> = {
    ticket_id: id,
    body: html || textHtml(text),
    content_type: "text/html",
    type: "note",
    internal: !b.public,
    sender: "Agent",
  };
  const kind = String(b.kind ?? "");
  if (kind === "email") {
    const to = String(b.to ?? "").trim();
    const cc = String(b.cc ?? "").trim();
    if (!to) throw bad("Manca l'indirizzo del cliente: scrivilo nel campo «A»");
    if (!validAddresses(to) || !validAddresses(cc)) throw bad("Indirizzo email non valido");
    Object.assign(article, {
      type: "email",
      internal: false,
      to,
      subject: Array.from(String(b.subject ?? "").trim())
        .slice(0, 250)
        .join(""),
    });
    if (cc) article.cc = cc;
  } else if (kind === "phone") Object.assign(article, { type: "phone", internal: false });
  else if (kind !== "note") throw bad("Tipo di messaggio non valido");
  if (b.time_unit !== undefined && b.time_unit !== null) {
    const t = Number(b.time_unit);
    if (!(t >= 0 && t <= 10_000)) throw bad("Tempo non valido");
    if (t > 0) article.time_unit = String(t);
  }
  const files = filesJson(b.files);
  if (files.length) article.attachments = files;
  await z.call("POST", "/api/v1/ticket_articles", [], article);

  // Le ore sul lavoro collegato: nella copia locale, arrivano al server con la prossima sincronizzazione.
  const h = Number(b.log_hours ?? 0);
  if (h > 0) {
    const d = await detail(z, acc, id);
    if (d.work_item_id) {
      if (h > 24) throw bad("Ore non valide");
      const what = kind === "email" ? "Email al cliente" : kind === "phone" ? "Telefonata" : "Nota";
      localMutate("POST", "/time-entries", {
        work_item_id: d.work_item_id,
        date: todayISO(),
        hours: Math.round(h * 100) / 100,
        note: `${what} nel ticket Zammad`,
      });
    }
    return d;
  }
  return detail(z, acc, id);
}

async function createTicket(
  z: Zammad,
  acc: DirectAccess,
  b: Partial<{
    title: string;
    group_id: number;
    customer_id: number;
    kind: string;
    text: string;
    priority_id: number | null;
    state_id: number | null;
    assign_me: boolean;
    files: NewFile[];
    html: string;
  }>,
) {
  const title = String(b.title ?? "").trim();
  if (!title || Array.from(title).length > 250) throw bad("Scrivi il titolo del ticket");
  if (!(Number(b.group_id) > 0) || !(Number(b.customer_id) > 0)) throw bad("Scegli il gruppo e il cliente");
  const text = String(b.text ?? "").trim();
  const html = String(b.html ?? "").trim();
  if (!text && !html.includes("<img")) throw bad("Scrivi il primo messaggio");
  if (html.length > MAX_HTML) throw bad("Messaggio troppo grande: troppe immagini incollate");
  const article: Record<string, unknown> = { subject: title, body: html || textHtml(text), content_type: "text/html" };
  if (b.kind === "phone") Object.assign(article, { type: "phone", sender: "Customer", internal: false });
  else if (b.kind === "email") {
    const c = await z.get(`/api/v1/users/${b.customer_id}`);
    const email = s(at(c, "email"));
    if (!email.includes("@")) throw bad("Il cliente non ha un indirizzo email: scegli «Telefonata» o «Nota interna»");
    Object.assign(article, { type: "email", sender: "Agent", internal: false, to: email });
  } else if (b.kind === "note") Object.assign(article, { type: "note", sender: "Agent", internal: true });
  else throw bad("Tipo di messaggio non valido");
  const files = filesJson(b.files);
  if (files.length) article.attachments = files;
  const ticket: Record<string, unknown> = { title, group_id: b.group_id, customer_id: b.customer_id, article };
  if (Number(b.priority_id) > 0) ticket.priority_id = b.priority_id;
  if (Number(b.state_id) > 0) ticket.state_id = b.state_id;
  if (b.assign_me && acc.me > 1) ticket.owner_id = acc.me;
  const v = await z.call("POST", "/api/v1/tickets", [], ticket);
  const id = int(at(v, "id"));
  if (id === undefined) throw bad("Zammad non ha restituito il ticket creato");
  return { id, number: s(at(v, "number")) };
}

async function createCustomer(
  z: Zammad,
  b: Partial<{ firstname: string; lastname: string; email: string; phone: string; organization: string }>,
) {
  const first = String(b.firstname ?? "").trim();
  const last = String(b.lastname ?? "").trim();
  if (!first && !last) throw bad("Scrivi il nome del cliente");
  const email = String(b.email ?? "").trim();
  if (email && !validAddresses(email)) throw bad("Email non valida");
  const out: Record<string, unknown> = { firstname: first, lastname: last, roles: ["Customer"] };
  if (email) out.email = email;
  const phone = String(b.phone ?? "").trim();
  if (phone) out.phone = phone;
  const org = String(b.organization ?? "").trim();
  if (org) out.organization = org;
  const v = await z.call("POST", "/api/v1/users", [], out);
  return { id: at(v, "id") ?? null, name: personName(v), email: s(at(v, "email")), org_name: org };
}

const IMAGES = ["image/png", "image/jpeg", "image/jpg", "image/gif", "image/webp", "image/bmp"];

/** Un allegato letto direttamente da Zammad: le immagini come tali, il resto come file da scaricare (come il server). */
export async function directAttachment(ticket: number, article: number, file: number): Promise<Blob> {
  const acc = directAccess();
  if (!acc) throw new Error("Gli allegati richiedono la connessione al server.");
  const { mime, data } = await new Zammad(acc.url, acc.token).bytes(
    `/api/v1/ticket_attachment/${ticket}/${article}/${file}`,
    30 * 1024 * 1024,
  );
  setDirectMode(true);
  return new Blob([data], { type: IMAGES.includes(mime) ? mime : "application/octet-stream" });
}
