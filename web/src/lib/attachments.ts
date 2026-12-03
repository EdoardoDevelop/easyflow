// Allegati: si leggono e si caricano solo online, con lo stesso accesso delle API (anche dall'app desktop,
// dove i cookie non valgono: per questo si scarica con fetch e si apre un URL temporaneo).

import { ApiError } from "./api";
import { apiUrl, serverUrl } from "./config";
import { authHeaders } from "./local/sync";

export interface Attachment {
  id: number;
  work_item_id: number;
  name: string;
  mime: string;
  size: number;
  uploaded_by: number | null;
  uploaded_by_name: string | null;
  created_at: string;
}

export const MAX_MB = 25;

async function call(method: string, path: string, init: RequestInit = {}): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(apiUrl(path), {
      method,
      ...init,
      headers: { ...authHeaders(), ...(init.headers as Record<string, string>) },
      credentials: serverUrl() ? "omit" : "same-origin",
      cache: "no-store",
    });
  } catch {
    throw new ApiError(0, "Gli allegati richiedono la connessione al server.");
  }
  if (!res.ok) {
    let msg = `Errore ${res.status}`;
    try {
      msg = (await res.json()).error ?? msg;
    } catch {
      /* risposta non JSON */
    }
    throw new ApiError(res.status, msg);
  }
  return res;
}

export const listAttachments = async (item: number) =>
  (await call("GET", `/work-items/${item}/attachments`)).json() as Promise<Attachment[]>;

export async function uploadAttachment(item: number, file: File): Promise<Attachment> {
  if (file.size > MAX_MB * 1024 * 1024) throw new ApiError(400, `«${file.name}» supera il limite di ${MAX_MB} MB`);
  const res = await call("POST", `/work-items/${item}/attachments`, {
    body: file,
    headers: { "Content-Type": file.type || "application/octet-stream", "X-File-Name": encodeURIComponent(file.name || "allegato") },
  });
  return res.json();
}

export const deleteAttachment = (id: number) => call("DELETE", `/attachments/${id}`);

/** Contenuto dell'allegato come URL temporaneo (da liberare con URL.revokeObjectURL). */
export async function attachmentUrl(id: number): Promise<string> {
  const blob = await (await call("GET", `/attachments/${id}`)).blob();
  return URL.createObjectURL(blob);
}

export function fmtSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toLocaleString("it-IT", { maximumFractionDigits: 1 })} MB`;
}

export const isImage = (mime: string) => /^image\/(png|jpeg|gif|webp)$/.test(mime);
