// Zammad nell'interfaccia: collegamento del proprio account (Impostazioni), importazione di un ticket come cosa da
// fare o lavoro, riquadro del ticket nella pagina del lavoro con «Crea ticket» e «Collega a un ticket».
// Le chiamate passano dal server, che usa il token personale di chi le fa (server/src/zammad.rs).

import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Building2, ExternalLink, LifeBuoy, Link2, Plus, Search, Unlink } from "lucide-react";
import { api, type WorkItemDetail } from "../lib/api";
import { syncNow } from "../lib/local/sync";
import { fmtAgo } from "../lib/dates";
import { useLookups, useMe, useSettings } from "../lib/hooks";
import { itemCode } from "../lib/labels";
import {
  normalizeZammadUrl,
  stateLabel,
  zammadUrlError,
  type ImportResult,
  type NeedsCustomer,
  type ZammadContact,
  type ZammadLink,
  type ZammadStatus,
  type ZammadTicket,
} from "../lib/zammad";
import { isDesktop } from "../lib/config";
import { directAccess, disableDirect, enableDirect, knownZammadUrl, useDirectAccessVersion } from "../lib/zammadDirect";
import { ask } from "./confirm";
import { toast } from "./toast";
import { Button, Card, ErrorBox, Field, IconTile, Modal, cx } from "./ui";

const net = { staleTime: 0, retry: false, meta: { network: true } } as const;

/** Indirizzo di Zammad impostato dall'amministratore (vuoto = collegamento spento). */
export function useZammadUrl() {
  return useSettings().data?.zammad_url?.trim() || "";
}

export function useZammadStatus() {
  const url = useZammadUrl();
  return useQuery({
    queryKey: ["zammad-status"],
    queryFn: () => api.get<ZammadStatus>("/zammad/status"),
    enabled: !!url,
    ...net,
    staleTime: 60_000,
  });
}

function useDebounced<T>(value: T, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ---------------------------------------------------------------- impostazioni

/** Indirizzo di Zammad e gruppo predefinito, per tutto il team (Impostazioni → Integrazioni, solo amministratori). */
export function ZammadTeamCard() {
  const settings = useSettings().data ?? {};
  const qc = useQueryClient();
  const [url, setUrl] = useState(settings.zammad_url ?? "");
  const [group, setGroup] = useState(settings.zammad_group ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    setUrl(settings.zammad_url ?? "");
    setGroup(settings.zammad_group ?? "");
  }, [settings.zammad_url, settings.zammad_group]);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const err = zammadUrlError(url);
      if (err) throw new Error(err);
      await api.put("/settings", { zammad_url: url.trim() ? normalizeZammadUrl(url) : "", zammad_group: group.trim() });
      await syncNow();
      void qc.invalidateQueries({ queryKey: ["zammad-status"] });
      toast(url.trim() ? "Indirizzo di Zammad salvato" : "Collegamento con Zammad spento");
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  const on = !!settings.zammad_url?.trim();
  return (
    <Card title="Zammad" icon={LifeBuoy} tone="blue" bodyClass="p-4 space-y-4">
      <p className="text-body-md">
        Con l'indirizzo di Zammad compare la pagina <strong>Ticket</strong> e si possono collegare ticket e lavori. Poi ognuno collega il
        proprio account in{" "}
        <Link to="/impostazioni?sezione=collegamenti" className="font-medium text-primary hover:underline">
          I tuoi collegamenti
        </Link>
        : ogni azione in Zammad porta il nome di chi la fa. Lascia vuoto l'indirizzo per spegnere il collegamento.
      </p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Indirizzo di Zammad" hint="Es. https://supporto.azienda.it">
          <input className="input" value={url} placeholder="https://…" onChange={(e) => setUrl(e.target.value)} />
        </Field>
        <Field label="Gruppo per i nuovi ticket" hint="Proposto quando si crea un ticket">
          <input className="input" value={group} placeholder="es. Assistenza" onChange={(e) => setGroup(e.target.value)} />
        </Field>
      </div>
      <ErrorBox error={error} />
      <div className="flex items-center justify-between gap-3">
        <span className={cx("text-body-sm", on ? "text-success-text" : "text-muted")}>{on ? "Attivo per tutto il team" : "Spento"}</span>
        <Button
          variant="primary"
          disabled={busy || (url.trim() === (settings.zammad_url ?? "") && group.trim() === (settings.zammad_group ?? ""))}
          onClick={() => void save()}
        >
          Salva
        </Button>
      </div>
    </Card>
  );
}

/** Il proprio account Zammad (token personale): Impostazioni → I tuoi collegamenti. */
export function ZammadCard() {
  const me = useMe().data!;
  const admin = me.role === "admin";
  const settings = useSettings().data ?? {};
  const qc = useQueryClient();
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const saved = settings.zammad_url?.trim() || "";
  const status = useZammadStatus();
  const s = status.data;

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const connect = () =>
    run(async () => {
      const r = await api.put<ZammadStatus>("/zammad/token", { token: token.trim() });
      setToken("");
      qc.setQueryData(["zammad-status"], r);
      toast(`Collegato a Zammad come ${r.name}`);
    });

  const disconnect = () =>
    run(async () => {
      if (
        !(await ask({
          title: "Scollegare il tuo account Zammad?",
          message: "EasyFlow non userà più il tuo token. I ticket già collegati restano collegati.",
          confirmLabel: "Scollega",
          danger: true,
        }))
      )
        return;
      const r = await api.del<ZammadStatus>("/zammad/token");
      qc.setQueryData(["zammad-status"], r);
    });

  return (
    <Card title="Zammad" icon={LifeBuoy} tone="blue" bodyClass="p-4 space-y-4">
      <p className="text-body-md">
        Con il tuo account gestisci i ticket dalla pagina <strong>Ticket</strong> e colleghi ticket e lavori: le risposte arrivano come
        commenti, i tuoi commenti vanno nel ticket come <strong>note interne</strong> e chiudendo uno si chiude anche l'altro.
      </p>
      <ErrorBox error={error} />
      {!saved ? (
        admin ? (
          <p className="text-body-sm text-muted">
            Prima imposta l'indirizzo di Zammad in{" "}
            <Link to="/impostazioni?sezione=integrazioni" className="font-medium text-primary hover:underline">
              Integrazioni
            </Link>
            .
          </p>
        ) : (
          <p className="text-body-sm text-muted">L'amministratore non ha ancora impostato l'indirizzo di Zammad.</p>
        )
      ) : status.isLoading ? (
        <p className="text-body-sm text-muted">Controllo del collegamento…</p>
      ) : status.isError ? (
        <ErrorBox error={status.error} />
      ) : s?.connected ? (
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-2 rounded-md bg-success-bg px-2.5 py-1 text-body-sm font-medium text-success-text">
            <LifeBuoy size={14} /> Collegato come {s.name}
          </span>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void disconnect()}>
            <Unlink size={14} /> Scollega
          </Button>
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-body-sm font-medium">Il tuo account Zammad</p>
          <ol className="list-decimal space-y-0.5 pl-5 text-body-sm text-muted">
            <li>
              In Zammad apri{" "}
              <a
                href={`${saved}/#profile/token_access`}
                target="_blank"
                rel="noreferrer"
                className="font-medium text-primary hover:underline"
              >
                Profilo → Token di accesso
              </a>
              .
            </li>
            <li>
              Crea un token con il permesso <strong>ticket.agent</strong> (Agente: ticket) e copialo.
            </li>
            <li>Incollalo qui sotto: EasyFlow lo prova subito e lo conserva cifrato sul server. Nessuno lo può rileggere.</li>
          </ol>
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void connect();
            }}
          >
            <input
              type="password"
              autoComplete="off"
              className="input max-w-md flex-1"
              placeholder="Token di Zammad"
              aria-label="Token di Zammad"
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
            <Button variant="primary" disabled={busy || token.trim().length < 10}>
              {busy ? "Verifica…" : "Collega"}
            </Button>
          </form>
        </div>
      )}
      {(saved || directAccess()) && <ZammadDirectBox saved={saved} />}
    </Card>
  );
}

/** Accesso diretto a Zammad da questo dispositivo, per i ticket a server EasyFlow spento (lib/zammadDirect.ts). */
function ZammadDirectBox({ saved }: { saved: string }) {
  useDirectAccessVersion();
  const acc = directAccess();
  const [url, setUrl] = useState(saved || knownZammadUrl());
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    if (saved) setUrl(saved);
  }, [saved]);
  const enable = async () => {
    setBusy(true);
    setError(null);
    try {
      const a = await enableDirect(url, token);
      setToken("");
      toast(`Accesso diretto attivo su questo dispositivo come ${a.name}`);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  const disable = async () => {
    if (
      await ask({
        title: "Disattivare l'accesso diretto?",
        message: "Il token viene cancellato da questo dispositivo. A server spento la pagina Ticket non funzionerà più.",
        confirmLabel: "Disattiva",
      })
    )
      disableDirect();
  };
  return (
    <div className="space-y-3 border-t border-line pt-4">
      <p className="text-body-md font-medium">Ticket anche a server spento (questo dispositivo)</p>
      <p className="text-body-sm text-muted">
        Se il server EasyFlow non risponde ma c'è internet, la pagina Ticket parla direttamente con Zammad. Serve un token di Zammad scritto
        qui: resta <strong>solo su questo dispositivo</strong> (non va al server e non viene mai scaricato da lì). Collegare lavori e ticket
        richiede comunque il server.
        {!isDesktop && " Funziona nell'app desktop: dal browser Zammad di solito non accetta chiamate dirette (CORS)."}
      </p>
      {acc ? (
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-2 rounded-md bg-success-bg px-2.5 py-1 text-body-sm font-medium text-success-text">
            <LifeBuoy size={14} /> Attivo come {acc.name || "utente Zammad"} su {acc.url.replace(/^https?:\/\//, "")}
          </span>
          <Button size="sm" variant="ghost" onClick={() => void disable()}>
            <Unlink size={14} /> Disattiva
          </Button>
        </div>
      ) : (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void enable();
          }}
        >
          {!saved && (
            <input
              className="input max-w-xs flex-1"
              placeholder="https://supporto.azienda.it"
              aria-label="Indirizzo di Zammad"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          )}
          <input
            type="password"
            autoComplete="off"
            className="input max-w-md flex-1"
            placeholder="Token di Zammad (ticket.agent)"
            aria-label="Token di Zammad per questo dispositivo"
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
          <Button disabled={busy || token.trim().length < 10 || !url.trim()}>{busy ? "Verifica…" : "Attiva su questo dispositivo"}</Button>
        </form>
      )}
      <ErrorBox error={error} />
    </div>
  );
}

// ---------------------------------------------------------------- da un ticket a una cosa da fare o un lavoro

export function ZammadImportButton() {
  const url = useZammadUrl();
  const [open, setOpen] = useState(false);
  if (!url) return null;
  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <LifeBuoy size={16} /> Da Zammad
      </Button>
      {open && <ZammadImportModal onClose={() => setOpen(false)} />}
    </>
  );
}

export function NotConnected({ onClose }: { onClose?: () => void }) {
  return (
    <p className="text-body-md">
      Prima collega il tuo account Zammad in{" "}
      <Link to="/impostazioni" onClick={onClose} className="font-medium text-primary hover:underline">
        Impostazioni → Zammad
      </Link>
      : serve il tuo token personale.
    </p>
  );
}

export function ZammadImportModal({
  onClose,
  initial,
  onDone,
}: {
  onClose: () => void;
  /** Ticket già scelto (dalla pagina del ticket): niente ricerca. */
  initial?: ZammadTicket;
  onDone?: (itemId: number) => void;
}) {
  const L = useLookups();
  const navigate = useNavigate();
  const status = useZammadStatus();
  const [q, setQ] = useState("");
  const query = useDebounced(q.trim());
  const [picked, setPicked] = useState<ZammadTicket | null>(initial ?? null);
  const [mode, setMode] = useState<"inbox" | "planned">("inbox");
  const [assignMe, setAssignMe] = useState(true);
  const [needs, setNeeds] = useState<NeedsCustomer | null>(null);
  const [choice, setChoice] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const connected = status.data?.connected;
  const results = useQuery({
    queryKey: ["zammad-search", query],
    queryFn: () => api.get<ZammadTicket[]>(`/zammad/tickets?q=${encodeURIComponent(query)}`),
    enabled: !!connected && query.length >= 2,
    ...net,
  });

  const pick = (t: ZammadTicket) => {
    setPicked(t);
    setNeeds(null);
    setChoice("");
    setError(null);
  };

  const submit = async () => {
    if (!picked || busy) return;
    if (needs && !choice) return;
    setBusy(true);
    setError(null);
    try {
      const body: Record<string, unknown> = { ticket_id: picked.id, status: mode, assign_me: assignMe };
      if (needs && choice === "new") body.create_customer = true;
      else if (needs && choice) body.customer_id = Number(choice);
      const r = await api.post<ImportResult>("/zammad/import", body);
      if (r.needs_customer) {
        setNeeds(r.needs_customer);
        setChoice(r.needs_customer.suggestions[0] ? String(r.needs_customer.suggestions[0].id) : "new");
        return;
      }
      await syncNow();
      onDone?.(r.item_id);
      onClose();
      if (r.existing) {
        toast(`Il ticket #${picked.number} è già ${itemCode(r.item_id)}`);
        navigate(`/lavori/${r.item_id}`);
      } else if (mode === "planned") {
        toast(`Lavoro ${itemCode(r.item_id)} creato dal ticket #${picked.number}`);
        navigate(`/lavori/${r.item_id}`);
      } else {
        toast(`«${picked.title}» aggiunto alle cose da fare`, {
          action: { label: "Apri", onClick: () => navigate(`/lavori/${r.item_id}`) },
        });
      }
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const others = L.activeCustomers.filter((c) => !needs?.suggestions.some((s) => s.id === c.id));

  return (
    <Modal
      title="Da un ticket di Zammad"
      onClose={onClose}
      width="max-w-2xl"
      footer={
        connected && (
          <>
            <Button variant="ghost" onClick={onClose}>
              Annulla
            </Button>
            <Button
              variant="primary"
              disabled={!picked || !!picked.work_item_id || busy || (!!needs && !choice)}
              onClick={() => void submit()}
            >
              {busy ? "Un momento…" : mode === "planned" ? "Crea il lavoro" : "Aggiungi alle cose da fare"}
            </Button>
          </>
        )
      }
    >
      {status.isLoading ? (
        <p className="text-body-sm text-muted">Un momento…</p>
      ) : status.isError ? (
        <ErrorBox error={status.error} />
      ) : !connected ? (
        <NotConnected onClose={onClose} />
      ) : (
        <div className="space-y-4">
          {!initial && (
            <label className="relative block">
              <Search size={15} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted" />
              <input
                autoFocus
                className="input !pl-8"
                placeholder="Numero del ticket, titolo o cliente"
                aria-label="Cerca un ticket di Zammad"
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
            </label>
          )}
          {results.isError && <ErrorBox error={results.error} />}
          {query.length >= 2 && results.data && results.data.length === 0 && (
            <p className="text-body-sm text-muted">Nessun ticket trovato.</p>
          )}
          {results.isFetching && !results.data && <p className="text-body-sm text-muted">Ricerca in Zammad…</p>}
          {results.data && results.data.length > 0 && (
            <ul
              className="max-h-72 divide-y divide-line overflow-y-auto rounded-md border border-line"
              role="listbox"
              aria-label="Ticket trovati"
            >
              {results.data.map((t) => (
                <li key={t.id}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={picked?.id === t.id}
                    onClick={() => pick(t)}
                    className={cx(
                      "flex w-full items-start gap-3 px-3 py-2 text-left hover:bg-subtle",
                      picked?.id === t.id && "bg-primary/10",
                    )}
                  >
                    <span className="mono mt-0.5 shrink-0 text-body-sm">#{t.number}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{t.title || "(senza titolo)"}</span>
                      <span className="block truncate text-body-sm text-muted">
                        {[t.org_name, t.customer, stateLabel(t.state)].filter(Boolean).join(" · ")}
                      </span>
                    </span>
                    {t.work_item_id && (
                      <span className="shrink-0 rounded bg-subtle px-1.5 text-label-sm text-subtle-fg">già {itemCode(t.work_item_id)}</span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}

          {picked?.work_item_id && (
            <p className="text-body-md">
              Il ticket #{picked.number} è già collegato a{" "}
              <Link to={`/lavori/${picked.work_item_id}`} onClick={onClose} className="font-medium text-primary hover:underline">
                {itemCode(picked.work_item_id)}
              </Link>
              .
            </p>
          )}

          {picked && !picked.work_item_id && (
            <div className="space-y-3 rounded-md border border-line p-3">
              <p className="text-body-md">
                <span className="mono mr-1.5">#{picked.number}</span>
                <span className="font-medium">{picked.title}</span>
              </p>
              <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Diventa">
                {(
                  [
                    ["inbox", "Cosa da fare", "Solo il titolo e il cliente: si pianifica dopo"],
                    ["planned", "Lavoro pianificato", "Si apre subito per date, stima e attività"],
                  ] as const
                ).map(([v, label, hint]) => (
                  <label
                    key={v}
                    className={cx(
                      "flex min-w-56 flex-1 cursor-pointer items-start gap-2 rounded-md border px-3 py-2",
                      mode === v ? "border-primary bg-primary/5" : "border-line",
                    )}
                  >
                    <input type="radio" className="mt-1" checked={mode === v} onChange={() => setMode(v)} />
                    <span>
                      <span className="block font-medium">{label}</span>
                      <span className="block text-body-sm text-muted">{hint}</span>
                    </span>
                  </label>
                ))}
              </div>
              <label className="flex items-center gap-2 text-body-md">
                <input type="checkbox" checked={assignMe} onChange={(e) => setAssignMe(e.target.checked)} /> Assegna a me
              </label>

              {needs && (
                <div className="space-y-2 rounded-md bg-warning-bg/60 p-3">
                  <p className="flex items-start gap-2 text-body-md">
                    <Building2 size={16} className="mt-0.5 shrink-0 text-warning-text" />
                    <span>
                      L'organizzazione <strong>«{needs.org_name}»</strong> di Zammad non corrisponde a nessun cliente. A chi la associo? La
                      scelta resta salvata per i prossimi ticket.
                    </span>
                  </p>
                  <div className="space-y-1.5 pl-6" role="radiogroup" aria-label="Cliente">
                    {needs.suggestions.map((c) => (
                      <label key={c.id} className="flex items-center gap-2 text-body-md">
                        <input type="radio" checked={choice === String(c.id)} onChange={() => setChoice(String(c.id))} /> Associa a{" "}
                        <strong>{c.name}</strong>
                      </label>
                    ))}
                    <label className="flex flex-wrap items-center gap-2 text-body-md">
                      <input
                        type="radio"
                        checked={!!choice && choice !== "new" && !needs.suggestions.some((s) => String(s.id) === choice)}
                        onChange={() => setChoice(others[0] ? String(others[0].id) : "")}
                      />
                      Associa a un altro cliente:
                      <select
                        className="input-sm max-w-64"
                        aria-label="Altro cliente"
                        value={others.some((c) => String(c.id) === choice) ? choice : ""}
                        onChange={(e) => setChoice(e.target.value)}
                      >
                        <option value="">Scegli…</option>
                        {others.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="flex items-center gap-2 text-body-md">
                      <input type="radio" checked={choice === "new"} onChange={() => setChoice("new")} /> Crea il cliente{" "}
                      <strong>«{needs.org_name}»</strong>
                    </label>
                  </div>
                </div>
              )}
            </div>
          )}
          <ErrorBox error={error} />
        </div>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------- ticket del lavoro

export function ZammadBox({ item }: { item: WorkItemDetail }) {
  const url = useZammadUrl();
  const qc = useQueryClient();
  const status = useZammadStatus();
  const link = useQuery({
    queryKey: ["zammad-link", item.id],
    queryFn: () => api.get<ZammadLink | null>(`/zammad/items/${item.id}`),
    enabled: !!url,
    ...net,
  });
  const [creating, setCreating] = useState(false);
  const [linking, setLinking] = useState(false);
  const [number, setNumber] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  if (!url) return null;
  const l = link.data;
  const connected = status.data?.connected;

  const refresh = async (v?: ZammadLink | null) => {
    if (v !== undefined) qc.setQueryData(["zammad-link", item.id], v);
    else await qc.invalidateQueries({ queryKey: ["zammad-link", item.id] });
    await syncNow();
  };

  const doLink = async () => {
    setBusy(true);
    setError(null);
    try {
      const v = await api.post<ZammadLink>(`/zammad/items/${item.id}/link`, { number });
      setLinking(false);
      setNumber("");
      await refresh(v);
      toast(`Collegato al ticket #${v.number}`);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const unlink = async () => {
    if (!l) return;
    if (
      !(await ask({
        title: `Scollegare il ticket #${l.number}?`,
        message: "Il ticket resta in Zammad; commenti e chiusure non verranno più passati.",
        confirmLabel: "Scollega",
      }))
    )
      return;
    try {
      await api.del(`/zammad/items/${item.id}`);
      await refresh(null);
    } catch (e) {
      toast(errText(e), { tone: "error" });
    }
  };

  return (
    <section className="card px-4 py-3">
      <h3 className="mb-2 flex items-center gap-2 text-body-sm font-semibold">
        <IconTile icon={LifeBuoy} tone="red" size={22} />
        Zammad
      </h3>
      {link.isLoading ? (
        <p className="text-body-sm text-muted">Un momento…</p>
      ) : link.isError ? (
        <ErrorBox error={link.error} />
      ) : l ? (
        <div className="space-y-2">
          <a href={l.url ?? undefined} target="_blank" rel="noreferrer" className="group block rounded-md p-1 -m-1 hover:bg-subtle">
            <span className="flex items-center gap-1.5 font-medium text-primary group-hover:underline">
              Ticket #{l.number} <ExternalLink size={13} />
            </span>
            <span className="line-clamp-2 text-body-sm">{l.title}</span>
          </a>
          <p className="flex flex-wrap items-center gap-x-2 text-body-sm text-muted">
            <span className={cx("rounded px-1.5 font-medium", l.closed ? "bg-subtle text-subtle-fg" : "bg-success-bg text-success-text")}>
              {stateLabel(l.state)}
            </span>
            {l.checked_at && <span>controllato {fmtAgo(l.checked_at)}</span>}
          </p>
          {l.error && (
            <p className="flex items-start gap-1.5 text-body-sm text-warning-text">
              <AlertTriangle size={14} className="mt-0.5 shrink-0" /> {l.error}
            </p>
          )}
          <Button size="sm" variant="ghost" onClick={() => void unlink()}>
            <Unlink size={14} /> Scollega
          </Button>
        </div>
      ) : !connected ? (
        status.isLoading ? null : (
          <NotConnected />
        )
      ) : linking ? (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            void doLink();
          }}
        >
          <input
            autoFocus
            className="input"
            placeholder="Numero del ticket, es. 31045"
            aria-label="Numero del ticket"
            value={number}
            onChange={(e) => setNumber(e.target.value)}
          />
          <ErrorBox error={error} />
          <div className="flex gap-2">
            <Button size="sm" variant="primary" disabled={busy || !number.trim()}>
              Collega
            </Button>
            <Button size="sm" variant="ghost" type="button" onClick={() => setLinking(false)}>
              Annulla
            </Button>
          </div>
        </form>
      ) : (
        <div className="space-y-2">
          <p className="text-body-sm text-muted">Nessun ticket collegato.</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => setCreating(true)}>
              <Plus size={14} /> Crea ticket
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setLinking(true)}>
              <Link2 size={14} /> Collega a un ticket
            </Button>
          </div>
        </div>
      )}
      {creating && (
        <CreateTicketModal
          item={item}
          onClose={() => setCreating(false)}
          onCreated={async (v) => {
            setCreating(false);
            await refresh(v);
            toast(`Ticket #${v.number} creato in Zammad`);
          }}
        />
      )}
    </section>
  );
}

function CreateTicketModal({
  item,
  onClose,
  onCreated,
}: {
  item: WorkItemDetail;
  onClose: () => void;
  onCreated: (l: ZammadLink) => Promise<void>;
}) {
  const L = useLookups();
  const groups = useQuery({
    queryKey: ["zammad-groups"],
    queryFn: () => api.get<{ groups: string[]; default: string | null }>("/zammad/groups"),
    ...net,
  });
  const [title, setTitle] = useState(item.title);
  const [group, setGroup] = useState("");
  const [q, setQ] = useState("");
  const query = useDebounced(q.trim());
  const [contact, setContact] = useState<ZammadContact | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const customer = L.customer(item.customer_id);
  const members = useQuery({
    queryKey: ["zammad-contacts", item.customer_id],
    queryFn: () => api.get<{ contacts: ZammadContact[]; org: string | null }>(`/zammad/contacts?customer_id=${item.customer_id}`),
    enabled: !!item.customer_id,
    ...net,
  });
  const found = useQuery({
    queryKey: ["zammad-contacts-q", query],
    queryFn: () => api.get<{ contacts: ZammadContact[] }>(`/zammad/contacts?q=${encodeURIComponent(query)}`),
    enabled: query.length >= 2,
    ...net,
  });
  useEffect(() => {
    if (!group && groups.data) setGroup(groups.data.default ?? groups.data.groups[0] ?? "");
  }, [groups.data, group]);
  const list = query.length >= 2 ? (found.data?.contacts ?? []) : (members.data?.contacts ?? []);

  const create = async () => {
    if (!contact || !group.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const v = await api.post<ZammadLink>(`/zammad/items/${item.id}/ticket`, {
        customer_user_id: contact.id,
        group: group.trim(),
        title: title.trim(),
      });
      await onCreated(v);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const names = groups.data?.groups ?? [];
  return (
    <Modal
      title="Nuovo ticket in Zammad"
      onClose={onClose}
      width="max-w-2xl"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Annulla
          </Button>
          <Button variant="primary" disabled={busy || !contact || !group.trim() || !title.trim()} onClick={() => void create()}>
            {busy ? "Un momento…" : "Crea ticket"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-body-sm text-muted">
          Il ticket nasce con una <strong>nota interna</strong> con la descrizione del lavoro: al cliente non arriva nessuna email.
        </p>
        <Field label="Titolo">
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <Field label="Gruppo di Zammad">
          {names.length > 0 ? (
            <select className="input" value={group} onChange={(e) => setGroup(e.target.value)}>
              {!names.includes(group) && group && <option value={group}>{group}</option>}
              {names.map((g) => (
                <option key={g} value={g}>
                  {g}
                </option>
              ))}
            </select>
          ) : (
            <input className="input" value={group} placeholder="es. Assistenza" onChange={(e) => setGroup(e.target.value)} />
          )}
        </Field>
        <Field
          label="Contatto del cliente"
          hint={
            customer
              ? members.data?.org
                ? `Persone di «${members.data.org}» in Zammad, oppure cerca`
                : `«${customer.name}» non è ancora associato a un'organizzazione di Zammad: cerca il contatto, l'associazione resta salvata.`
              : "Cerca per nome, email o organizzazione"
          }
        >
          <label className="relative block">
            <Search size={15} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted" />
            <input className="input !pl-8" placeholder="Cerca un contatto in Zammad" value={q} onChange={(e) => setQ(e.target.value)} />
          </label>
        </Field>
        {(members.isError || found.isError) && <ErrorBox error={members.error ?? found.error} />}
        {(members.isFetching || found.isFetching) && list.length === 0 && <p className="text-body-sm text-muted">Un momento…</p>}
        {list.length > 0 && (
          <ul className="max-h-56 divide-y divide-line overflow-y-auto rounded-md border border-line" role="listbox" aria-label="Contatti">
            {list.map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  role="option"
                  aria-selected={contact?.id === c.id}
                  onClick={() => setContact(c)}
                  className={cx(
                    "flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-subtle",
                    contact?.id === c.id && "bg-primary/10",
                  )}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{c.name}</span>
                    <span className="block truncate text-body-sm text-muted">{[c.email, c.org_name].filter(Boolean).join(" · ")}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <ErrorBox error={error} />
      </div>
    </Modal>
  );
}
