// Firma delle email ai clienti dei ticket. Ognuno sceglie in Impostazioni quale usare di solito (quella del gruppo in
// Zammad, la propria in html o nessuna) e la può cambiare per la singola email. Zammad non aggiunge la firma ai
// messaggi creati via API: la mette EasyFlow in fondo al messaggio, con i segnaposto #{…} già riempiti.

import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { cleanHtml } from "./richtext";
import type { DeskTicket } from "./zammad";

export type SignatureMode = "group" | "mine" | "none";

export interface MySignature {
  mode: SignatureMode;
  html: string;
}

export interface GroupSignature {
  html: string | null;
  user: Record<string, string>;
}

/** Come si dice nelle conferme: «In fondo: la firma del gruppo in Zammad». */
export const SIGNATURE_PHRASE: Record<SignatureMode, string> = {
  group: "la firma del gruppo in Zammad",
  mine: "la tua firma",
  none: "nessuna firma",
};

const CACHE = "ef_signature";

export const SIGNATURE_LABEL: Record<SignatureMode, string> = {
  group: "Firma del gruppo in Zammad",
  mine: "La mia firma",
  none: "Nessuna firma",
};

function cached(): MySignature {
  try {
    const v = JSON.parse(localStorage.getItem(CACHE) ?? "null") as MySignature | null;
    if (v && (v.mode === "group" || v.mode === "mine" || v.mode === "none")) return v;
  } catch {
    // copia locale rovinata: si riparte dalla firma del gruppo
  }
  return { mode: "group", html: "" };
}

/** La firma scelta in Impostazioni (dal server, con una copia sul dispositivo per quando non risponde). */
export async function loadMySignature(): Promise<MySignature> {
  try {
    const s = await api.get<MySignature>("/signature");
    localStorage.setItem(CACHE, JSON.stringify(s));
    return s;
  } catch {
    return cached();
  }
}

export function useMySignature() {
  return useQuery({ queryKey: ["my-signature"], queryFn: loadMySignature, initialData: cached, initialDataUpdatedAt: 0 });
}

export async function saveMySignature(s: MySignature): Promise<MySignature> {
  const saved = await api.put<MySignature>("/signature", s);
  localStorage.setItem(CACHE, JSON.stringify(saved));
  return saved;
}

/** Firma del gruppo del ticket in Zammad, con i dati di chi scrive. */
export function loadGroupSignature(group: number): Promise<GroupSignature> {
  return api.get<GroupSignature>(`/zammad/desk/signature?group=${group}`);
}

export function useGroupSignature(group: number | undefined, enabled = true) {
  return useQuery({
    queryKey: ["desk-signature", group],
    queryFn: () => loadGroupSignature(group!),
    enabled: enabled && !!group,
    staleTime: 10 * 60_000,
  });
}

function escape(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * I segnaposto di Zammad (#{user.firstname}, #{ticket.number}, #{ticket.group.name}…) riempiti con i dati di chi
 * scrive e del ticket; quelli sconosciuti spariscono, come i loro valori mancanti.
 */
export function fillPlaceholders(
  html: string,
  user: Record<string, string>,
  t?: Pick<DeskTicket, "number" | "title" | "group" | "customer">,
) {
  const [first, ...rest] = (t?.customer.name ?? "").split(" ");
  const values: Record<string, string> = {
    ...Object.fromEntries(Object.entries(user).map(([k, v]) => [`user.${k}`, v])),
    "ticket.number": t?.number ?? "",
    "ticket.title": t?.title ?? "",
    "ticket.group.name": t?.group ?? "",
    "ticket.customer.firstname": first ?? "",
    "ticket.customer.lastname": rest.join(" "),
    "ticket.customer.email": t?.customer.email ?? "",
  };
  return html.replace(/#\{\s*([\w.]+)\s*\}/g, (_, key: string) => escape(values[key] ?? ""));
}

/** L'html della firma da mettere in fondo all'email ("" = nessuna). */
export function signatureHtml(
  mode: SignatureMode,
  mine: string,
  group: GroupSignature | undefined,
  t?: Pick<DeskTicket, "number" | "title" | "group" | "customer">,
): string {
  if (mode === "none") return "";
  const raw = mode === "mine" ? mine : (group?.html ?? "");
  if (!raw.trim()) return "";
  // La firma del gruppo in Zammad può essere testo semplice con gli a capo.
  const html = /<[a-z][\s\S]*>/i.test(raw) ? raw : raw.replace(/\n/g, "<br>");
  return cleanHtml(fillPlaceholders(html, group?.user ?? {}, t)).html;
}

/** Il messaggio con la firma in fondo. */
export function withSignature(body: string, signature: string): string {
  return signature ? `${body}<br><br><div data-signature="true">${signature}</div>` : body;
}

/** La firma che va di solito nelle email di questo ticket (quella scelta in Impostazioni), per chi scrive senza editor. */
export async function defaultSignature(t: Pick<DeskTicket, "number" | "title" | "group" | "group_id" | "customer">) {
  const mine = await loadMySignature();
  const group = mine.mode === "none" ? undefined : await loadGroupSignature(t.group_id).catch(() => undefined);
  const html = signatureHtml(mine.mode, mine.html, group, t);
  return { html, label: html ? SIGNATURE_PHRASE[mine.mode] : "nessuna firma" };
}
