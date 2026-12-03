import { Link } from "react-router";
import { AlertTriangle, CloudOff, Loader2, RefreshCw, CheckCircle2 } from "lucide-react";
import { useSyncStatus, type SyncStatus } from "../lib/local/sync";
import { cx } from "./ui";

export function syncAgo(iso: string | null): string {
  if (!iso) return "mai";
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return "adesso";
  if (s < 3600) return `${Math.floor(s / 60)} min fa`;
  if (s < 86400) return `${Math.floor(s / 3600)} h fa`;
  return new Date(iso).toLocaleString("it-IT", { dateStyle: "short", timeStyle: "short" });
}

/** Stato della sincronizzazione con una frase breve e il tono da usare. */
export function describeSync(s: SyncStatus): { label: string; detail: string; tone: "ok" | "busy" | "offline" | "error" | "pending" } {
  const queue = s.pending === 1 ? "1 modifica in coda" : `${s.pending} modifiche in coda`;
  if (s.needsLogin) return { label: "Accesso richiesto", detail: "Sessione scaduta", tone: "error" };
  if (!s.online) return { label: "Offline", detail: s.pending ? queue : "Lavori sui dati salvati sul dispositivo", tone: "offline" };
  if (s.error) return { label: "Errore di sincronizzazione", detail: s.error, tone: "error" };
  if (s.syncing) return { label: "Sincronizzazione…", detail: s.pending ? queue : "Aggiornamento dal server", tone: "busy" };
  if (s.pending) return { label: queue, detail: "In attesa di invio", tone: "pending" };
  return { label: "Sincronizzato", detail: `Ultimo aggiornamento: ${syncAgo(s.syncedAt)}`, tone: "ok" };
}

const TONE = {
  ok: "text-success-text bg-success-bg",
  busy: "text-info-text bg-info-bg",
  pending: "text-info-text bg-info-bg",
  offline: "text-warning-text bg-warning-bg",
  error: "text-danger-text bg-danger-bg",
};

const ICON = { ok: CheckCircle2, busy: Loader2, pending: RefreshCw, offline: CloudOff, error: AlertTriangle };

/** Pastiglia nella barra in alto: porta alla scheda Connessione delle impostazioni. */
export function SyncIndicator() {
  const s = useSyncStatus();
  const d = describeSync(s);
  const Icon = ICON[d.tone];
  const short = d.tone === "ok" ? "Sincronizzato" : d.tone === "offline" ? (s.pending ? `Offline · ${s.pending}` : "Offline") : d.label;
  return (
    <Link
      to="/impostazioni#connessione"
      title={`${d.label} — ${d.detail}`}
      className={cx("flex items-center gap-1.5 rounded-full px-2.5 py-1 text-label-sm font-medium whitespace-nowrap", TONE[d.tone])}
    >
      <Icon size={14} className={d.tone === "busy" ? "animate-spin" : undefined} />
      <span className={cx("max-w-40 truncate", d.tone === "ok" && "hidden sm:inline")}>{short}</span>
    </Link>
  );
}
