// Collegamento con Zammad: tipi delle risposte del server (server/src/zammad.rs) e controllo dell'indirizzo.
// Tutto passa dal server (rotte /zammad/…, solo in rete): il token personale non arriva mai al browser.

export interface ZammadStatus {
  url: string | null;
  connected: boolean;
  name: string | null;
  since: string | null;
}

export interface ZammadTicket {
  id: number;
  number: string;
  title: string;
  state: string;
  priority: string;
  org_id: number | null;
  org_name: string;
  customer: string;
  updated_at: string;
  /** Lavoro di EasyFlow già collegato al ticket. */
  work_item_id?: number;
}

export interface ZammadLink {
  ticket_id: number;
  number: string;
  title: string;
  state: string;
  closed: boolean;
  error: string | null;
  checked_at: string | null;
  url: string | null;
}

export interface NeedsCustomer {
  org_id: number;
  org_name: string;
  suggestions: { id: number; name: string }[];
}

export type ImportResult =
  { item_id: number; existing: boolean; needs_customer?: undefined } | { needs_customer: NeedsCustomer; item_id?: undefined };

export interface ZammadContact {
  id: number;
  name: string;
  email: string;
  org_name: string;
}

/** Stato del ticket in italiano (gli stati standard di Zammad; gli altri restano come sono). */
export function stateLabel(s: string): string {
  const map: Record<string, string> = {
    new: "Nuovo",
    open: "Aperto",
    "pending reminder": "In attesa (promemoria)",
    "pending close": "In chiusura",
    closed: "Chiuso",
    merged: "Unito",
    removed: "Rimosso",
  };
  return map[s.toLowerCase()] ?? s;
}

/** Stesso controllo del server (`check_url` in zammad.rs): null se va bene. */
export function zammadUrlError(raw: string): string | null {
  const v = raw.trim();
  if (!v) return null;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return "Indirizzo di Zammad non valido (es. https://supporto.azienda.it)";
  }
  const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
  if (!(u.protocol === "https:" || (u.protocol === "http:" && local))) return "L'indirizzo di Zammad deve iniziare con https://";
  if (u.search || u.hash || u.username) return "Indirizzo di Zammad non valido: solo l'indirizzo del sito, senza altro";
  return null;
}

/** Indirizzo come lo salva il server: senza barra finale. */
export function normalizeZammadUrl(raw: string): string {
  const v = raw.trim();
  if (!v) return "";
  return new URL(v).href.replace(/\/+$/, "");
}
