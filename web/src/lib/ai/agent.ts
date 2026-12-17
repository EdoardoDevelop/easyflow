// Motore dell'assistente: sceglie la strada (server EasyFlow o, a server spento, direttamente Claude con la chiave di
// questo dispositivo), fa girare il ciclo con gli strumenti e chiede conferma delle modifiche quando serve.
// La cronologia passata a Claude si allunga soltanto (mai riscritta): così il ragionamento resta valido tra i turni.

import Anthropic from "@anthropic-ai/sdk";
import type { User } from "../api";
import { apiUrl, getToken } from "../config";
import { getStatus, net } from "../local/sync";
import { fmtLongDate } from "../dates";
import { idbGet, idbSet } from "../local/idb";
import { MODELS, deviceKey, engineHere, type AiEngine, type AiPrefs, type AiState } from "./prefs";
import { ToolError, apiTools, checkInput, toolsFor, type ToolDef } from "./tools";
import { runCliTurn } from "./cli";
import type { ChatImage } from "./images";
import type { TurnUsage } from "./usage";

export type Msg = Anthropic.Beta.BetaMessageParam;

/** Il messaggio della persona: solo testo, o le foto e poi il testo. */
export function userMessage(text: string, images: ChatImage[] = []): Msg {
  if (!images.length) return { role: "user", content: text };
  return {
    role: "user",
    content: [
      ...images.map((i) => ({
        type: "image" as const,
        source: { type: "base64" as const, media_type: i.media_type as "image/jpeg", data: i.data },
      })),
      { type: "text" as const, text: text || "Guarda la foto." },
    ],
  };
}

/** Titolo di una conversazione nuova dal primo messaggio. */
export const titleFrom = (text: string, images: ChatImage[] = []) => (text.trim() ? text.slice(0, 60) : images.length ? "Foto" : "");

export interface Conversation {
  id: string;
  title: string;
  created: string;
  updated: string;
  messages: Msg[];
  /** Esito delle azioni (id del tool_use → testo), per mostrarle nella chat. */
  actions: Record<string, { label: string; outcome: "done" | "refused" | "error"; detail?: string }>;
  /** Motore del PC (Claude Code, Antigravity): la sua sessione, ripresa al messaggio dopo. */
  engine?: AiEngine;
  /** Dove gira il motore: sul PC (app desktop) o sul server. */
  where?: "pc" | "server";
  session?: string;
  /** Consumo delle risposte di Claude Code (indice del messaggio → passi e token). */
  usage?: Record<string, TurnUsage>;
}

export type Route = "server" | "device";

export interface TurnEvents {
  /** Testo in arrivo (si accumula). */
  onText: (delta: string) => void;
  onThinking?: (delta: string) => void;
  /** Un passo del ciclo è finito: la conversazione è stata aggiornata. */
  onStep: (c: Conversation) => void;
  /** Modifica da confermare (modalità «Chiede conferma»). */
  confirm: (label: string, tool: string) => Promise<boolean>;
  onRoute?: (r: Route) => void;
  signal?: AbortSignal;
}

// ---------------------------------------------------------------- client

/** Verso il server EasyFlow: passano solo le intestazioni ammesse, con l'accesso della persona. */
const proxyFetch: typeof fetch = (input, init) => {
  const h = new Headers(init?.headers);
  const out = new Headers();
  for (const k of ["content-type", "accept", "anthropic-version", "anthropic-beta"]) {
    const v = h.get(k);
    if (v) out.set(k, v);
  }
  const t = getToken();
  if (t) out.set("authorization", `Bearer ${t}`);
  return fetch(input, { ...init, headers: out, credentials: "omit" });
};

function serverClient() {
  return new Anthropic({
    apiKey: "easyflow",
    baseURL: new URL(apiUrl("/ai"), location.href).href,
    dangerouslyAllowBrowser: true,
    fetch: proxyFetch,
    maxRetries: 1,
  });
}

function deviceClient(key: string) {
  return new Anthropic({ apiKey: key, dangerouslyAllowBrowser: true, maxRetries: 2 });
}

/** Strade possibili, nell'ordine in cui provarle. */
export function routes(state: AiState, uid: number): Route[] {
  const dev = deviceKey(uid);
  const out: Route[] = [];
  if (state.has_key && getStatus().online) out.push("server");
  if (dev) out.push("device");
  if (state.has_key && !out.includes("server")) out.push("server");
  return out;
}

// ---------------------------------------------------------------- istruzioni

export function systemPrompt(me: User, prefs: AiPrefs, team: string): string {
  const mode =
    prefs.mode === "advise"
      ? "Sei in modalità «Solo consigli»: non hai strumenti per modificare i dati. Se una modifica sarebbe utile, proponila a parole indicando il lavoro."
      : prefs.mode === "confirm"
        ? "Sei in modalità «Chiede conferma»: quando una modifica è utile o richiesta usa lo strumento; la persona vedrà la proposta e la confermerà o rifiuterà. Se rifiuta, non riproporla uguale."
        : "Sei in modalità «Autonomo»: fai direttamente le modifiche necessarie per ciò che ti viene chiesto, senza chiedere il permesso per ognuna, ma non inventare lavori o cambi che la persona non ha chiesto né lasciato intendere. Alla fine elenca brevemente cosa hai cambiato.";
  return [
    `Sei l'assistente di EasyFlow, il programma con cui il team «${team || "EasyFlow"}» pianifica lavori, cose da fare, progetti e ticket. Parli con ${me.name}${me.title ? ` (${me.title})` : ""}, ruolo ${me.role}.`,
    `Oggi è ${fmtLongDate(new Date())}. Fuso orario: Europa/Roma.`,
    "Rispondi sempre in italiano, in modo diretto e pratico, come un collega esperto di pianificazione: frasi brevi, elenchi solo quando aiutano, niente premesse. Usa il Markdown (grassetto per i titoli dei lavori, elenchi puntati).",
    "Prima di consigliare o modificare, leggi i dati con gli strumenti: non inventare lavori, persone, clienti, ticket o appuntamenti. Indica i lavori con titolo e codice EF-<id>. Se una fonte che ti serve dà errore (server non raggiungibile, Microsoft 365 che non risponde) dillo in una riga e prosegui con il resto. Non citare le fonti spente o non attivate (per esempio la posta, se non arriva nessuna email): semplicemente non ci sono.",
    "Quando consigli, dai priorità a: scaduti e urgenti, scadenze di oggi, impegni in calendario (rispetta gli orari occupati), ticket in ritardo, cose bloccate da sbloccare. Tieni conto delle ore disponibili e di quanto è realistico fare in una giornata.",
    mode,
    prefs.about.trim() ? `Cose che ${me.name} vuole che tu sappia:\n${prefs.about.trim()}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export const PLAN_PROMPT =
  "Prepara la mia giornata di oggi. Leggi con gli strumenti i miei lavori, la mia giornata, i ticket e Microsoft 365 (calendario, To Do e, se arrivano, le email da leggere). Poi dammi:\n" +
  "1. **Prima di tutto**: le 3-5 cose più importanti da fare oggi, in ordine, ognuna con il perché in poche parole.\n" +
  "2. **Programma**: una scaletta oraria realistica che rispetta gli appuntamenti del calendario.\n" +
  "3. **Da tenere d'occhio**: scadenze dei prossimi giorni, ticket o messaggi che richiedono risposta, cose bloccate.\n" +
  "4. **Puoi rimandare**: ciò che può aspettare.\n" +
  "Sii concreto e breve: tutto deve stare in una schermata.";

// ---------------------------------------------------------------- ciclo

function paramsFor(prefs: AiPrefs, system: string, messages: Msg[], tools: ToolDef[]) {
  const model = MODELS.find((m) => m.id === prefs.model) ?? MODELS[0];
  const p: Anthropic.Beta.MessageCreateParamsStreaming = {
    model: model.id,
    max_tokens: 32000,
    stream: true,
    system,
    messages,
    tools: apiTools(tools),
    thinking: { type: "adaptive", display: "summarized" },
    output_config: { effort: prefs.effort },
    cache_control: { type: "ephemeral" },
  } as Anthropic.Beta.MessageCreateParamsStreaming;
  if (model.fallbacks) Object.assign(p, { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" });
  return p;
}

const isConnection = (e: unknown) => e instanceof Anthropic.APIConnectionError && !(e instanceof Anthropic.APIConnectionTimeoutError);

/** Messaggio d'errore comprensibile. */
export function errorText(e: unknown): string {
  if (e instanceof Anthropic.AuthenticationError) return "Claude ha rifiutato la chiave: controllala in Impostazioni → Assistente.";
  if (e instanceof Anthropic.PermissionDeniedError)
    return "La chiave non ha accesso a questo modello: scegline un altro in Impostazioni → Assistente.";
  if (e instanceof Anthropic.RateLimitError) return "Troppe richieste a Claude in poco tempo: riprova tra un minuto.";
  if (e instanceof Anthropic.BadRequestError) return `Richiesta rifiutata da Claude: ${e.message}`;
  if (e instanceof Anthropic.APIConnectionError) return "Claude non è raggiungibile: controlla la connessione a internet.";
  if (e instanceof Anthropic.APIError) return `Errore di Claude (${e.status ?? "rete"}): ${e.message}`;
  if (e instanceof Error && e.name === "AbortError") return "Interrotto.";
  return e instanceof Error ? e.message : String(e);
}

/**
 * Un turno: aggiunge il messaggio della persona e continua finché Claude non ha finito (strumenti compresi).
 * Restituisce la conversazione aggiornata.
 */
export async function runTurn(
  conv: Conversation,
  userContent: string,
  ctx: { me: User; state: AiState; team: string; readOnly?: boolean },
  ev: TurnEvents,
  images: ChatImage[] = [],
): Promise<Conversation> {
  const { me, state } = ctx;
  const prefs = state.prefs;
  if (engineHere(state) !== "api") {
    const system = systemPrompt(me, ctx.readOnly ? { ...prefs, mode: "advise" } : prefs, ctx.team);
    return runCliTurn(conv, userContent, { me, state, system, readOnly: ctx.readOnly }, ev, images);
  }
  const tools = toolsFor(prefs.mode, prefs.sources, ctx.readOnly);
  const system = systemPrompt(me, ctx.readOnly ? { ...prefs, mode: "advise" } : prefs, ctx.team);
  let c: Conversation = { ...conv, messages: [...conv.messages, userMessage(userContent, images)], actions: { ...conv.actions } };
  if (!c.title) c.title = titleFrom(userContent, images);
  ev.onStep(c);

  const order = routes(state, me.id);
  if (!order.length) throw new Error("Inserisci la tua chiave di Claude in Impostazioni → Assistente.");
  let route = 0;

  for (let step = 0; step < 25; step++) {
    let msg: Anthropic.Beta.BetaMessage | null = null;
    while (!msg) {
      const r = order[route];
      ev.onRoute?.(r);
      const client = r === "server" ? serverClient() : deviceClient(deviceKey(me.id)!);
      try {
        const stream = client.beta.messages.stream(paramsFor(prefs, system, c.messages, tools), { signal: ev.signal });
        stream.on("text", (d) => ev.onText(d));
        if (ev.onThinking) stream.on("thinking", (d) => ev.onThinking!(d));
        msg = await stream.finalMessage();
      } catch (e) {
        // Server spento a metà: si passa alla chiave del dispositivo, se c'è.
        if (isConnection(e) && route + 1 < order.length) {
          route++;
          continue;
        }
        throw e;
      }
    }
    c = {
      ...c,
      messages: [...c.messages, { role: "assistant", content: msg.content as Anthropic.Beta.BetaContentBlockParam[] }],
      updated: new Date().toISOString(),
    };
    ev.onStep(c);
    if (msg.stop_reason === "refusal") {
      ev.onText("\n\n_Claude non ha risposto a questa richiesta per le sue regole di sicurezza: prova a riformularla._");
      return c;
    }
    if (msg.stop_reason === "max_tokens") {
      ev.onText("\n\n_La risposta è stata troncata perché troppo lunga._");
      return c;
    }
    if (msg.stop_reason !== "tool_use") return c;

    const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
    for (const b of msg.content) {
      if (b.type !== "tool_use") continue;
      const r = await execTool(tools, b.name, b.input, me, prefs.mode, ev.confirm);
      results.push({ type: "tool_result", tool_use_id: b.id, content: r.text, is_error: r.isError });
      if (r.outcome) c.actions[b.id] = { label: r.label, outcome: r.outcome, detail: r.isError ? r.text : undefined };
    }
    c = { ...c, messages: [...c.messages, { role: "user", content: results }] };
    ev.onStep(c);
  }
  return c;
}

/** Esegue uno strumento con le regole della modalità: input controllato, conferma delle modifiche se richiesta. */
export async function execTool(
  tools: ToolDef[],
  name: string,
  rawInput: unknown,
  me: User,
  mode: AiPrefs["mode"],
  confirm: (label: string, tool: string) => Promise<boolean>,
): Promise<{ text: string; isError: boolean; label: string; outcome?: "done" | "refused" | "error" }> {
  const t = tools.find((x) => x.name === name);
  if (!t) return { text: `Strumento «${name}» non disponibile`, isError: true, label: name, outcome: "error" };
  const bad = checkInput(t, rawInput);
  if (bad) return { text: bad, isError: true, label: name, outcome: t.write ? "error" : undefined };
  const input = rawInput as Record<string, unknown>;
  let label = t.name;
  try {
    label = t.describe(input, { me });
  } catch {
    /* descrizione non disponibile */
  }
  const mustAsk = t.write && (mode === "confirm" || t.mustConfirm?.(input) === true);
  let question = label;
  if (mustAsk && t.confirmText) {
    try {
      question = await t.confirmText(input, { me });
    } catch (e) {
      return { text: e instanceof Error ? e.message : String(e), isError: true, label, outcome: "error" };
    }
  }
  if (mustAsk && !(await confirm(question, t.name))) {
    return {
      text: "La persona ha rifiutato questa modifica: non rifarla, chiedi se vuole qualcosa di diverso.",
      isError: false,
      label,
      outcome: "refused",
    };
  }
  try {
    const out = await t.run(input, { me });
    return { text: JSON.stringify(out ?? { ok: true }), isError: false, label, outcome: t.write ? "done" : undefined };
  } catch (e) {
    return { text: e instanceof ToolError || e instanceof Error ? e.message : String(e), isError: true, label, outcome: "error" };
  }
}

// ---------------------------------------------------------------- conversazioni salvate
// Uguali su web, PWA e app desktop: sul server (`/api/ai/chats`) e una copia sul dispositivo, così la chat funziona
// anche a VPS spenta. Le modifiche fatte senza server restano in coda e partono appena risponde; vince la più recente.

const chatsKey = (uid: number) => `ai_chats_${uid}`;
const pendingKey = (uid: number) => `ai_chats_pending_${uid}`;
type Pending = Record<string, "put" | "delete">;

async function localChats(uid: number): Promise<Conversation[]> {
  try {
    return ((await idbGet<Conversation[]>(chatsKey(uid))) ?? []).sort((a, b) => b.updated.localeCompare(a.updated));
  } catch {
    return [];
  }
}
const setLocal = (uid: number, list: Conversation[]) =>
  idbSet(chatsKey(uid), list.sort((a, b) => b.updated.localeCompare(a.updated)).slice(0, 200));
const pending = async (uid: number) => (await idbGet<Pending>(pendingKey(uid)).catch(() => undefined)) ?? {};

/** Le conversazioni su questo dispositivo (subito, anche senza server). */
export const loadChats = localChats;

let syncing: Promise<Conversation[]> | null = null;

/** Allinea con il server: manda le modifiche in coda, prende quelle fatte altrove. Senza server restano quelle locali. */
export function syncChats(uid: number): Promise<Conversation[]> {
  syncing ??= (async () => {
    try {
      await flush(uid);
      const remote = await net<{ id: string; title: string; updated: string; deleted: boolean }[]>("GET", "/ai/chats");
      const local = await localChats(uid);
      const byId = new Map(local.map((c) => [c.id, c]));
      const wait = await pending(uid);
      for (const r of remote) {
        const mine = byId.get(r.id);
        if (r.deleted) {
          if (mine && wait[r.id] !== "put") byId.delete(r.id);
          continue;
        }
        if (wait[r.id]) continue;
        if (!mine || r.updated > mine.updated) {
          const full = await net<Conversation>("GET", `/ai/chats/${r.id}`).catch(() => null);
          if (full?.messages) byId.set(r.id, full);
        }
      }
      // Conversazioni nate qui prima che ci fosse il server: si mandano.
      const known = new Set(remote.map((r) => r.id));
      const out = [...byId.values()];
      const extra = out.filter((c) => !known.has(c.id) && !wait[c.id]);
      if (extra.length) {
        await idbSet(pendingKey(uid), { ...wait, ...Object.fromEntries(extra.map((c) => [c.id, "put" as const])) });
        await setLocal(uid, out);
        await flush(uid);
      } else await setLocal(uid, out);
      return localChats(uid);
    } catch {
      return localChats(uid);
    } finally {
      syncing = null;
    }
  })();
  return syncing;
}

/** Manda al server le modifiche in coda; si ferma al primo errore di rete (riprova al prossimo giro). */
async function flush(uid: number) {
  const wait = await pending(uid);
  const ids = Object.keys(wait);
  if (!ids.length) return;
  const local = new Map((await localChats(uid)).map((c) => [c.id, c]));
  for (const id of ids) {
    if (wait[id] === "delete") await net("DELETE", `/ai/chats/${id}`);
    else {
      const c = local.get(id);
      if (c) {
        const r = await net<{ stale: boolean }>("PUT", `/ai/chats/${id}`, c);
        if (r.stale) {
          // Altrove è più recente (o è stata tolta): si riprende quella del server.
          const full = await net<Conversation>("GET", `/ai/chats/${id}`).catch(() => null);
          const rest = (await localChats(uid)).filter((x) => x.id !== id);
          await setLocal(uid, full?.messages ? [full, ...rest] : rest);
        }
      }
    }
    const now = await pending(uid);
    if (now[id] === wait[id]) delete now[id];
    await idbSet(pendingKey(uid), now);
  }
}

const queue = async (uid: number, id: string, op: "put" | "delete") => {
  await idbSet(pendingKey(uid), { ...(await pending(uid)), [id]: op });
  void flush(uid).catch(() => undefined);
};

export async function saveChat(uid: number, c: Conversation) {
  const list = (await localChats(uid)).filter((x) => x.id !== c.id);
  await setLocal(uid, [c, ...list]);
  await queue(uid, c.id, "put");
}

export async function renameChat(uid: number, c: Conversation, title: string): Promise<Conversation> {
  const next = { ...c, title: title.trim().slice(0, 200), updated: new Date().toISOString() };
  await saveChat(uid, next);
  return next;
}

export async function deleteChat(uid: number, id: string) {
  await setLocal(
    uid,
    (await localChats(uid)).filter((x) => x.id !== id),
  );
  await queue(uid, id, "delete");
}

export function newConversation(): Conversation {
  const now = new Date().toISOString();
  return {
    id: `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    title: "",
    created: now,
    updated: now,
    messages: [],
    actions: {},
  };
}

// ---------------------------------------------------------------- giornata consigliata

export interface DayPlan {
  day: string;
  text: string;
  at: string;
  conv: Conversation;
}

const planKey = (uid: number) => `ai_plan_${uid}`;

/** La giornata consigliata: una al giorno per persona (sul server), con la copia sul dispositivo. */
export const loadPlan = async (uid: number): Promise<DayPlan | null> => {
  const local = await idbGet<DayPlan>(planKey(uid)).catch(() => undefined);
  const remote = await net<DayPlan | null>("GET", "/ai/plan").catch(() => undefined);
  const best = remote && (!local || remote.at > local.at) ? remote : (local ?? null);
  if (best && best !== local) await idbSet(planKey(uid), best).catch(() => undefined);
  if (local && remote !== undefined && (!remote || local.at > remote.at)) void net("PUT", "/ai/plan", local).catch(() => undefined);
  return best;
};
export const savePlan = async (uid: number, p: DayPlan) => {
  await idbSet(planKey(uid), p);
  await net("PUT", "/ai/plan", p).catch(() => undefined);
};

/** Testo dell'ultima risposta dell'assistente. */
export function lastText(c: Conversation): string {
  for (let i = c.messages.length - 1; i >= 0; i--) {
    const m = c.messages[i];
    if (m.role !== "assistant" || typeof m.content === "string") continue;
    const t = m.content
      .filter((b) => b.type === "text")
      .map((b) => (b as { text: string }).text)
      .join("");
    if (t.trim()) return t;
  }
  return "";
}
