import { useEffect } from "react";
import { Download, Loader2, RefreshCw, X } from "lucide-react";
import { dismissUpdate, installDesktopUpdate, isDismissed, startUpdateChecks, useAppUpdate } from "../lib/appUpdate";
import { Button } from "./ui";

/** Avviso sotto la barra in alto quando c'è una versione nuova (interfaccia sulla VPS o app desktop). */
export function UpdateBanner() {
  const s = useAppUpdate();
  useEffect(() => startUpdateChecks(), []);
  const u = s.update;
  if (u.kind === "none" || isDismissed(s)) return null;

  const busy = u.kind === "desktop" && (u.phase === "downloading" || u.phase === "installing");
  let text: string;
  if (u.kind === "web") text = "È disponibile una nuova versione di EasyFlow.";
  else if (u.phase === "downloading")
    text = u.progress === null ? "Download dell'aggiornamento…" : `Download dell'aggiornamento… ${Math.round(u.progress * 100)}%`;
  else if (u.phase === "installing") text = "Installazione: EasyFlow si riavvia tra qualche secondo.";
  else if (u.phase === "error") text = `Aggiornamento a EasyFlow ${u.version} non riuscito: ${u.error ?? "errore sconosciuto"}`;
  else text = `È disponibile EasyFlow ${u.version}.`;

  return (
    <div
      role="status"
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-info-bg px-4 py-2 text-body-md text-info-text md:px-6"
    >
      {busy ? <Loader2 size={16} className="shrink-0 animate-spin" /> : <Download size={16} className="shrink-0" />}
      <span className="min-w-0 flex-1">
        {text}
        {u.kind === "desktop" && u.phase === "ready" && u.notes && (
          <span className="ml-1 text-body-sm opacity-80" title={u.notes}>
            {u.notes.split("\n")[0]}
          </span>
        )}
      </span>
      {!busy && (
        <div className="flex items-center gap-2">
          {u.kind === "web" ? (
            <Button size="sm" variant="primary" onClick={() => location.reload()}>
              <RefreshCw size={14} /> Ricarica
            </Button>
          ) : (
            <Button size="sm" variant="primary" onClick={() => void installDesktopUpdate()}>
              <Download size={14} /> {u.phase === "error" ? "Riprova" : "Installa e riavvia"}
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={dismissUpdate} aria-label="Più tardi" title="Più tardi">
            <X size={14} /> <span className="hidden sm:inline">Più tardi</span>
          </Button>
        </div>
      )}
    </div>
  );
}
