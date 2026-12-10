// Motori dell'assistente installati sul PC (solo app desktop): Claude Code e Antigravity (agy). Un processo per turno
// avviato dall'app (desktop/src-tauri/src/ai.rs); i dati di EasyFlow li leggono e modificano con gli strumenti
// dell'assistente attraverso il ponte MCP (bridge.ts), con le stesse conferme della chat.

import type { User } from "../api";
import type { AiState } from "./prefs";
import { engineHere } from "./prefs";
import { setBridgeTurn } from "./bridge";
import type { Conversation, Msg, TurnEvents } from "./agent";

interface Reply {
  text: string;
  session: string | null;
}

/** Testo semplice dei messaggi (per riprendere con un motore del PC una conversazione nata altrove). */
function plainHistory(messages: Msg[]): string {
  const out: string[] = [];
  for (const m of messages) {
    const text =
      typeof m.content === "string"
        ? m.content
        : (m.content ?? [])
            .filter((b) => b.type === "text")
            .map((b) => (b as { text: string }).text)
            .join("");
    if (text.trim()) out.push(`${m.role === "user" ? "Persona" : "Assistente"}: ${text.trim().slice(0, 2000)}`);
  }
  return out.slice(-12).join("\n\n");
}

export async function runCliTurn(
  conv: Conversation,
  userContent: string,
  ctx: { me: User; state: AiState; system: string; readOnly?: boolean },
  ev: TurnEvents,
): Promise<Conversation> {
  const { invoke } = await import("@tauri-apps/api/core");
  const { listen } = await import("@tauri-apps/api/event");
  const engine = engineHere(ctx.state);
  const prefs = ctx.state.prefs;
  // Cambiato motore: nuova sessione, con il riassunto di quanto detto finora.
  const session = conv.engine === engine ? conv.session : undefined;
  let prompt = userContent;
  if (!session && conv.messages.length) prompt = `Conversazione finora:\n\n${plainHistory(conv.messages)}\n\n---\n\n${userContent}`;

  let c: Conversation = { ...conv, messages: [...conv.messages, { role: "user", content: userContent }], actions: { ...conv.actions } };
  if (!c.title) c.title = userContent.slice(0, 60);
  ev.onStep(c);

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
  setBridgeTurn({ confirm: ev.confirm, readOnly: !!ctx.readOnly });
  try {
    const r = await invoke<Reply>("ai_cli_turn", {
      turn,
      engine,
      prompt,
      system: ctx.system,
      model: prefs.cli_model,
      effort: prefs.effort,
      session: session ?? null,
    });
    c = {
      ...c,
      engine,
      session: r.session ?? undefined,
      messages: [...c.messages, { role: "assistant", content: [{ type: "text", text: r.text }] }],
      updated: new Date().toISOString(),
    };
    ev.onStep(c);
    return c;
  } catch (e) {
    throw new Error(typeof e === "string" ? e : e instanceof Error ? e.message : String(e));
  } finally {
    setBridgeTurn(null);
    off();
    ev.signal?.removeEventListener("abort", stop);
  }
}
