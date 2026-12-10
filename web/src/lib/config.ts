// Dove si trova il server EasyFlow e con quale credenziale lo si chiama.
//
// - Versione web/PWA (servita dalla VPS): il server è la stessa origine della pagina.
// - App desktop (Tauri): il server è la VPS indicata al primo avvio e salvata qui.

const SERVER_KEY = "ef_server";
const TOKEN_KEY = "ef_token";

export const isDesktop = typeof window !== "undefined" && ("__TAURI_INTERNALS__" in window || location.hostname === "tauri.localhost");

/** App installata dal browser (PWA): ha una sua copia dell'interfaccia, che si aggiorna a parte. */
export const isInstalledPwa =
  typeof window !== "undefined" &&
  !isDesktop &&
  (window.matchMedia?.("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true);

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* archiviazione non disponibile */
  }
}

/** Normalizza l'indirizzo scritto dall'utente: `team.example.com` → `https://team.example.com`. */
export function normalizeServer(input: string): string {
  let s = input.trim().replace(/\/+$/, "");
  if (s && !/^https?:\/\//i.test(s)) s = `https://${s}`;
  return s.replace(/\/api$/i, "");
}

/** Indirizzo del server; stringa vuota = stessa origine della pagina. `null` = non ancora configurato (desktop). */
export function serverUrl(): string | null {
  if (!isDesktop) return "";
  return read(SERVER_KEY);
}

export function setServerUrl(url: string | null) {
  write(SERVER_KEY, url === null ? null : normalizeServer(url));
}

/** Etichetta leggibile del server per l'interfaccia. */
export function serverLabel(): string {
  const s = serverUrl();
  return s ? s.replace(/^https?:\/\//, "") : location.host;
}

export const apiUrl = (path: string) => `${serverUrl() ?? ""}/api${path}`;

/** Installer dell'ultima versione dell'app per Windows (la VPS rimanda alla release GitHub). */
export const DESKTOP_DOWNLOAD_PATH = "/scarica/windows";

export const getToken = () => read(TOKEN_KEY);
export const setToken = (token: string | null) => write(TOKEN_KEY, token);

/** Id casuale per le modifiche in coda (anche dove `crypto.randomUUID` non c'è, es. http non sicuro). */
export function uuid(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    try {
      return crypto.randomUUID();
    } catch {
      /* contesto non sicuro */
    }
  }
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
