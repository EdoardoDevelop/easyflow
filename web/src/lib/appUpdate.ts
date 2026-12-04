// Aggiornamenti dell'app.
//
// - PWA e browser: l'interfaccia arriva dalla VPS. Quando lì c'è una versione nuova (il file index-*.js servito
//   cambia) si propone di ricaricare la pagina.
// - App desktop (Tauri): l'interfaccia è dentro l'eseguibile, quindi si aggiorna l'app intera. L'updater di Tauri
//   legge `latest.json` dall'ultima release GitHub, controlla la firma dell'installer con la chiave pubblica di
//   `tauri.conf.json`, lo installa e riavvia l'app.

import { useSyncExternalStore } from "react";
import { isDesktop } from "./config";
import { syncNow } from "./local/sync";

/** Versione di questa interfaccia (da `Cargo.toml`, la stessa del server e dell'app desktop). */
export const APP_VERSION: string = __APP_VERSION__;

/** Ogni quanto si controlla: la VPS è vicina e il controllo costa poco, GitHub meno spesso. */
const WEB_CHECK_MS = 10 * 60_000;
const DESKTOP_CHECK_MS = 6 * 3_600_000;
/** Primo controllo dell'app desktop poco dopo l'avvio, per non rallentare l'apertura. */
const DESKTOP_FIRST_CHECK_MS = 5_000;

export type UpdateState =
  | { kind: "none" }
  /** Nuova interfaccia sulla VPS: basta ricaricare. */
  | { kind: "web" }
  /** Nuova versione dell'app desktop. */
  | {
      kind: "desktop";
      version: string;
      notes: string;
      phase: "ready" | "downloading" | "installing" | "error";
      /** 0–1 durante il download, se la dimensione è nota. */
      progress: number | null;
      error?: string;
    };

interface Store {
  update: UpdateState;
  /** Controllo in corso (per il pulsante nelle impostazioni). */
  checking: boolean;
  /** Ultimo controllo concluso (ISO). */
  checkedAt: string | null;
  /** L'utente ha chiuso l'avviso con «Più tardi»: torna con la versione successiva o al prossimo avvio. */
  dismissed: string | null;
}

let store: Store = { update: { kind: "none" }, checking: false, checkedAt: null, dismissed: null };
const listeners = new Set<() => void>();

function set(patch: Partial<Store>) {
  store = { ...store, ...patch };
  for (const l of listeners) l();
}

export function useAppUpdate(): Store {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => store,
  );
}

/** Chiave dell'aggiornamento mostrato, per ricordare «Più tardi» solo per quella versione. */
function updateKey(u: UpdateState): string | null {
  if (u.kind === "web") return "web";
  if (u.kind === "desktop") return `desktop:${u.version}`;
  return null;
}

export function dismissUpdate() {
  set({ dismissed: updateKey(store.update) });
}

export function isDismissed(s: Store): boolean {
  return s.dismissed !== null && s.dismissed === updateKey(s.update);
}

// ------------------------------------------------------------------ PWA / browser

/** Script principale caricato da questa pagina (`/assets/index-<hash>.js`), `null` in sviluppo. */
function loadedScript(): string | null {
  return document.querySelector<HTMLScriptElement>('script[src*="/assets/index-"]')?.getAttribute("src") ?? null;
}

/**
 * La VPS serve un'interfaccia diversa da quella caricata? Si confronta il file index-*.js citato da index.html.
 * `false` anche quando non si può sapere (offline, sviluppo). Usata anche dallo schermo in ufficio.
 */
export async function webVersionChanged(): Promise<boolean> {
  const current = loadedScript();
  if (!current) return false;
  try {
    // «?versione» fa saltare la cache del service worker (sw.js).
    const res = await fetch(`/?versione=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) return false;
    const served = (await res.text()).match(/\/assets\/index-[^"']+\.js/)?.[0];
    return !!served && served !== current;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ app desktop

type TauriUpdate = import("@tauri-apps/plugin-updater").Update;
let pending: TauriUpdate | null = null;

async function checkDesktop(): Promise<UpdateState> {
  const { check } = await import("@tauri-apps/plugin-updater");
  const u = await check({ timeout: 30_000 });
  if (pending && pending !== u) void pending.close().catch(() => {});
  pending = u;
  if (!u) return { kind: "none" };
  return { kind: "desktop", version: u.version, notes: (u.body ?? "").trim(), phase: "ready", progress: null };
}

/**
 * Scarica e installa l'aggiornamento dell'app desktop, poi la riavvia. Prima prova a inviare le modifiche in coda;
 * quelle che restano sono salvate sul PC e partono al riavvio.
 */
export async function installDesktopUpdate(): Promise<void> {
  const u = store.update;
  if (u.kind !== "desktop" || !pending || u.phase === "downloading" || u.phase === "installing") return;
  const update = pending;
  const base = { ...u, error: undefined };
  set({ update: { ...base, phase: "downloading", progress: null } });
  try {
    await Promise.race([syncNow().catch(() => {}), new Promise((r) => setTimeout(r, 10_000))]);
    let total = 0;
    let got = 0;
    await update.downloadAndInstall((ev) => {
      if (ev.event === "Started") total = ev.data.contentLength ?? 0;
      else if (ev.event === "Progress") {
        got += ev.data.chunkLength;
        set({ update: { ...base, phase: "downloading", progress: total ? Math.min(1, got / total) : null } });
      } else if (ev.event === "Finished") set({ update: { ...base, phase: "installing", progress: 1 } });
    });
    // Su Windows l'installer chiude l'app da solo; altrove (o se non l'ha fatto) si riavvia qui.
    const { relaunch } = await import("@tauri-apps/plugin-process");
    await relaunch();
  } catch (e) {
    set({ update: { ...base, phase: "error", progress: null, error: e instanceof Error ? e.message : String(e) } });
  }
}

// ------------------------------------------------------------------ controlli

/** Controlla subito se c'è un aggiornamento. Restituisce lo stato trovato (anche se l'avviso era stato chiuso). */
export async function checkForUpdate(opts: { manual?: boolean } = {}): Promise<UpdateState> {
  if (store.checking) return store.update;
  // Durante il download non si ricontrolla: si perderebbe l'aggiornamento in corso.
  if (store.update.kind === "desktop" && store.update.phase !== "ready" && store.update.phase !== "error") return store.update;
  set({ checking: true });
  try {
    let next: UpdateState = store.update;
    if (isDesktop) next = await checkDesktop();
    else if (await webVersionChanged()) next = { kind: "web" };
    // Controllo chiesto dall'utente: l'avviso ricompare anche se prima era stato chiuso.
    set({ update: next, checkedAt: new Date().toISOString(), ...(opts.manual ? { dismissed: null } : {}) });
    return next;
  } catch (e) {
    if (opts.manual) throw e;
    return store.update;
  } finally {
    set({ checking: false });
  }
}

let started = false;

/** Avvia i controlli periodici (una volta sola). In sviluppo non fa nulla. */
export function startUpdateChecks() {
  if (started || import.meta.env.DEV) return;
  started = true;
  const every = isDesktop ? DESKTOP_CHECK_MS : WEB_CHECK_MS;
  setTimeout(() => void checkForUpdate(), isDesktop ? DESKTOP_FIRST_CHECK_MS : every);
  setInterval(() => void checkForUpdate(), every);
  // PWA lasciata aperta per giorni: quando torna in primo piano si ricontrolla (al massimo ogni 10 minuti).
  if (!isDesktop) {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible") return;
      const last = store.checkedAt ? new Date(store.checkedAt).getTime() : 0;
      if (Date.now() - last > WEB_CHECK_MS) void checkForUpdate();
    });
  }
}
