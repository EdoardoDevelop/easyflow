// Claude Code e Antigravity (agy) come motori dell'assistente, con l'abbonamento o l'account di chi li usa.
// Due strade, come in EasyIsland ed EasyMemory:
// - sul PC (solo app desktop, desktop/src-tauri/src/ai.rs): il programma installato sul PC, anche a VPS spenta;
// - sul server (browser, telefono, e app desktop senza il programma): il contenitore dell'agente
//   (server/src/agente.rs, agente/servizio.mjs) con l'account collegato in Impostazioni → Assistente.
// In entrambi i casi i dati arrivano dagli strumenti dell'assistente (tools.ts) eseguiti qui, con le stesse conferme.

import type { User } from "../api";
import { apiUrl, getToken, isDesktop } from "../config";
import type { AiState } from "./prefs";
import { engineHere } from "./prefs";
import { setBridgeTurn } from "./bridge";
import { execTool, titleFrom, userMessage, type Conversation, type Msg, type TurnEvents } from "./agent";
import type { ChatImage } from "./images";
import { toolsFor } from "./tools";
import { gotLimits, isUsage, type PlanLimits, type TurnUsage } from "./usage";

interface Reply {
  text: string;
  session: string | null;
  usage?: TurnUsage | null;
  /** Limiti del piano già normalizzati (dal server). */
  limits?: PlanLimits | null;
  /** `rate_limit_info` di Claude Code sul PC, così com'è. */
  rawLimits?: unknown;
}

/** Testo semplice dei messaggi (per riprendere una conversazione nata con un altro motore). */
function plainHistory(messages: Msg[]): string {
  const out: string[] = [];
  for (const m of messages) {
    const text =
      typeof m.content === "string"
        ? m.content
        : (m.content ?? [])
            .filter((b) => b.type === "text" || b.type === "image")
            .map((b) => (b.type === "image" ? "[foto] " : (b as { text: string }).text))
            .join("");
    if (text.trim()) out.push(`${m.role === "user" ? "Persona" : "Assistente"}: ${text.trim().slice(0, 2000)}`);
  }
  return out.slice(-12).join("\n\n");
}

const errText = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : String(e));
const missing = (msg: string) => /non è installato/.test(msg);

interface Ctx {
  me: User;
  state: AiState;
  system: string;
  readOnly?: boolean;
}

export async function runCliTurn(
  conv: Conversation,
  userContent: string,
  ctx: Ctx,
  ev: TurnEvents,
  images: ChatImage[] = [],
): Promise<Conversation> {
  const engine = engineHere(ctx.state) as "claude_code" | "agy";
  let c: Conversation = { ...conv, messages: [...conv.messages, userMessage(userContent, images)], actions: { ...conv.actions } };
  if (!c.title) c.title = titleFrom(userContent, images);
  if (!userContent.trim() && images.length) userContent = "Guarda la foto.";
  ev.onStep(c);

  // Sul PC se c'è il programma (app desktop), altrimenti sul server.
  let where: "pc" | "server" = isDesktop ? "pc" : "server";
  const promptFor = (w: typeof where) => {
    const session = conv.engine === engine && conv.where === w ? conv.session : undefined;
    const prompt =
      !session && conv.messages.length ? `Conversazione finora:\n\n${plainHistory(conv.messages)}\n\n---\n\n${userContent}` : userContent;
    return { session, prompt, images };
  };
  let r: Reply;
  try {
    r = await (where === "pc" ? onPc : onServer)(c, engine, promptFor(where), ctx, ev);
  } catch (e) {
    if (where !== "pc" || !missing(errText(e))) throw new Error(errText(e));
    where = "server";
    try {
      r = await onServer(c, engine, promptFor(where), ctx, ev);
    } catch (e2) {
      throw new Error(`${errText(e)} Sul server: ${errText(e2)}`);
    }
  }
  const usage = isUsage(r.usage) ? { ...c.usage, [String(c.messages.length)]: r.usage } : c.usage;
  c = {
    ...c,
    engine,
    where,
    session: r.session ?? undefined,
    messages: [...c.messages, { role: "assistant", content: [{ type: "text", text: r.text }] }],
    updated: new Date().toISOString(),
    ...(usage ? { usage } : {}),
  };
  if (r.limits || r.rawLimits) gotLimits(ctx.me.id, r.limits ?? null, r.rawLimits);
  ev.onStep(c);
  return c;
}

/** Riga di un passo del motore, mostrata nel testo mentre lavora. */
const stepLine = (name: string) =>
  `> ⚙ ${name
    .replace(/^mcp__easyflow__/, "")
    .replace(/^easyflow[/_]+/, "")
    .replace(/_/g, " ")}\n\n`;

// ---------------------------------------------------------------- sul PC (app desktop)

type Prompt = { session?: string; prompt: string; images: ChatImage[] };

async function onPc(c: Conversation, engine: string, p: Prompt, ctx: Ctx, ev: TurnEvents): Promise<Reply> {
  const { invoke } = await import("@tauri-apps/api/core");
  const { listen } = await import("@tauri-apps/api/event");
  const turn = `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  let shown = "";
  const off = await listen<{ turn: string; text: string }>("ai-cli-text", (e) => {
    if (e.payload.turn !== turn) return;
    const t = e.payload.text;
    if (t.startsWith(shown)) ev.onText(t.slice(shown.length));
    shown = t;
  });
  const stop = () => void invoke("ai_cli_stop", { turn });
  ev.signal?.addEventListener("abort", stop);
  setBridgeTurn({ confirm: ev.confirm, readOnly: !!ctx.readOnly, actions: c.actions });
  try {
    const r = await invoke<{ text: string; session: string | null; usage: TurnUsage | null; limits: unknown }>("ai_cli_turn", {
      turn,
      engine,
      prompt: p.prompt,
      system: ctx.system,
      model: ctx.state.prefs.cli_model,
      effort: ctx.state.prefs.effort,
      session: p.session ?? null,
      images: p.images,
    });
    return { text: r.text, session: r.session, usage: r.usage, rawLimits: r.limits ?? undefined };
  } finally {
    setBridgeTurn(null);
    off();
    ev.signal?.removeEventListener("abort", stop);
  }
}

// ---------------------------------------------------------------- sul server

const authHeaders = (): Record<string, string> => {
  const t = getToken();
  return { "content-type": "application/json", ...(t ? { authorization: `Bearer ${t}` } : {}) };
};

async function onServer(c: Conversation, engine: string, p: Prompt, ctx: Ctx, ev: TurnEvents): Promise<Reply> {
  const prefs = ctx.state.prefs;
  const tools = toolsFor(prefs.mode, prefs.sources, ctx.readOnly);
  const res = await fetch(apiUrl("/ai/turn"), {
    method: "POST",
    headers: authHeaders(),
    credentials: "omit",
    signal: ev.signal,
    body: JSON.stringify({
      engine,
      conversation: c.id,
      prompt: p.prompt,
      system: ctx.system,
      model: prefs.cli_model,
      effort: prefs.effort,
      session: p.session ?? null,
      images: p.images,
      tools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.input_schema })),
    }),
  }).catch((e) => {
    throw new Error(ev.signal?.aborted ? "Interrotto." : `Il server EasyFlow non risponde (${errText(e)})`);
  });
  if (!res.ok || !res.body) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.error ?? `Il server ha risposto con un errore (${res.status})`);
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  let text = "";
  let session: string | null = p.session ?? null;
  const emit = (s: string) => {
    text += s;
    ev.onText(s);
  };
  for (;;) {
    const { value, done } = await reader.read().catch((e) => {
      throw new Error(ev.signal?.aborted ? "Interrotto." : `Connessione con il server interrotta (${errText(e)})`);
    });
    if (done) break;
    buf += value;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let e: Record<string, unknown>;
      try {
        e = JSON.parse(line);
      } catch {
        continue;
      }
      if (e.t === "text" && typeof e.text === "string") emit(e.text);
      else if (e.t === "session" && typeof e.id === "string") session = e.id;
      else if (e.t === "step" && typeof e.name === "string") emit(`${text && !text.endsWith("\n\n") ? "\n\n" : ""}${stepLine(e.name)}`);
      else if (e.t === "tool") void answerTool(e, tools, ctx, ev, c);
      else if (e.t === "end") {
        if (typeof e.session === "string") session = e.session;
        if (typeof e.error === "string" && e.error && !text.trim()) throw new Error(e.error);
        const fin = typeof e.text === "string" ? e.text : "";
        return {
          text: text.trim() ? text : fin,
          session,
          usage: isUsage(e.usage) ? e.usage : null,
          limits: (e.limits as PlanLimits | null) ?? null,
        };
      }
    }
  }
  throw new Error("Il server ha chiuso la risposta prima della fine");
}

/** Uno strumento chiesto dal motore sul server: eseguito qui, esito al server. */
async function answerTool(e: Record<string, unknown>, tools: ReturnType<typeof toolsFor>, ctx: Ctx, ev: TurnEvents, c: Conversation) {
  const name = String(e.name ?? "");
  const r = await execTool(tools, name, e.arguments ?? {}, ctx.me, ctx.state.prefs.mode, ev.confirm);
  if (r.outcome) c.actions[String(e.call_id)] = { label: r.label, outcome: r.outcome, detail: r.isError ? r.text : undefined };
  await fetch(apiUrl("/ai/turn/tool"), {
    method: "POST",
    headers: authHeaders(),
    credentials: "omit",
    body: JSON.stringify({ call_id: e.call_id, text: r.text.slice(0, 1_500_000), is_error: r.isError }),
  }).catch(() => undefined);
}
