// Messaggi brevi in basso: conferma delle azioni («Ore registrate»), annullamento delle eliminazioni
// e avvisi della sincronizzazione. Si chiamano da qualsiasi punto con `toast(...)` o `undoable(...)`.

import { useEffect, useSyncExternalStore } from "react";
import { CheckCircle2, AlertTriangle, Info, X } from "lucide-react";
import { cx } from "./ui";

export interface Toast {
  id: number;
  message: string;
  tone: "ok" | "info" | "error";
  action?: { label: string; onClick: () => void };
  /** Millisecondi prima che sparisca da solo. */
  ttl: number;
}

let toasts: Toast[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function toast(message: string, opts: { tone?: Toast["tone"]; action?: Toast["action"]; ttl?: number } = {}) {
  const t: Toast = { id: nextId++, message, tone: opts.tone ?? "ok", action: opts.action, ttl: opts.ttl ?? (opts.action ? 6000 : 3500) };
  toasts = [...toasts.slice(-3), t];
  emit();
  return t.id;
}

export function dismissToast(id: number) {
  toasts = toasts.filter((t) => t.id !== id);
  emit();
}

/**
 * Azione distruttiva con «Annulla»: viene eseguita solo dopo qualche secondo, se nessuno la annulla.
 * Chiudere la pagina nel frattempo la esegue subito, per non perderla.
 */
export function undoable(message: string, run: () => void, delay = 6000) {
  let done = false;
  const fire = () => {
    if (done) return;
    done = true;
    window.removeEventListener("pagehide", fire);
    run();
  };
  const timer = setTimeout(() => {
    fire();
  }, delay);
  window.addEventListener("pagehide", fire);
  const id = toast(message, {
    tone: "info",
    ttl: delay,
    action: {
      label: "Annulla",
      onClick: () => {
        done = true;
        clearTimeout(timer);
        window.removeEventListener("pagehide", fire);
        dismissToast(id);
        toast("Annullato", { tone: "info", ttl: 2000 });
      },
    },
  });
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

const ICON = { ok: CheckCircle2, info: Info, error: AlertTriangle };
const TONE = { ok: "text-success", info: "text-primary", error: "text-danger" };

export function Toaster() {
  const list = useSyncExternalStore(subscribe, () => toasts);
  return (
    <div
      className="pointer-events-none fixed inset-x-0 bottom-0 z-[60] flex flex-col items-center gap-2 p-4 pb-[calc(5rem+env(safe-area-inset-bottom))] sm:items-end md:pb-4"
      aria-live="polite"
      role="status"
    >
      {list.map((t) => (
        <ToastItem key={t.id} t={t} />
      ))}
    </div>
  );
}

function ToastItem({ t }: { t: Toast }) {
  useEffect(() => {
    const timer = setTimeout(() => dismissToast(t.id), t.ttl);
    return () => clearTimeout(timer);
  }, [t]);
  const Icon = ICON[t.tone];
  return (
    <div className="pointer-events-auto flex w-full max-w-sm items-center gap-3 rounded-lg border border-line bg-surface py-2.5 pr-2 pl-3.5 text-body-md shadow-lg">
      <Icon size={18} className={cx("shrink-0", TONE[t.tone])} />
      <span className="min-w-0 flex-1">{t.message}</span>
      {t.action && (
        <button onClick={t.action.onClick} className="rounded px-2 py-1 text-body-sm font-semibold text-primary hover:bg-primary-container">
          {t.action.label}
        </button>
      )}
      <button
        onClick={() => dismissToast(t.id)}
        className="rounded p-1 text-muted hover:bg-subtle hover:text-fg"
        aria-label="Chiudi messaggio"
      >
        <X size={15} />
      </button>
    </div>
  );
}
