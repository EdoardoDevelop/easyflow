// Motore di sincronizzazione con la VPS.
//
// - `base`: ultima copia confermata dal server (salvata in IndexedDB).
// - `outbox`: modifiche fatte su questo dispositivo e non ancora inviate.
// - `view`: quello che vede l'utente = base + modifiche in coda riapplicate.
//
// Ogni sincronizzazione invia la coda in ordine (con `X-Mutation-Id`, quindi un reinvio
// non duplica nulla), poi scarica le novità dal registro modifiche del server.

import { useSyncExternalStore } from "react";
import { ApiError, type CategoryDef, type User } from "../api";
import { apiUrl, getToken, serverUrl, setToken, uuid } from "../config";
import type { ZammadStatus } from "../zammad";
import type { DeviceToken } from "../zammadDirect";
import { idbClear, idbGet, idbSet } from "./idb";
import { apply, emptyReplica, mergeSync, query, type ApplyCtx, type Replica, type SyncResponse } from "./replica";

// ------------------------------------------------------------------ tipi

export interface Op {
  id: string;
  method: "POST" | "PATCH" | "PUT" | "DELETE";
  path: string;
  body?: unknown;
  /** Id temporaneo (negativo) assegnato a quanto creato da questa modifica. */
  temp?: number;
  at: string;
}

export interface Rejected {
  method: string;
  path: string;
  status: number;
  message: string;
  at: string;
}

interface Meta {
  server: string;
  user_id: number | null;
  next_temp: number;
  /** id temporaneo → id reale assegnato dal server */
  id_map: Record<string, number>;
  rejected: Rejected[];
  /** Collegato come schermo in ufficio (chiave di sola lettura). */
  display?: boolean;
}

export type Phase = "loading" | "connect" | "unreachable" | "setup" | "login" | "ready";

export interface SyncStatus {
  phase: Phase;
  /** Sincronizzazione in corso. */
  syncing: boolean;
  /** Ultimo contatto col server riuscito. */
  online: boolean;
  /** Modifiche in coda. */
  pending: number;
  /** Ultima sincronizzazione completata (ISO). */
  syncedAt: string | null;
  /** Errore dell'ultimo tentativo (server raggiungibile ma in errore, o sessione scaduta). */
  error: string | null;
  /** La sessione non è più valida: serve un nuovo accesso (i dati in coda restano). */
  needsLogin: boolean;
  rejected: Rejected[];
  /** Questo dispositivo è uno schermo in ufficio: mostra solo la pagina /schermo. */
  display: boolean;
  /** Lo schermo di questo dispositivo è stato revocato (la chiave non vale più). */
  displayRevoked: boolean;
}

// ------------------------------------------------------------------ stato

const SYNC_EVERY_MS = 30_000;
const PUSH_DELAY_MS = 400;

let base: Replica | null = null;
let view: Replica | null = null;
let outbox: Op[] = [];
let meta: Meta = freshMeta();

let status: SyncStatus = {
  phase: "loading",
  syncing: false,
  online: typeof navigator === "undefined" ? true : navigator.onLine,
  pending: 0,
  syncedAt: null,
  error: null,
  needsLogin: false,
  rejected: [],
  display: false,
  displayRevoked: false,
};

const statusListeners = new Set<() => void>();
const rejectListeners = new Set<(r: Rejected) => void>();

/** Avvisa quando il server rifiuta una modifica in coda (per mostrarlo subito, non solo nelle impostazioni). */
export function onRejected(l: (r: Rejected) => void) {
  rejectListeners.add(l);
  return () => rejectListeners.delete(l);
}
const dataListeners = new Set<() => void>();

function freshMeta(): Meta {
  return { server: serverKey(), user_id: null, next_temp: -1, id_map: {}, rejected: [] };
}

function serverKey() {
  return serverUrl() || (typeof location !== "undefined" ? location.origin : "");
}

function setStatus(patch: Partial<SyncStatus>) {
  status = { ...status, ...patch, pending: outbox.length, rejected: meta.rejected, display: !!meta.display };
  statusListeners.forEach((l) => l());
}

function dataChanged() {
  dataListeners.forEach((l) => l());
}

export function getStatus() {
  return status;
}

export function subscribeStatus(l: () => void) {
  statusListeners.add(l);
  return () => statusListeners.delete(l);
}

export function useSyncStatus() {
  return useSyncExternalStore(subscribeStatus, getStatus);
}

/** Avvisa quando i dati locali cambiano (per ricaricare le viste). */
export function onDataChange(l: () => void) {
  dataListeners.add(l);
  return () => dataListeners.delete(l);
}

const nowIso = () => new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

// ------------------------------------------------------------------ rete

export function authHeaders(): Record<string, string> {
  const t = getToken();
  return t ? { Authorization: `Bearer ${t}` } : {};
}

class NetworkError extends Error {}

async function send(method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<Response> {
  const headers: Record<string, string> = { ...authHeaders(), ...extra };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  try {
    return await fetch(apiUrl(path), {
      method,
      headers,
      credentials: serverUrl() ? "omit" : "same-origin",
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: "no-store",
    });
  } catch {
    throw new NetworkError("Server non raggiungibile");
  }
}

async function readError(res: Response) {
  try {
    const data = await res.json();
    if (data?.error) return String(data.error);
  } catch {
    /* risposta non JSON */
  }
  return `Errore ${res.status}`;
}

/** Chiamata diretta al server (accesso, utenti): richiede la connessione. */
export async function net<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await send(method, path, body);
  } catch {
    setStatus({ online: false });
    // Ticket di Zammad a server spento: se su questo dispositivo c'è l'accesso diretto, la richiesta va a Zammad.
    if (path.startsWith("/zammad/")) {
      const zd = await import("../zammadDirect");
      if (zd.directAccess()) {
        zd.setDirectMode(true);
        return zd.zammadDirect<T>(method, path, body);
      }
    }
    throw new ApiError(0, "Server non raggiungibile: questa operazione richiede la connessione.");
  }
  if (!res.ok) throw new ApiError(res.status, await readError(res));
  if (!status.online) setStatus({ online: true });
  if (!path.startsWith("/zammad/")) return res.json() as Promise<T>;
  const data = (await res.json()) as T;
  const zd = await import("../zammadDirect");
  zd.setDirectMode(false);
  if (path === "/zammad/status" || (path === "/zammad/token" && method !== "GET")) {
    const st = data as ZammadStatus | null;
    zd.rememberZammadUrl(st?.url);
    // Un solo token: l'app desktop ne tiene la copia del server per i ticket a server spento.
    void zd.followServer(st, () => net<DeviceToken>("GET", "/zammad/token")).catch(() => {});
  }
  return data;
}

// ------------------------------------------------------------------ persistenza

async function persist() {
  try {
    await Promise.all([idbSet("base", base), idbSet("outbox", outbox), idbSet("meta", meta)]);
  } catch (e) {
    console.warn("EasyFlow: salvataggio locale non riuscito", e);
  }
}

async function wipeLocal() {
  base = null;
  view = null;
  outbox = [];
  meta = freshMeta();
  try {
    await idbClear();
  } catch {
    /* niente da cancellare */
  }
}

// ------------------------------------------------------------------ id temporanei

function remapId(n: number) {
  return n < 0 ? (meta.id_map[n] ?? n) : n;
}

function remapPath(path: string) {
  return path.replace(/\/(-\d+)(?=\/|\?|$)/g, (_, n) => `/${remapId(Number(n))}`).replace(/=(-\d+)(?=&|$)/g, (_, n) => `=${remapId(Number(n))}`);
}

function remapBody(body: unknown): unknown {
  if (Array.isArray(body)) return body.map(remapBody);
  if (body && typeof body === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(body)) {
      out[k] = typeof v === "number" && v < 0 && (k === "id" || k.endsWith("_id")) ? remapId(v) : remapBody(v);
    }
    return out;
  }
  return body;
}

/** Id reale di un elemento creato offline e poi inviato (per correggere gli indirizzi aperti). */
export function resolveTempId(id: number): number | undefined {
  return id < 0 ? meta.id_map[id] : undefined;
}

// ------------------------------------------------------------------ vista locale

function ctxFor(r: Replica, op: Op, activity: () => number): ApplyCtx {
  return { me: r.me as User, newId: () => op.temp ?? 0, activityId: activity, now: op.at };
}

function rebuild() {
  if (!base) {
    view = null;
    return;
  }
  const v = structuredClone(base);
  let act = -1;
  const nextAct = () => act--;
  for (const op of outbox) {
    try {
      apply(v, op.method, remapPath(op.path), remapBody(op.body), ctxFor(v, op, nextAct));
    } catch {
      /* la modifica non è più applicabile (es. elemento cancellato da un collega) */
    }
  }
  view = v;
}

/** Lettura dalla copia locale. */
export function localGet<T>(path: string): T {
  if (!view) throw new ApiError(401, "Accesso richiesto");
  return structuredClone(query(view, path)) as T;
}

/** Modifica locale: applicata subito e messa in coda per il server. */
export function localMutate<T>(method: Op["method"], path: string, body?: unknown): T {
  if (!view || !view.me || !base) throw new ApiError(401, "Accesso richiesto");
  const op: Op = { id: uuid(), method, path, body: body === undefined ? undefined : structuredClone(body), at: nowIso() };
  if (method === "POST") op.temp = meta.next_temp;
  let act = -1 - outbox.length * 4;
  const result = apply(view, method, remapPath(path), remapBody(op.body), ctxFor(view, op, () => act--));
  if (op.temp !== undefined) meta.next_temp--;
  outbox.push(op);
  // Le voci di cronologia locali vanno ricalcolate in modo coerente.
  rebuild();
  void persist();
  setStatus({});
  dataChanged();
  schedule(PUSH_DELAY_MS);
  return structuredClone(result) as T;
}

/**
 * Più modifiche insieme (es. 20 lavori selezionati): applicate in un colpo solo, con un solo ricalcolo della copia
 * locale e un solo salvataggio, invece di uno per modifica. Se una non è valida non se ne applica nessuna.
 */
export function localMutateMany(list: { method: Op["method"]; path: string; body?: unknown }[]): unknown[] {
  if (!view || !view.me || !base) throw new ApiError(401, "Accesso richiesto");
  const ops: Op[] = [];
  const results: unknown[] = [];
  let act = -1 - outbox.length * 4;
  try {
    for (const m of list) {
      const op: Op = { id: uuid(), method: m.method, path: m.path, body: m.body === undefined ? undefined : structuredClone(m.body), at: nowIso() };
      if (m.method === "POST") op.temp = meta.next_temp - ops.filter((o) => o.temp !== undefined).length;
      results.push(structuredClone(apply(view, op.method, remapPath(op.path), remapBody(op.body), ctxFor(view, op, () => act--))));
      ops.push(op);
    }
  } catch (e) {
    // La vista locale è stata toccata a metà: la si ricalcola com'era.
    rebuild();
    throw e;
  }
  meta.next_temp -= ops.filter((o) => o.temp !== undefined).length;
  outbox.push(...ops);
  rebuild();
  void persist();
  setStatus({});
  dataChanged();
  schedule(PUSH_DELAY_MS);
  return results;
}

/**
 * Dopo una modifica fatta direttamente in rete (persone, categorie): aggiorna subito la copia
 * locale e avvia una sincronizzazione per allineare anche gli altri dati.
 */
export function afterNetworkChange(method: string, path: string, res: unknown) {
  if (!base) return;
  const id = Number(path.match(/^\/[a-z-]+\/(\d+)/)?.[1]);
  const obj = res && typeof res === "object" && !Array.isArray(res) ? (res as { id?: number }) : null;
  if (path.startsWith("/users") && obj && "email" in obj) {
    const u = obj as User;
    const i = base.users.findIndex((x) => x.id === u.id);
    base.users = i >= 0 ? base.users.map((x) => (x.id === u.id ? u : x)) : [...base.users, u];
    if (base.me?.id === u.id) base.me = u;
  } else if (path.startsWith("/categories")) {
    const list = base.categories ?? [];
    if (method === "DELETE") base.categories = list.filter((c) => c.id !== id);
    else if (obj && "key" in obj) {
      const c = obj as CategoryDef;
      base.categories = list.some((x) => x.id === c.id) ? list.map((x) => (x.id === c.id ? c : x)) : [...list, c];
    }
  } else if (!path.startsWith("/users")) {
    return;
  }
  rebuild();
  void persist();
  dataChanged();
  schedule(PUSH_DELAY_MS);
}

// ------------------------------------------------------------------ sincronizzazione

let running: Promise<void> | null = null;
let again = false;
let timer: ReturnType<typeof setTimeout> | null = null;

function schedule(ms: number) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    void syncNow();
  }, ms);
}

/** Avvia una sincronizzazione (o ne accoda un'altra se ce n'è già una in corso). */
export function syncNow(opts: { full?: boolean } = {}): Promise<void> {
  if (opts.full) forceFull = true;
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    do {
      again = false;
      await runSync();
    } while (again);
  })().finally(() => {
    running = null;
  });
  return running;
}

let forceFull = false;

async function runSync() {
  if (!base || !getToken() || status.phase !== "ready") return;
  setStatus({ syncing: true });
  try {
    await push();
    await pull();
    setStatus({ online: true, error: null, needsLogin: false, syncedAt: base.synced_at });
  } catch (e) {
    if (e instanceof NetworkError) setStatus({ online: false, error: null });
    else if (e instanceof ApiError && e.status === 401 && meta.display) await endDisplay(true);
    else if (e instanceof ApiError && e.status === 401) setStatus({ online: true, needsLogin: true, error: "Sessione scaduta: accedi di nuovo" });
    else setStatus({ online: true, error: e instanceof Error ? e.message : String(e) });
  } finally {
    setStatus({ syncing: false });
  }
}

async function push() {
  while (outbox.length && base) {
    const op = outbox[0];
    const path = remapPath(op.path);
    const body = remapBody(op.body);
    const res = await send(op.method, path, body, { "X-Mutation-Id": op.id });
    if (res.status === 401) throw new ApiError(401, await readError(res));
    if (res.status >= 500 || res.status === 408 || res.status === 429) throw new ApiError(res.status, await readError(res));

    if (res.ok) {
      const data = (await res.json().catch(() => null)) as { id?: number } | null;
      const realId = typeof data?.id === "number" ? data.id : undefined;
      if (op.temp !== undefined && realId !== undefined) meta.id_map[op.temp] = realId;
      // Si aggiorna subito la copia confermata: la prossima lettura dal server la correggerà se serve.
      try {
        apply(base, op.method, path, body, { me: base.me as User, newId: () => realId ?? 0, now: op.at });
      } catch {
        /* sarà allineata dal download */
      }
    } else {
      // Rifiutata dal server (permessi, dati non validi, elemento cancellato da altri): si scarta.
      const rejected: Rejected = { method: op.method, path: op.path, status: res.status, message: await readError(res), at: nowIso() };
      meta.rejected = [rejected, ...meta.rejected].slice(0, 20);
      rejectListeners.forEach((l) => l(rejected));
      forceFull = true;
    }
    outbox.shift();
    rebuild();
    await persist();
    setStatus({});
    dataChanged();
  }
}

async function pull() {
  if (!base) return;
  const since = forceFull ? 0 : base.cursor;
  const res = await send("GET", `/sync?since=${since}`);
  if (!res.ok) throw new ApiError(res.status, await readError(res));
  const data = (await res.json()) as SyncResponse;
  if (!base) return;
  const before = JSON.stringify({ ...base, synced_at: null });
  mergeSync(base, data);
  forceFull = false;
  meta.user_id = data.me.id;
  meta.display = !!data.display;
  const changed = JSON.stringify({ ...base, synced_at: null }) !== before;
  if (changed) rebuild();
  await persist();
  if (changed) dataChanged();
}

// ------------------------------------------------------------------ sessione

let started = false;

/** Avvio: carica la copia locale e decide cosa mostrare (accesso, configurazione, app). */
export async function initSession() {
  if (serverUrl() === null) return setStatus({ phase: "connect" });
  setStatus({ phase: "loading" });
  const displayKey = takeDisplayKey();

  try {
    const [b, o, m] = await Promise.all([idbGet<Replica>("base"), idbGet<Op[]>("outbox"), idbGet<Meta>("meta")]);
    if (m && m.server === serverKey()) {
      meta = m;
      base = b ?? null;
      outbox = o ?? [];
    } else if (m) {
      await wipeLocal(); // dati di un altro server
    }
  } catch (e) {
    console.warn("EasyFlow: archivio locale non disponibile", e);
  }

  // Collegamento di uno schermo in ufficio («/schermo#k=…»): se la chiave è nuova, si riparte da zero.
  if (displayKey && displayKey !== getToken()) {
    await wipeLocal();
    setToken(displayKey);
  }

  startTimers();
  if (getToken() && base?.me) {
    rebuild();
    setStatus({ phase: "ready", syncedAt: base.synced_at });
    void syncNow();
    return;
  }
  await checkServer();
}

/** Legge la chiave di uno schermo dall'indirizzo e la toglie subito (resta solo nell'archivio locale). */
function takeDisplayKey(): string | null {
  if (typeof location === "undefined") return null;
  const m = location.hash.match(/(?:^#|&)k=(efk_[A-Za-z0-9]+)/);
  if (!m) return null;
  history.replaceState(null, "", location.pathname + location.search);
  return m[1];
}

/** Primo contatto col server: serve la configurazione iniziale o l'accesso? */
export async function checkServer() {
  setStatus({ phase: "loading" });
  try {
    const s = await net<{ needs_setup: boolean }>("GET", "/setup");
    if (s.needs_setup) return setStatus({ phase: "setup" });
    if (getToken()) {
      // Token salvato ma nessuna copia locale: si prova a scaricare i dati.
      base = emptyReplica();
      setStatus({ phase: "ready" });
      await syncNow({ full: true });
      if (status.needsLogin || !base?.me) return toLogin();
      return;
    }
    toLogin();
  } catch {
    setStatus({ phase: "unreachable" });
  }
}

/**
 * Il dispositivo smette di essere uno schermo in ufficio: chiave e dati locali vengono cancellati e si torna
 * all'accesso. Succede da solo quando la chiave è stata revocata, oppure a mano dalla pagina /schermo.
 */
async function endDisplay(revoked: boolean) {
  setToken(null);
  await wipeLocal();
  dataChanged();
  setStatus({ phase: "login", needsLogin: false, error: null, syncedAt: null, displayRevoked: revoked });
}

export const leaveDisplay = () => endDisplay(false);

function toLogin() {
  setToken(null);
  setStatus({ phase: "login", needsLogin: false, error: null });
}

/** Dopo accesso o configurazione: salva la sessione e scarica i dati. */
async function startSession(user: User, token: string) {
  if (meta.user_id !== null && meta.user_id !== user.id) await wipeLocal(); // altro utente su questo dispositivo
  setToken(token);
  meta.user_id = user.id;
  meta.display = false;
  meta.server = serverKey();
  if (!base) base = emptyReplica();
  base.me = user;
  rebuild();
  setStatus({ phase: "ready", needsLogin: false, error: null, displayRevoked: false });
  await syncNow({ full: outbox.length === 0 });
}

/** Secondo passaggio dell'accesso: serve il codice, oppure la verifica è da configurare con il codice QR. */
export type OtpChallenge = { otp: "required" } | { otp: "setup"; secret: string; qr: string | null; uri: string };

/**
 * Accesso. Senza `code` il server chiede il secondo passaggio (codice dell'app di autenticazione, o la sua
 * configurazione al primo accesso): la sessione si apre solo con il codice giusto. Restituisce la richiesta del
 * server, oppure `null` quando l'accesso è fatto.
 */
export async function login(email: string, password: string, code?: string): Promise<OtpChallenge | null> {
  const r = await net<{ user: User; token: string } | OtpChallenge>("POST", "/auth/login", { email, password, code });
  if ("otp" in r) return r;
  await startSession(r.user, r.token);
  return null;
}

/** Primo avvio: crea l'amministratore; l'accesso si completa configurando la verifica in due passaggi. */
export async function setup(body: Record<string, unknown>): Promise<OtpChallenge> {
  return net<OtpChallenge>("POST", "/setup", body);
}

/** Esce e cancella i dati locali di questo dispositivo. */
export async function logout() {
  try {
    await send("POST", "/auth/logout", {});
  } catch {
    /* offline: il token scadrà da solo */
  }
  setToken(null);
  await wipeLocal();
  (await import("../zammadDirect")).disableDirect();
  dataChanged();
  setStatus({ syncedAt: null, error: null, needsLogin: false });
  await checkServer();
}

/** Cambia server (app desktop): i dati locali del server precedente vengono cancellati. */
export async function resetForServerChange() {
  setToken(null);
  await wipeLocal();
  (await import("../zammadDirect")).disableDirect();
  dataChanged();
}

/** Svuota l'elenco delle modifiche rifiutate. */
export function clearRejected() {
  meta.rejected = [];
  void persist();
  setStatus({});
}

function startTimers() {
  if (started || typeof window === "undefined") return;
  started = true;
  setInterval(() => void syncNow(), SYNC_EVERY_MS);
  window.addEventListener("online", () => {
    setStatus({ online: true });
    void syncNow();
  });
  window.addEventListener("offline", () => setStatus({ online: false }));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void syncNow();
  });
}
