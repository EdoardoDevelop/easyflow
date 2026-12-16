// L'assistente è davvero utilizzabile qui? Acceso non basta: Claude Code e Antigravity (il motore di serie è Claude
// Code) devono essere installati su questo PC, nell'app desktop, oppure collegati con l'account della persona sul
// server. Con la chiave API serve la chiave. Senza, menu e pagina «Assistente» non si vedono.

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { isDesktop } from "../config";
import { net } from "../local/sync";
import { aiReady, engineHere, useAi } from "./prefs";

interface ServerEngines {
  available: boolean;
  claude_code: boolean;
  agy: boolean;
}
interface LocalEngines {
  claude: string | null;
  agy: string | null;
}

export const SERVER_ENGINES_KEY = ["ai-server-engines"];
export const LOCAL_ENGINES_KEY = ["ai-local-engines"];

/** true / false, oppure undefined finché non si sa (in quel caso chi chiama decide come comportarsi). */
export function useAiConfigured(uid: number): boolean | undefined {
  const s = useAi(uid).data;
  const engine = s ? engineHere(s) : null;
  const cli = !!s?.prefs.enabled && engine !== null && engine !== "api";
  const server = useQuery({
    queryKey: SERVER_ENGINES_KEY,
    queryFn: () => net<ServerEngines>("GET", "/ai/server-engines"),
    enabled: cli,
    staleTime: 60_000,
    retry: false,
  });
  const local = useQuery({
    queryKey: LOCAL_ENGINES_KEY,
    queryFn: async () => (await import("@tauri-apps/api/core")).invoke<LocalEngines>("ai_engines"),
    enabled: cli && isDesktop,
    staleTime: 60_000,
    retry: false,
  });
  if (!s) return undefined;
  if (!aiReady(s, uid)) return false;
  if (!cli) return true;
  const here = isDesktop && !!(engine === "claude_code" ? local.data?.claude : local.data?.agy);
  const there = !!server.data?.available && !!(engine === "claude_code" ? server.data.claude_code : server.data.agy);
  if (here || there) return true;
  // Finché una delle due risposte manca non si può dire di no (a server spento conta solo il PC).
  if (local.isLoading || (server.isLoading && !server.isError)) return undefined;
  return false;
}

/** Dopo aver collegato o tolto un motore: si ricontrolla subito. */
export function useRecheckAi() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: SERVER_ENGINES_KEY });
    void qc.invalidateQueries({ queryKey: LOCAL_ENGINES_KEY });
  };
}
