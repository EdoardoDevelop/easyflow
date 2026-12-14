// Impostazioni → Server (solo amministratori): versione del server, ultima release su GitHub, «Aggiorna ora» e
// aggiornamento automatico. EasyFlow lascia solo la richiesta: l'aggiornamento lo fa il servizio installato sulla VPS
// (deploy/updater), con backup prima e ritorno alla versione precedente se qualcosa va storto (server/src/update.rs).

import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Download, ExternalLink, Loader2, RefreshCw, RotateCcw, Server } from "lucide-react";
import { api } from "../lib/api";
import { fmtAgo, fmtDateTime } from "../lib/dates";
import { ask } from "./confirm";
import { toast } from "./toast";
import { Button, Card, ErrorBox, Field, cx } from "./ui";

interface UpdateState {
  current: string;
  latest: { version: string; notes: string; url: string; published_at: string; checked_at: string; newer: boolean } | null;
  error: string | null;
  agent: { installed: boolean; alive: boolean; last_seen: string | null };
  config: { auto: boolean; hour: number };
  request: { version: string; by: string | null; at: string | null } | null;
  status: Record<string, string>;
  log: string;
}

const KEY = ["server-update"];

const STATE_LABEL: Record<string, { label: string; tone: string; icon: typeof CheckCircle2 }> = {
  ok: { label: "Riuscito", tone: "text-success-text", icon: CheckCircle2 },
  running: { label: "In corso", tone: "text-primary", icon: Loader2 },
  failed: { label: "Non riuscito", tone: "text-danger-text", icon: AlertTriangle },
  rolled_back: { label: "Annullato: rimessa la versione di prima", tone: "text-warning-text", icon: RotateCcw },
};

export function ServerUpdateSection() {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [showLog, setShowLog] = useState(false);
  const q = useQuery({
    queryKey: KEY,
    queryFn: () => api.get<UpdateState>("/server-update"),
    retry: false,
    meta: { network: true },
    // Durante un aggiornamento il server si riavvia: si controlla spesso finché non torna.
    refetchInterval: (query) => {
      const d = query.state.data;
      return d?.request || d?.status.state === "running" || query.state.status === "error" ? 5000 : 60_000;
    },
  });
  const d = q.data;
  const seen = useRef<string | null>(null);
  useEffect(() => {
    if (!d) return;
    if (seen.current && seen.current !== d.current) toast(`Server aggiornato alla ${d.current}`);
    seen.current = d.current;
  }, [d]);

  const run = async (fn: () => Promise<UpdateState>) => {
    setBusy(true);
    setError(null);
    try {
      qc.setQueryData(KEY, await fn());
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  const update = async () => {
    if (!d?.latest) return;
    if (
      !(await ask({
        title: `Aggiornare il server alla ${d.latest.version}?`,
        message:
          "Prima viene fatto il backup del database. EasyFlow si riavvia: circa un minuto di pausa, le modifiche fatte intanto restano sui dispositivi e partono appena torna. Se la nuova versione non parte, si torna da soli a quella di prima.",
        confirmLabel: "Aggiorna ora",
      }))
    )
      return;
    await run(() => api.post<UpdateState>("/server-update/request", { version: d.latest!.version }));
  };

  const st = d?.status.state ? STATE_LABEL[d.status.state] : null;
  const agentOk = d?.agent.alive;

  return (
    <div className="space-y-5">
      <Card title="Versione del server" bodyClass="p-4 space-y-4">
        {q.isError && !d && <ErrorBox error={q.error} />}
        {d && (
          <>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div>
                <div className="text-label-sm text-muted">In uso</div>
                <div className="text-title-sm font-semibold">EasyFlow {d.current}</div>
              </div>
              <div>
                <div className="text-label-sm text-muted">Ultima pubblicata</div>
                <div className="text-title-sm font-semibold">
                  {d.latest ? d.latest.version : "—"}
                  {d.latest && !d.latest.newer && <span className="ml-2 text-body-sm font-normal text-success-text">aggiornato</span>}
                </div>
                {d.latest && <div className="text-body-sm text-muted">controllato {fmtAgo(d.latest.checked_at)}</div>}
              </div>
              <div>
                <div className="text-label-sm text-muted">Servizio di aggiornamento</div>
                <div
                  className={cx("flex items-center gap-1.5 text-body-md font-medium", agentOk ? "text-success-text" : "text-warning-text")}
                >
                  <Server size={14} />
                  {agentOk ? "Attivo" : d.agent.installed ? "Fermo" : "Non installato"}
                </div>
                {d.agent.last_seen && !agentOk && <div className="text-body-sm text-muted">ultimo segnale {fmtAgo(d.agent.last_seen)}</div>}
              </div>
            </div>
            {d.error && <ErrorBox error={d.error} />}
            {!agentOk && (
              <p className="rounded-md bg-warning-bg p-3 text-body-sm text-warning-text">
                {d.agent.installed
                  ? "Il servizio sulla VPS non dà segni di vita da qualche minuto: le richieste aspettano finché non riparte (systemctl status easyflow-update.timer)."
                  : "Sulla VPS manca il servizio che esegue gli aggiornamenti: si installa una volta sola con «sudo sh deploy/updater/install.sh» (vedi deploy/NUOVA-VPS.md). Finché manca, puoi controllare le versioni ma non aggiornare da qui."}
              </p>
            )}
            {d.latest?.newer && (
              <div className="space-y-3 rounded-md border border-line p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <strong className="text-body-md">Novità della {d.latest.version}</strong>
                  <a
                    href={d.latest.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-body-sm text-primary hover:underline"
                  >
                    Su GitHub <ExternalLink size={12} />
                  </a>
                </div>
                {d.latest.notes && <p className="text-body-sm whitespace-pre-line text-muted">{d.latest.notes}</p>}
              </div>
            )}
            {d.request && (
              <p className="flex items-center gap-2 rounded-md bg-subtle p-3 text-body-md">
                <Loader2 size={16} className="animate-spin text-primary" />
                Aggiornamento alla {d.request.version} richiesto{d.request.by ? ` da ${d.request.by}` : ""}: parte entro un minuto.
                <button
                  className="ml-auto text-body-sm text-primary hover:underline"
                  onClick={() => void run(() => api.del<UpdateState>("/server-update/request"))}
                >
                  Annulla
                </button>
              </p>
            )}
            <ErrorBox error={error} />
            <div className="flex flex-wrap justify-end gap-2">
              <Button disabled={busy} onClick={() => void run(() => api.post<UpdateState>("/server-update/check"))}>
                <RefreshCw size={14} className={cx(busy && "animate-spin")} /> Cerca aggiornamenti
              </Button>
              {d.latest?.newer && (
                <Button variant="primary" disabled={busy || !!d.request || !agentOk} onClick={() => void update()}>
                  <Download size={14} /> Aggiorna alla {d.latest.version}
                </Button>
              )}
            </div>
          </>
        )}
      </Card>

      {d && (
        <Card title="Aggiornamento automatico" bodyClass="p-4 space-y-3">
          <label className="flex cursor-pointer items-start justify-between gap-4 text-body-md">
            <span>
              <strong>Aggiorna da solo quando esce una nuova versione</strong>
              <span className="block text-body-sm text-muted">
                Una volta al giorno all'ora scelta, con backup prima e ritorno alla versione di prima se non parte.
              </span>
            </span>
            <input
              type="checkbox"
              className="mt-1"
              checked={d.config.auto}
              disabled={busy}
              onChange={(e) => void run(() => api.put<UpdateState>("/server-update/config", { ...d.config, auto: e.target.checked }))}
            />
          </label>
          {d.config.auto && (
            <Field label="Ora del controllo">
              <select
                className="input !w-40"
                value={d.config.hour}
                disabled={busy}
                onChange={(e) => void run(() => api.put<UpdateState>("/server-update/config", { ...d.config, hour: +e.target.value }))}
              >
                {Array.from({ length: 24 }, (_, h) => (
                  <option key={h} value={h}>
                    {String(h).padStart(2, "0")}:00
                  </option>
                ))}
              </select>
            </Field>
          )}
        </Card>
      )}

      {d && (st || d.log) && (
        <Card title="Ultimo aggiornamento" bodyClass="p-4 space-y-3">
          {st && (
            <div className="space-y-1 text-body-md">
              <div className={cx("flex items-center gap-2 font-medium", st.tone)}>
                <st.icon size={16} className={d.status.state === "running" ? "animate-spin" : undefined} /> {st.label}
                {d.status.target && <span className="font-normal text-muted">· versione {d.status.target}</span>}
              </div>
              {d.status.message && <div>{d.status.message}</div>}
              <div className="text-body-sm text-muted">
                {d.status.finished && fmtDateTime(d.status.finished)}
                {d.status.reason && ` · ${d.status.reason}`}
                {d.status.backup && ` · backup ${d.status.backup.split("/").pop()}`}
              </div>
            </div>
          )}
          {d.log && (
            <>
              <button className="text-body-sm text-primary hover:underline" onClick={() => setShowLog(!showLog)}>
                {showLog ? "Nascondi il registro" : "Mostra il registro"}
              </button>
              {showLog && (
                <pre className="mono max-h-72 overflow-auto rounded-md bg-subtle p-3 text-body-sm whitespace-pre-wrap">{d.log}</pre>
              )}
            </>
          )}
        </Card>
      )}
    </div>
  );
}
