// Gli strumenti del server MCP di EasyFlow (progetti, traguardi, attività, ore, clienti, modifiche in blocco, panoramiche)
// offerti anche dal ponte dell'app desktop, così «Collega a Claude» dà a Claude tutto EasyFlow con un solo collegamento.
// Si chiamano su `POST /mcp` con l'accesso di chi usa l'app; l'elenco resta in copia per quando il server è spento.

import { apiUrl } from "../config";
import { authHeaders } from "../local/sync";
import { ToolError, type ToolDef } from "./tools";

interface McpTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema: ToolDef["input_schema"];
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
}

const CACHE = "ef_ai_server_tools";
let seq = 0;

/** L'indirizzo `/mcp` del server (accanto a `/api`). */
const mcpUrl = () => apiUrl("").replace(/\/api$/, "/mcp");

async function rpc(method: string, params: unknown): Promise<Record<string, unknown>> {
  const res = await fetch(mcpUrl(), {
    method: "POST",
    headers: { ...authHeaders(), "Content-Type": "application/json", Accept: "application/json" },
    credentials: "omit",
    cache: "no-store",
    body: JSON.stringify({ jsonrpc: "2.0", id: ++seq, method, params }),
  }).catch(() => {
    throw new ToolError("Il server EasyFlow non risponde: questo strumento richiede la connessione.");
  });
  if (!res.ok) throw new ToolError(`Il server EasyFlow ha risposto con un errore (${res.status})`);
  const body = (await res.json()) as { result?: Record<string, unknown>; error?: { message?: string } };
  if (body.error) throw new ToolError(body.error.message ?? "Errore del server EasyFlow");
  return body.result ?? {};
}

/** Riassunto breve dei campi per la conferma («nome: Rossi, stato: active»). */
function summary(input: Record<string, unknown>): string {
  return Object.entries(input)
    .map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : String(v)}`)
    .join(", ")
    .slice(0, 300);
}

function toDef(t: McpTool): ToolDef {
  const write = t.annotations?.readOnlyHint !== true;
  const destructive = t.annotations?.destructiveHint === true;
  return {
    name: t.name,
    description: t.description ?? t.title ?? t.name,
    input_schema: t.inputSchema,
    write,
    source: "lavori",
    // Eliminazioni (ore, traguardi, attività): sempre con il sì della persona, anche in «Fa da solo».
    mustConfirm: destructive ? (i) => i.elimina === true : undefined,
    describe: (i) => `${t.title ?? t.name}${Object.keys(i).length ? ` (${summary(i)})` : ""}`,
    run: async (input) => {
      const r = await rpc("tools/call", { name: t.name, arguments: input });
      const text = ((r.content as { type: string; text?: string }[] | undefined) ?? [])
        .map((c) => c.text ?? "")
        .join("\n")
        .trim();
      if (r.isError) throw new ToolError(text || "Errore dello strumento");
      try {
        return JSON.parse(text);
      } catch {
        return text;
      }
    },
  };
}

/** Gli strumenti del server; senza server, quelli dell'ultima volta (rispondono che serve la connessione). */
export async function loadServerTools(): Promise<ToolDef[]> {
  let list: McpTool[];
  try {
    list = ((await rpc("tools/list", {})).tools as McpTool[] | undefined) ?? [];
    try {
      localStorage.setItem(CACHE, JSON.stringify(list));
    } catch {
      /* pieno */
    }
  } catch {
    try {
      list = JSON.parse(localStorage.getItem(CACHE) ?? "[]") as McpTool[];
    } catch {
      list = [];
    }
  }
  return list.filter((t) => t && typeof t.name === "string" && t.inputSchema).map(toDef);
}
