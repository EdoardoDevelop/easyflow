// Assistente di EasyFlow: preferenze personali (modalità, modello, efficienza, fonti), stato della chiave di Claude e
// copia della chiave su questo dispositivo per usarlo anche a server spento.
//
// Le preferenze e la chiave stanno sul server, per persona (server/src/ai.rs: la chiave cifrata non torna mai indietro).
// Ogni dispositivo tiene l'ultima copia delle preferenze per funzionare offline; la chiave sul dispositivo la scrive la
// persona stessa, solo dove vuole usare l'assistente quando il server non risponde.

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { net } from "../local/sync";
import { isDesktop } from "../config";

export type AiMode = "advise" | "confirm" | "auto";
export type AiEffort = "low" | "medium" | "high" | "xhigh" | "max";
export type AiEngine = "api" | "claude_code" | "agy";
export type AiSource = "lavori" | "giornata" | "ticket" | "calendario" | "email" | "todo";

export interface AiPrefs {
  /** Assistente acceso per questa persona. */
  enabled: boolean;
  /** Chi risponde: Claude con la chiave personale, oppure Claude Code o Antigravity installati sul PC (app desktop). */
  engine: AiEngine;
  /** Modello per Claude Code (opus, sonnet, haiku o un nome completo) e per Antigravity (da `agy models`); vuoto = il suo. */
  cli_model: string;
  mode: AiMode;
  model: string;
  effort: AiEffort;
  /** Consiglia la giornata (una volta al giorno, alla prima apertura). */
  plan: boolean;
  /** Fonti che l'assistente può leggere. */
  sources: Record<AiSource, boolean>;
  /** L'assistente è la pagina iniziale: il cuore di EasyFlow. */
  home: boolean;
  /** Cose da sapere su di te e sul tuo lavoro, scritte da te. */
  about: string;
}

export interface AiState {
  has_key: boolean;
  key_hint: string;
  prefs: AiPrefs;
}

export const MODELS: { id: string; label: string; hint: string; fallbacks: boolean }[] = [
  { id: "claude-opus-5-5", label: "Claude Opus 5.5", hint: "Consigliato: il migliore per pianificare e agire sui dati", fallbacks: true },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", hint: "Più veloce e costa la metà", fallbacks: true },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", hint: "Il più rapido ed economico, per domande semplici", fallbacks: false },
  { id: "claude-fable-5-2", label: "Claude Fable 5.2", hint: "Il più capace, più lento e costoso", fallbacks: true },
];

export const ENGINES: { id: AiEngine; label: string; hint: string; desktop?: boolean }[] = [
  { id: "api", label: "Claude (chiave API)", hint: "Funziona ovunque, anche nel browser e sul telefono; consumi sulla tua chiave" },
  {
    id: "claude_code",
    label: "Claude Code",
    hint: "Usa Claude Code installato su questo PC, con il tuo abbonamento Claude",
    desktop: true,
  },
  {
    id: "agy",
    label: "Antigravity (agy)",
    hint: "Usa la CLI di Antigravity installata su questo PC, con il tuo account Google",
    desktop: true,
  },
];

/** Modelli proposti per Claude Code (accetta anche i nomi completi). */
export const CLAUDE_CODE_MODELS = [
  { id: "", label: "Il suo predefinito" },
  { id: "opus", label: "Opus" },
  { id: "sonnet", label: "Sonnet" },
  { id: "haiku", label: "Haiku" },
];

export const EFFORTS: { id: AiEffort; label: string; hint: string }[] = [
  { id: "low", label: "Bassa", hint: "Risposte rapide, consuma meno" },
  { id: "medium", label: "Media", hint: "Equilibrio tra velocità e cura" },
  { id: "high", label: "Alta", hint: "Ragiona di più prima di rispondere" },
  { id: "xhigh", label: "Molto alta", hint: "Per piani e analisi impegnativi" },
  { id: "max", label: "Massima", hint: "Il massimo della cura, lento e costoso" },
];

export const MODES: { id: AiMode; label: string; hint: string }[] = [
  { id: "advise", label: "Solo consigli", hint: "Legge e consiglia, non modifica nulla" },
  { id: "confirm", label: "Chiede conferma", hint: "Propone le modifiche e le fa solo se confermi" },
  { id: "auto", label: "Autonomo", hint: "Fa da solo le modifiche che servono e te le elenca" },
];

export const SOURCES: { id: AiSource; label: string }[] = [
  { id: "lavori", label: "Lavori e cose da fare" },
  { id: "giornata", label: "La mia giornata" },
  { id: "ticket", label: "Ticket di Zammad" },
  { id: "calendario", label: "Calendario di Outlook" },
  { id: "email", label: "Email da leggere" },
  { id: "todo", label: "Elenchi di Microsoft To Do" },
];

export const DEFAULT_PREFS: AiPrefs = {
  enabled: true,
  // Nell'app desktop si parte da Claude Code (abbonamento, nessuna chiave); altrove resta la chiave API.
  engine: isDesktop ? "claude_code" : "api",
  cli_model: "",
  mode: "confirm",
  model: "claude-opus-5-5",
  effort: "medium",
  plan: true,
  sources: { lavori: true, giornata: true, ticket: true, calendario: true, email: true, todo: true },
  home: false,
  about: "",
};

/** Preferenze lette dal server o dalla copia locale: valori sconosciuti → quelli predefiniti. */
export function parsePrefs(v: unknown): AiPrefs {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  const pick = <T extends string>(x: unknown, list: { id: T }[], d: T): T => (list.some((i) => i.id === x) ? (x as T) : d);
  const src = o.sources && typeof o.sources === "object" ? (o.sources as Record<string, unknown>) : {};
  const sources = { ...DEFAULT_PREFS.sources };
  for (const s of SOURCES) if (typeof src[s.id] === "boolean") sources[s.id] = src[s.id] as boolean;
  return {
    enabled: typeof o.enabled === "boolean" ? o.enabled : DEFAULT_PREFS.enabled,
    engine: pick(o.engine, ENGINES, DEFAULT_PREFS.engine),
    cli_model: typeof o.cli_model === "string" ? o.cli_model.trim().slice(0, 100) : "",
    mode: pick(o.mode, MODES, DEFAULT_PREFS.mode),
    model: pick(o.model, MODELS, DEFAULT_PREFS.model),
    effort: pick(o.effort, EFFORTS, DEFAULT_PREFS.effort),
    plan: typeof o.plan === "boolean" ? o.plan : DEFAULT_PREFS.plan,
    sources,
    home: typeof o.home === "boolean" ? o.home : DEFAULT_PREFS.home,
    about: typeof o.about === "string" ? o.about.slice(0, 2000) : "",
  };
}

/** Stesso controllo del server (`check_key` in server/src/ai.rs): null se va bene. */
export function aiKeyError(raw: string): string | null {
  const k = raw.trim();
  if (!k) return "Incolla la chiave";
  if (!k.startsWith("sk-ant-") || k.length < 30 || k.length > 300 || !/^[\x21-\x7e]+$/.test(k))
    return "Chiave di Claude non valida: deve iniziare con sk-ant- (Claude Console → API keys)";
  return null;
}

// ---------------------------------------------------------------- copia locale

const stateKey = (uid: number) => `ef_ai_state_${uid}`;
const deviceKeyKey = (uid: number) => `ef_ai_key_${uid}`;

function readLS(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeLS(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* archiviazione non disponibile */
  }
}

export function cachedState(uid: number): AiState | null {
  const raw = readLS(stateKey(uid));
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    return { has_key: !!v.has_key, key_hint: String(v.key_hint ?? ""), prefs: parsePrefs(v.prefs) };
  } catch {
    return null;
  }
}

function toState(v: { has_key?: boolean; key_hint?: string; prefs?: unknown }, uid: number): AiState {
  const s: AiState = { has_key: !!v.has_key, key_hint: v.key_hint ?? "", prefs: parsePrefs(v.prefs) };
  writeLS(stateKey(uid), JSON.stringify(s));
  return s;
}

/** Chiave di Claude salvata su questo dispositivo (per usare l'assistente a server spento). */
export const deviceKey = (uid: number) => readLS(deviceKeyKey(uid));
export const setDeviceKey = (uid: number, key: string | null) => writeLS(deviceKeyKey(uid), key ? key.trim() : null);

/** Stato dell'assistente: dal server quando risponde, altrimenti l'ultima copia di questo dispositivo. */
export function useAi(uid: number) {
  return useQuery({
    queryKey: ["ai", uid],
    queryFn: async () => {
      try {
        return toState(await net<AiState>("GET", "/ai"), uid);
      } catch (e) {
        const c = cachedState(uid);
        if (c) return c;
        throw e;
      }
    },
    initialData: () => cachedState(uid) ?? undefined,
    staleTime: 60_000,
  });
}

/** Motore usato davvero qui: Claude Code e Antigravity solo nell'app desktop (altrove si ripiega sulla chiave). */
export function engineHere(s: AiState): AiEngine {
  return s.prefs.engine !== "api" && !isDesktop ? "api" : s.prefs.engine;
}

/** Configurato: acceso e con un motore utilizzabile qui (motore del PC, o una chiave sul server o sul dispositivo). */
export const aiReady = (s: AiState | undefined, uid: number) =>
  !!s && s.prefs.enabled && (engineHere(s) !== "api" || s.has_key || !!deviceKey(uid));

export function useAiActions(uid: number) {
  const qc = useQueryClient();
  const set = (s: AiState) => qc.setQueryData(["ai", uid], s);
  return {
    savePrefs: async (prefs: AiPrefs) => set(toState(await net<AiState>("PUT", "/ai/prefs", prefs), uid)),
    saveKey: async (key: string) => set(toState(await net<AiState>("PUT", "/ai/key", { key: key.trim() }), uid)),
    deleteKey: async () => set(toState(await net<AiState>("DELETE", "/ai/key"), uid)),
  };
}
