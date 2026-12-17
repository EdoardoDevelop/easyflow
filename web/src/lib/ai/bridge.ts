// Ponte MCP dell'app desktop: Claude Code e Antigravity chiamano gli strumenti dell'assistente attraverso l'app
// (desktop/src-tauri/src/ai.rs → evento `ai-tool-call`), che li esegue qui sulla copia locale e risponde con
// `ai_tool_result`. Valgono la modalità e le fonti scelte dalla persona. Durante un turno della chat di EasyFlow le
// modifiche, in «Chiede conferma», aspettano il sì nella chat; chiamate da Claude fuori dalla chat non chiedono conferma
// (la chiede Claude), tranne email al cliente ed eliminazioni (`mustConfirm`), con una finestra di conferma.

import type { User } from "../api";
import { isDesktop } from "../config";
import { ask } from "../../components/confirm";
import { execTool } from "./agent";
import { toolsFor, type ToolDef } from "./tools";
import { loadServerTools } from "./serverTools";
import type { AiState } from "./prefs";

let current: { me: User; state: AiState } | null = null;
let turn: {
  confirm: (label: string, tool: string) => Promise<boolean>;
  readOnly: boolean;
  /** Le modifiche fatte durante il turno, per mostrarle nella chat. */
  actions?: Record<string, { label: string; outcome: "done" | "refused" | "error"; detail?: string }>;
} | null = null;
let listening = false;
/** Gli strumenti del server MCP (progetti, ore, clienti, ...): con questi Claude ha tutto EasyFlow. */
let serverTools: ToolDef[] = [];

export function setBridgeTurn(t: typeof turn) {
  turn = t;
}

const tools = () => (current ? toolsFor(current.state.prefs.mode, current.state.prefs.sources, turn?.readOnly, serverTools) : []);

/** Aggiorna persona e preferenze; al primo uso si mette in ascolto. Solo nell'app desktop. */
export async function updateBridge(me: User | null, state: AiState | null) {
  if (!isDesktop) return;
  current = me && state && state.prefs.enabled ? { me, state } : null;
  const { invoke } = await import("@tauri-apps/api/core");
  if (current) serverTools = await loadServerTools();
  const list = current
    ? toolsFor(current.state.prefs.mode, current.state.prefs.sources, false, serverTools).map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.input_schema,
      }))
    : [];
  await invoke("ai_tools_register", { tools: list }).catch(() => undefined);
  if (listening) return;
  listening = true;
  const { listen } = await import("@tauri-apps/api/event");
  await listen<{ call_id: number; name: string; arguments: unknown }>("ai-tool-call", async (e) => {
    const { call_id, name, arguments: args } = e.payload;
    let text = "L'assistente di EasyFlow è spento o nessuno ha fatto l'accesso.";
    let isError = true;
    if (current) {
      const confirm =
        turn?.confirm ?? ((label: string) => ask({ title: "Modifica proposta dall'assistente", message: label, confirmLabel: "Conferma" }));
      // Claude per desktop e Claude Code fuori dalla chat di EasyFlow chiedono già il permesso da sé: qui niente seconda
      // conferma per inserire e modificare. Restano «Solo consigli» e il sì per email al cliente ed eliminazioni.
      const mode = !turn && current.state.prefs.mode === "confirm" ? "auto" : current.state.prefs.mode;
      const r = await execTool(tools(), name, args ?? {}, current.me, mode, confirm);
      text = r.text;
      isError = r.isError;
      if (r.outcome && turn?.actions)
        turn.actions[`pc${call_id}`] = { label: r.label, outcome: r.outcome, detail: r.isError ? r.text : undefined };
    }
    await invoke("ai_tool_result", { callId: call_id, text, isError }).catch(() => undefined);
  });
}
