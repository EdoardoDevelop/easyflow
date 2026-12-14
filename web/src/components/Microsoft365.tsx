// Microsoft 365 nelle Impostazioni: la registrazione dell'app (amministratore, in Integrazioni) e il collegamento del
// proprio account (I tuoi collegamenti), con calendario di Outlook e To Do. La sincronizzazione la fa il server
// (server/src/m365.rs): qui solo stato, scelte e pulsanti.

import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarDays, Check, Cloud, Copy, ListTodo, RefreshCw, Unlink } from "lucide-react";
import { api } from "../lib/api";
import { fmtAgo } from "../lib/dates";
import { useMe, useSettings } from "../lib/hooks";
import { ask } from "./confirm";
import { toast } from "./toast";
import { Button, Card, ErrorBox, Field, cx } from "./ui";

const net = { retry: false, meta: { network: true } } as const;

interface M365Status {
  configured: boolean;
  connected: boolean;
  account: string | null;
  calendar: boolean;
  todo: boolean;
  synced_at: string | null;
  error: string | null;
  events: number;
  tasks: number;
}

interface M365App {
  tenant: string | null;
  client_id: string | null;
  has_secret: boolean;
  updated_at: string | null;
  redirect_uri: string;
  connected: number;
}

function Title() {
  return (
    <span className="flex items-center gap-2">
      <Cloud size={16} className="text-muted" /> Microsoft 365 · Outlook e To Do
    </span>
  );
}

function CopyLine({ text }: { text: string }) {
  const [ok, setOk] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <code className="mono min-w-0 flex-1 truncate rounded-md border border-line bg-subtle px-3 py-2 text-body-sm">{text}</code>
      <Button
        size="sm"
        onClick={() =>
          void navigator.clipboard.writeText(text).then(() => {
            setOk(true);
            setTimeout(() => setOk(false), 1500);
          })
        }
      >
        {ok ? <Check size={14} /> : <Copy size={14} />} {ok ? "Copiato" : "Copia"}
      </Button>
    </div>
  );
}

// ---------------------------------------------------------------- amministratore

export function M365TeamCard() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["m365-app"], queryFn: () => api.get<M365App>("/m365/app"), ...net });
  const [tenant, setTenant] = useState("");
  const [client, setClient] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const d = q.data;
  useEffect(() => {
    if (d) {
      setTenant(d.tenant ?? "");
      setClient(d.client_id ?? "");
    }
  }, [d]);
  const ready = !!d?.tenant && !!d.client_id && d.has_secret;

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.put("/m365/app", { tenant, client_id: client, secret });
      setSecret("");
      await qc.invalidateQueries({ queryKey: ["m365-app"] });
      void qc.invalidateQueries({ queryKey: ["m365-status"] });
      toast("Registrazione di Microsoft 365 salvata");
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (
      !(await ask({
        title: "Spegnere Microsoft 365 per tutti?",
        message: "Si cancellano la registrazione e gli account collegati. Eventi e attività già creati in Outlook e To Do restano.",
        confirmLabel: "Spegni",
        danger: true,
      }))
    )
      return;
    await api.del("/m365/app");
    void qc.invalidateQueries({ queryKey: ["m365-app"] });
    void qc.invalidateQueries({ queryKey: ["m365-status"] });
  };

  return (
    <Card title={<Title />} bodyClass="p-4 space-y-4">
      <p className="text-body-md">
        Ognuno potrà vedere e spostare i propri lavori nel calendario di Outlook e avere le proprie cose da fare in Microsoft To Do. Prima
        va registrata EasyFlow nel vostro Microsoft 365, una volta sola: servono pochi minuti nel portale di Entra ID.
      </p>
      {q.isError && <ErrorBox error={q.error} />}
      {d && (
        <>
          <ol className="list-decimal space-y-3 pl-5 text-body-md">
            <li>
              Apri{" "}
              <a
                href="https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade"
                target="_blank"
                rel="noreferrer"
                className="font-medium text-primary hover:underline"
              >
                Entra ID → Registrazioni app
              </a>{" "}
              e scegli <strong>Nuova registrazione</strong>: nome «EasyFlow», tipo di account <em>solo questa directory</em>, URI di
              reindirizzamento di tipo <strong>Web</strong>:
              <div className="mt-1.5">
                <CopyLine text={d.redirect_uri} />
              </div>
            </li>
            <li>
              In <strong>Autorizzazioni API</strong> aggiungi da Microsoft Graph, <em>delegate</em>: <code>Calendars.ReadWrite</code>,{" "}
              <code>Tasks.ReadWrite</code>, <code>User.Read</code>, <code>offline_access</code>. Poi premi{" "}
              <strong>Concedi il consenso amministratore</strong>.
            </li>
            <li>
              In <strong>Certificati e segreti</strong> crea un <strong>nuovo segreto client</strong> (scadenza 24 mesi) e copia il{" "}
              <em>Valore</em>.
            </li>
            <li>
              Da <strong>Panoramica</strong> copia l'<em>ID applicazione (client)</em> e l'<em>ID directory (tenant)</em> qui sotto.
            </li>
          </ol>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="ID directory (tenant)">
              <input className="input mono" value={tenant} placeholder="00000000-0000-…" onChange={(e) => setTenant(e.target.value)} />
            </Field>
            <Field label="ID applicazione (client)">
              <input className="input mono" value={client} placeholder="00000000-0000-…" onChange={(e) => setClient(e.target.value)} />
            </Field>
            <Field
              label="Valore del segreto client"
              hint={d.has_secret ? "Salvato: lascia vuoto per tenerlo" : undefined}
              className="sm:col-span-2"
            >
              <input
                className="input"
                type="password"
                autoComplete="off"
                value={secret}
                placeholder={d.has_secret ? "••••••••" : "Incolla il valore"}
                onChange={(e) => setSecret(e.target.value)}
              />
            </Field>
          </div>
          <p className="text-body-sm text-muted">
            Il segreto resta cifrato sul server e non si può rileggere. Quando scade, creane uno nuovo in Entra ID e incollalo qui.
          </p>
          <MailToggle />
          <ErrorBox error={error} />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className={cx("text-body-sm", ready ? "text-success-text" : "text-muted")}>
              {ready ? `Attivo · ${d.connected} ${d.connected === 1 ? "persona collegata" : "persone collegate"}` : "Non configurato"}
            </span>
            <div className="flex gap-2">
              {ready && (
                <Button variant="ghost" onClick={() => void remove()}>
                  Spegni
                </Button>
              )}
              <Button
                variant="primary"
                disabled={busy || !tenant.trim() || !client.trim() || (!d.has_secret && !secret.trim())}
                onClick={() => void save()}
              >
                {busy ? "Salvo…" : "Salva"}
              </Button>
            </div>
          </div>
        </>
      )}
    </Card>
  );
}

/** Lettura della posta per l'assistente: chiede `Mail.Read` a chi si collega da ora in poi. */
function MailToggle() {
  const on = useSettings().data?.m365_mail === "1";
  return (
    <label className="flex items-start gap-2 rounded-md border border-line p-3 text-body-sm">
      <input
        className="mt-0.5"
        type="checkbox"
        checked={on}
        onChange={async (e) => {
          try {
            await api.put("/settings", { m365_mail: e.target.checked ? "1" : "0" });
          } catch (err) {
            toast(err instanceof Error ? err.message : String(err), { tone: "error" });
          }
        }}
      />
      <span>
        <span className="font-medium text-fg">Email per l'assistente</span>
        <span className="block text-muted">
          L'assistente di ognuno legge le email non lette per consigliare la giornata (solo lettura, nulla viene salvato). Aggiungi in Entra
          ID anche il permesso delegato <code>Mail.Read</code> con il consenso amministratore; chi è già collegato deve ricollegare il
          proprio account.
        </span>
      </span>
    </label>
  );
}

// ---------------------------------------------------------------- il proprio account

export function M365Card() {
  const me = useMe().data!;
  const qc = useQueryClient();
  const [waiting, setWaiting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const q = useQuery({
    queryKey: ["m365-status"],
    queryFn: () => api.get<M365Status>("/m365/status"),
    refetchInterval: waiting ? 2000 : 60_000,
    ...net,
  });
  const s = q.data;
  const started = useRef(0);
  useEffect(() => {
    if (waiting && s?.connected) {
      setWaiting(false);
      toast(`Microsoft 365 collegato come ${s.account}`);
    }
    if (waiting && Date.now() - started.current > 5 * 60_000) setWaiting(false);
  }, [waiting, s]);

  const run = async (fn: () => Promise<M365Status | void>) => {
    setBusy(true);
    setError(null);
    try {
      const r = await fn();
      if (r) qc.setQueryData(["m365-status"], r);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  const connect = () =>
    run(async () => {
      const r = await api.post<{ url: string }>("/m365/connect");
      started.current = Date.now();
      setWaiting(true);
      window.open(r.url, "_blank", "popup,width=520,height=680");
    });
  const toggle = (k: "calendar" | "todo", v: boolean) => run(() => api.put<M365Status>("/m365/options", { [k]: v }));
  const disconnect = () =>
    run(async () => {
      if (
        !(await ask({
          title: "Scollegare Microsoft 365?",
          message: "EasyFlow smette di aggiornare il tuo calendario e To Do. Gli eventi e le attività già creati restano dove sono.",
          confirmLabel: "Scollega",
          danger: true,
        }))
      )
        return;
      return api.del<M365Status>("/m365/connection");
    });

  return (
    <Card title={<Title />} bodyClass="p-4 space-y-4">
      <ul className="space-y-1.5 text-body-md">
        <li className="flex gap-2">
          <CalendarDays size={16} className="mt-0.5 shrink-0 text-muted" />
          <span>
            <strong>Calendario di Outlook</strong>: i tuoi lavori con una data (anche da collaboratore) diventano eventi; se li sposti in
            Outlook si spostano anche qui.
          </span>
        </li>
        <li className="flex gap-2">
          <ListTodo size={16} className="mt-0.5 shrink-0 text-muted" />
          <span>
            <strong>Microsoft To Do</strong>, elenco «EasyFlow»: le tue cose da fare e i lavori della tua giornata (importanti). Spuntale in
            To Do e risultano completate; un'attività scritta lì diventa una cosa da fare.
          </span>
        </li>
      </ul>
      <ErrorBox error={error ?? (q.isError ? q.error : null)} />
      {!s ? null : !s.configured ? (
        <p className="text-body-sm text-muted">
          {me.role === "admin" ? (
            <>
              Prima registra EasyFlow in Microsoft 365 in{" "}
              <Link to="/impostazioni?sezione=integrazioni" className="font-medium text-primary hover:underline">
                Integrazioni
              </Link>
              .
            </>
          ) : (
            "L'amministratore non ha ancora collegato EasyFlow a Microsoft 365."
          )}
        </p>
      ) : !s.connected ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="primary" disabled={busy || waiting} onClick={() => void connect()}>
            <Cloud size={16} /> {waiting ? "In attesa dell'accesso…" : "Collega il tuo account Microsoft"}
          </Button>
          {waiting && (
            <span className="text-body-sm text-muted">
              Accedi nella finestra di Microsoft.{" "}
              <button className="text-primary hover:underline" onClick={() => setWaiting(false)}>
                Annulla
              </button>
            </span>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <span className="inline-flex items-center gap-2 rounded-md bg-success-bg px-2.5 py-1 text-body-sm font-medium text-success-text">
              <Check size={14} /> Collegato come {s.account}
            </span>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void disconnect()}>
              <Unlink size={14} /> Scollega
            </Button>
          </div>
          <div className="divide-y divide-line rounded-md border border-line">
            {(
              [
                ["calendar", "Calendario di Outlook", `${s.events} eventi`],
                ["todo", "Microsoft To Do", `${s.tasks} attività`],
              ] as const
            ).map(([k, label, count]) => (
              <label key={k} className="flex cursor-pointer items-center justify-between gap-3 px-3 py-2.5 text-body-md">
                <span>
                  {label} <span className="text-body-sm text-muted">· {s[k] ? count : "spento"}</span>
                </span>
                <input type="checkbox" checked={s[k]} disabled={busy} onChange={(e) => void toggle(k, e.target.checked)} />
              </label>
            ))}
          </div>
          {s.error && <ErrorBox error={s.error} />}
          <div className="flex flex-wrap items-center justify-between gap-2 text-body-sm text-muted">
            <span>{s.synced_at ? `Ultimo aggiornamento ${fmtAgo(s.synced_at)} · ogni 2 minuti` : "Primo aggiornamento in corso…"}</span>
            <Button size="sm" disabled={busy} onClick={() => void run(() => api.post<M365Status>("/m365/sync"))}>
              <RefreshCw size={14} className={cx(busy && "animate-spin")} /> Aggiorna ora
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}
