// I ticket di Zammad dentro EasyFlow: le viste dell'agente, la ricerca, il ticket con tutta la conversazione, la
// risposta (nota interna, email al cliente, telefonata) con allegati, risposte predefinite e tempo, le proprietà
// (stato, attesa, priorità, responsabile, gruppo, tag), unione, cronologia, ticket simili e il legame con i lavori.
// Tutto passa dal server con il token personale di chi lo usa (server/src/zammad_desk.rs).

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlarmClock,
  ArrowDownUp,
  ArrowLeft,
  Building2,
  Clock,
  Download,
  ExternalLink,
  FileText,
  GitMerge,
  History,
  Inbox,
  Lock,
  Mail,
  MessageSquareText,
  Paperclip,
  Phone,
  Plus,
  RefreshCw,
  Search,
  Send,
  Tag,
  User,
  Users,
  X,
} from "lucide-react";
import { api } from "../lib/api";
import { apiUrl, serverUrl } from "../lib/config";
import { fmtAgo, fmtDateTime } from "../lib/dates";
import { authHeaders } from "../lib/local/sync";
import { itemCode } from "../lib/labels";
import { fmtSize } from "../lib/attachments";
import {
  KIND_TONE,
  deskPriority,
  emailsIn,
  fileBase64,
  keywords,
  overviewLabel,
  priorityLabel,
  replyAllCc,
  stateLabel,
  type DeskArticle,
  type DeskAttachment,
  type DeskHistoryLine,
  type DeskOpt,
  type DeskOverview,
  type DeskRow,
  type DeskTicket,
  type TextModule,
  type ZammadContact,
} from "../lib/zammad";
import { NotConnected, ZammadImportModal, useZammadStatus, useZammadUrl } from "../components/Zammad";
import { directAccess, directAttachment, useZammadDirectMode } from "../lib/zammadDirect";
import { ask, askText } from "../components/confirm";
import { RichEditor, type RichEditorHandle } from "../components/RichEditor";
import { cleanHtml, htmlToText, isEmptyHtml, textToHtml } from "../lib/richtext";
import {
  SIGNATURE_LABEL,
  SIGNATURE_PHRASE,
  signatureHtml,
  useGroupSignature,
  useMySignature,
  withSignature,
  type SignatureMode,
} from "../lib/signature";
import { toast } from "../components/toast";
import { Button, Card, Empty, ErrorBox, Field, Loading, Modal, PageHeader, PriorityIcon, cx } from "../components/ui";

const net = { retry: false, meta: { network: true } } as const;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function useDebounced<T>(value: T, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Un allegato di Zammad letto dal server (con lo stesso accesso delle API, anche dall'app desktop). */
async function fetchAttachment(ticket: number, article: number, file: number): Promise<Blob> {
  let res: Response;
  try {
    res = await fetch(apiUrl(`/zammad/desk/attachments/${ticket}/${article}/${file}`), {
      headers: authHeaders(),
      credentials: serverUrl() ? "omit" : "same-origin",
    });
  } catch {
    // Server spento: direttamente da Zammad, se su questo dispositivo c'è l'accesso diretto.
    if (directAccess()) return directAttachment(ticket, article, file);
    throw new Error("Gli allegati richiedono la connessione al server.");
  }
  if (!res.ok) {
    let msg = `Errore ${res.status}`;
    try {
      msg = (await res.json()).error ?? msg;
    } catch {
      /* non JSON */
    }
    throw new Error(msg);
  }
  return res.blob();
}

async function download(ticket: number, article: number, f: DeskAttachment) {
  try {
    const url = URL.createObjectURL(await fetchAttachment(ticket, article, f.id));
    const a = document.createElement("a");
    a.href = url;
    a.download = f.name || "allegato";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  } catch (e) {
    toast(errText(e), { tone: "error" });
  }
}

function StateBadge({ name, kind }: { name: string; kind: string }) {
  return (
    <span
      className={cx("inline-flex rounded-full px-2 py-0.5 text-label-sm font-medium whitespace-nowrap", KIND_TONE[kind] ?? KIND_TONE.open)}
    >
      {stateLabel(name)}
    </span>
  );
}

function Gate({ children }: { children: ReactNode }) {
  const url = useZammadUrl();
  const status = useZammadStatus();
  const direct = useZammadDirectMode();
  if (!url)
    return (
      <Empty icon={<Inbox size={40} />} title="Zammad non è collegato">
        L'amministratore può impostare l'indirizzo di Zammad in Impostazioni → Zammad.
      </Empty>
    );
  if (status.isLoading) return <Loading />;
  if (status.isError) return <ErrorBox error={status.error} />;
  if (!status.data?.connected)
    return (
      <div className="card p-6">
        <NotConnected />
      </div>
    );
  return (
    <>
      {direct && (
        <p role="status" className="mb-3 rounded-md bg-warning-bg px-3 py-2 text-body-sm text-warning-text">
          Server EasyFlow non raggiungibile: ticket letti direttamente da Zammad.
        </p>
      )}
      {children}
    </>
  );
}

// ================================================================ elenco

export function TicketsPage() {
  return (
    <Gate>
      <TicketList />
    </Gate>
  );
}

function TicketList() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get("q") ?? "");
  const query = useDebounced(q.trim(), 350);
  const [newOpen, setNewOpen] = useState(false);
  const overviews = useQuery({
    queryKey: ["desk-overviews"],
    queryFn: () => api.get<{ overviews: DeskOverview[]; url: string }>("/zammad/desk/overviews"),
    refetchInterval: 60_000,
    ...net,
  });
  const list = overviews.data?.overviews ?? [];
  const wanted = params.get("vista");
  const view = list.find((o) => o.link === wanted)?.link ?? list.find((o) => o.link === "my_assigned")?.link ?? list[0]?.link;
  const tickets = useQuery({
    queryKey: ["desk-overview", view],
    queryFn: () => api.get<{ tickets: DeskRow[]; me: number }>(`/zammad/desk/overviews/${encodeURIComponent(view!)}`),
    enabled: !!view && query.length < 2,
    refetchInterval: 60_000,
    ...net,
  });
  const found = useQuery({
    queryKey: ["desk-search", query],
    queryFn: () => api.get<{ tickets: DeskRow[] }>(`/zammad/desk/search?q=${encodeURIComponent(query)}`),
    enabled: query.length >= 2,
    ...net,
  });
  useEffect(() => {
    const p = new URLSearchParams(params);
    if (query) p.set("q", query);
    else p.delete("q");
    if (p.toString() !== params.toString()) setParams(p, { replace: true });
  }, [query]); // eslint-disable-line react-hooks/exhaustive-deps

  const searching = query.length >= 2;
  const [sort, setSort] = useState<TicketSort>(() => readSort());
  const rows = useMemo(
    () => sortTickets(searching ? found.data?.tickets : tickets.data?.tickets, sort),
    [searching, found.data, tickets.data, sort],
  );
  const current = list.find((o) => o.link === view);
  const busy = searching ? found.isFetching : tickets.isFetching || overviews.isFetching;

  return (
    <div>
      <PageHeader
        title="Ticket"
        count={searching ? rows?.length : current?.count}
        description="I ticket di Zammad, gestiti da qui con il tuo account: rispondi, cambia stato e responsabile, collega i lavori."
        actions={
          <>
            <Button
              variant="ghost"
              title="Aggiorna"
              aria-label="Aggiorna"
              onClick={() => {
                void overviews.refetch();
                void (searching ? found.refetch() : tickets.refetch());
              }}
            >
              <RefreshCw size={16} className={cx(busy && "animate-spin")} />
            </Button>
            {overviews.data?.url && (
              <a href={overviews.data.url} target="_blank" rel="noreferrer" className="inline-flex">
                <Button>
                  <ExternalLink size={16} /> Apri Zammad
                </Button>
              </a>
            )}
            <Button variant="primary" onClick={() => setNewOpen(true)}>
              <Plus size={16} /> Nuovo ticket
            </Button>
          </>
        }
      />
      <div className="grid grid-cols-1 gap-4 md:grid-cols-[230px_minmax(0,1fr)]">
        <nav aria-label="Viste di Zammad" className="space-y-3">
          <label className="relative block">
            <Search size={15} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted" />
            <input
              className="input !pl-8"
              placeholder="Cerca numero, titolo, cliente…"
              aria-label="Cerca nei ticket"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => e.key === "Escape" && setQ("")}
            />
          </label>
          {overviews.isError && <ErrorBox error={overviews.error} />}
          {overviews.isLoading && <p className="text-body-sm text-muted">Carico le viste…</p>}
          <select
            className="input md:hidden"
            aria-label="Vista"
            value={view ?? ""}
            onChange={(e) => {
              setQ("");
              setParams({ vista: e.target.value });
            }}
          >
            {list.map((o) => (
              <option key={o.link} value={o.link}>
                {overviewLabel(o)} ({o.count})
              </option>
            ))}
          </select>
          <ul className="hidden space-y-0.5 md:block">
            {list.map((o) => {
              const active = !searching && o.link === view;
              return (
                <li key={o.link}>
                  <button
                    onClick={() => {
                      setQ("");
                      setParams({ vista: o.link });
                    }}
                    aria-current={active ? "page" : undefined}
                    className={cx(
                      "flex w-full items-center justify-between gap-2 rounded-md px-3 py-1.5 text-left text-body-md",
                      active ? "bg-primary-container font-medium text-on-primary-container" : "text-muted hover:bg-subtle hover:text-fg",
                    )}
                  >
                    <span className="truncate">{overviewLabel(o)}</span>
                    <span className={cx("mono shrink-0 text-body-sm", o.count === 0 && "opacity-50")}>{o.count}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>

        <Card bodyClass="p-0">
          {(searching ? found.isError : tickets.isError) && (
            <div className="p-4">
              <ErrorBox error={searching ? found.error : tickets.error} />
            </div>
          )}
          {!rows && (searching ? found.isLoading : tickets.isLoading || overviews.isLoading) && <Loading />}
          {rows && rows.length === 0 && (
            <Empty icon={<Inbox size={36} />} title={searching ? "Nessun ticket trovato" : "Nessun ticket in questa vista"}>
              {searching
                ? "Prova con il numero del ticket o un'altra parola del titolo."
                : "Quando ne arriva uno lo vedi qui entro un minuto."}
            </Empty>
          )}
          {rows && rows.length > 0 && (
            <div className="flex items-center justify-end gap-2 border-b border-line px-4 py-2">
              <ArrowDownUp size={14} className="text-muted" />
              <select
                className="input-sm !w-auto"
                aria-label="Ordina i ticket"
                value={sort}
                onChange={(e) => {
                  const v = e.target.value as TicketSort;
                  setSort(v);
                  localStorage.setItem(SORT_KEY, v);
                }}
              >
                {Object.entries(SORT_LABEL).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
          )}
          {rows && rows.length > 0 && (
            <ul className="divide-y divide-line" aria-label="Ticket">
              {rows.map((t) => (
                <li key={t.id}>
                  <Link
                    to={`/ticket/${t.id}`}
                    className="grid grid-cols-[18px_minmax(0,1fr)_auto] items-start gap-x-3 px-4 py-2.5 hover:bg-subtle focus-visible:bg-subtle"
                    onClick={(e) => {
                      if (e.metaKey || e.ctrlKey) return;
                      e.preventDefault();
                      navigate(`/ticket/${t.id}`, { state: { from: `/ticket?${params.toString()}` } });
                    }}
                  >
                    <span className="mt-0.5" title={`Priorità: ${priorityLabel(t.priority)}`}>
                      <PriorityIcon p={deskPriority(t.priority)} />
                    </span>
                    <span className="min-w-0">
                      <span className="flex items-baseline gap-2">
                        <span className="mono shrink-0 text-body-sm text-muted">#{t.number}</span>
                        <span className="truncate font-medium">{t.title || "(senza titolo)"}</span>
                      </span>
                      <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-body-sm text-muted">
                        <StateBadge name={t.state} kind={t.kind} />
                        {t.escalated && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-danger-bg px-2 py-0.5 text-label-sm font-medium text-danger-text">
                            <AlarmClock size={12} /> In ritardo
                          </span>
                        )}
                        {t.who && (
                          <span className="inline-flex min-w-0 items-center gap-1">
                            <Building2 size={12} className="shrink-0" />
                            <span className="truncate">{t.who}</span>
                          </span>
                        )}
                        <span className="inline-flex items-center gap-1">
                          <User size={12} /> {t.owner || <em>nessuno</em>}
                        </span>
                        {t.work_item_id && (
                          <span className="rounded bg-subtle px-1.5 text-label-sm text-subtle-fg">{itemCode(t.work_item_id)}</span>
                        )}
                      </span>
                    </span>
                    <span
                      className="text-right text-body-sm whitespace-nowrap text-muted"
                      title={t.updated_at ? fmtDateTime(t.updated_at) : undefined}
                    >
                      {t.updated_at ? fmtAgo(t.updated_at) : ""}
                      {t.articles > 0 && (
                        <span className="mt-0.5 flex items-center justify-end gap-1">
                          <MessageSquareText size={12} /> {t.articles}
                        </span>
                      )}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      {newOpen && <NewTicketModal onClose={() => setNewOpen(false)} onCreated={(id) => navigate(`/ticket/${id}`)} />}
    </div>
  );
}

// ================================================================ ticket

export function TicketPage() {
  return (
    <Gate>
      <TicketView />
    </Gate>
  );
}

function TicketView() {
  const id = Number(useParams().id);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const key = ["desk-ticket", id];
  const t = useQuery({
    queryKey: key,
    queryFn: () => api.get<DeskTicket>(`/zammad/desk/tickets/${id}`),
    enabled: id > 0,
    refetchInterval: 45_000,
    ...net,
  });
  const set = (d: DeskTicket) => {
    qc.setQueryData(key, d);
    void qc.invalidateQueries({ queryKey: ["desk-overviews"] });
    void qc.invalidateQueries({ queryKey: ["desk-overview"] });
  };
  if (t.isLoading) return <Loading />;
  if (t.isError || !t.data)
    return (
      <div className="space-y-3">
        <BackLink />
        <ErrorBox error={t.error ?? "Ticket non trovato"} />
      </div>
    );
  const d = t.data;
  return (
    // Niente scorrimento laterale: quello che fosse ancora più largo dello schermo (testi delle email) si taglia qui.
    <div className="min-w-0 overflow-x-clip">
      <BackLink />
      <TicketHeader d={d} onChange={set} fetching={t.isFetching} onRefresh={() => void t.refetch()} />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-4">
          <Thread d={d} />
          <Composer d={d} onSent={set} />
        </div>
        <aside className="space-y-4">
          <Properties d={d} onChange={set} />
          <CustomerCard d={d} />
          <TagsCard d={d} />
          <EasyFlowCard d={d} onLinked={() => void t.refetch()} />
          <SimilarCard d={d} />
          <MoreCard d={d} onMerged={(into) => navigate(into ? `/ticket/${into}` : "/ticket", { replace: true })} />
        </aside>
      </div>
    </div>
  );
}

function BackLink() {
  const navigate = useNavigate();
  return (
    <button
      onClick={() => (history.length > 1 ? navigate(-1) : navigate("/ticket"))}
      className="mb-3 inline-flex items-center gap-1 text-body-sm text-muted hover:text-fg"
    >
      <ArrowLeft size={14} /> Ticket
    </button>
  );
}

function TicketHeader({
  d,
  onChange,
  fetching,
  onRefresh,
}: {
  d: DeskTicket;
  onChange: (d: DeskTicket) => void;
  fetching: boolean;
  onRefresh: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(d.title);
  const state = d.states.find((s) => s.id === d.state_id);
  useEffect(() => setTitle(d.title), [d.title]);
  const save = async () => {
    setEditing(false);
    const v = title.trim();
    if (!v || v === d.title) return setTitle(d.title);
    try {
      onChange(await api.put<DeskTicket>(`/zammad/desk/tickets/${d.id}`, { title: v }));
    } catch (e) {
      setTitle(d.title);
      toast(errText(e), { tone: "error" });
    }
  };
  return (
    <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0 flex-1">
        <div className="mb-1 flex flex-wrap items-center gap-2 text-body-sm text-muted">
          <span className="mono">#{d.number}</span>
          <StateBadge name={state?.name ?? ""} kind={d.kind} />
          {d.escalated && (
            <span className="inline-flex items-center gap-1 rounded-full bg-danger-bg px-2 py-0.5 text-label-sm font-medium text-danger-text">
              <AlarmClock size={12} /> In ritardo dal {fmtDateTime(d.escalation_at)}
            </span>
          )}
          {d.kind === "pending" && d.pending_time && (
            <span className="inline-flex items-center gap-1">
              <AlarmClock size={12} /> in attesa fino al {fmtDateTime(d.pending_time)}
            </span>
          )}
          <span>· aggiornato {fmtAgo(d.updated_at)}</span>
        </div>
        {editing ? (
          <input
            autoFocus
            className="input text-headline-md font-semibold"
            aria-label="Titolo del ticket"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => void save()}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
              if (e.key === "Escape") {
                setTitle(d.title);
                setEditing(false);
              }
            }}
          />
        ) : (
          <h1 className="text-headline-lg font-semibold break-words [overflow-wrap:anywhere]">
            <button className="max-w-full rounded text-left hover:bg-subtle" title="Cambia il titolo" onClick={() => setEditing(true)}>
              {title || "(senza titolo)"}
            </button>
          </h1>
        )}
      </div>
      <div className="flex gap-2">
        <Button variant="ghost" title="Aggiorna" aria-label="Aggiorna" onClick={onRefresh}>
          <RefreshCw size={16} className={cx(fetching && "animate-spin")} />
        </Button>
        <a href={d.url} target="_blank" rel="noreferrer" className="inline-flex">
          <Button>
            <ExternalLink size={16} /> In Zammad
          </Button>
        </a>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- conversazione

function Thread({ d }: { d: DeskTicket }) {
  const [all, setAll] = useState(false);
  const list = d.articles;
  // Le conversazioni lunghe mostrano il primo messaggio e gli ultimi 6; il resto a richiesta.
  const hidden = !all && list.length > 8 ? list.length - 7 : 0;
  const shown = hidden ? [list[0], ...list.slice(-6)] : list;
  return (
    <div className="space-y-3" aria-label="Conversazione">
      {shown.map((a, i) => (
        <div key={a.id}>
          {hidden > 0 && i === 1 && (
            <button
              onClick={() => setAll(true)}
              className="mb-3 w-full rounded-md border border-dashed border-line py-2 text-body-sm text-muted hover:bg-subtle"
            >
              Mostra altri {hidden} messaggi
            </button>
          )}
          <ArticleCard ticket={d.id} a={a} />
        </div>
      ))}
      {list.length === 0 && <p className="text-body-md text-muted">Nessun messaggio.</p>}
    </div>
  );
}

const KIND_ICON: Record<string, typeof Mail> = { email: Mail, phone: Phone, note: FileText, web: MessageSquareText };

function senderName(from: string) {
  return from.replace(/\s*<[^>]*>\s*$/, "").replace(/^"|"$/g, "") || from;
}

function ArticleCard({ ticket, a }: { ticket: number; a: DeskArticle }) {
  const customer = a.sender === "Customer";
  const system = a.sender === "System";
  const Icon = KIND_ICON[a.kind] ?? MessageSquareText;
  const kindLabel = a.internal
    ? "Nota interna"
    : (({ email: "Email", phone: "Telefonata", note: "Nota", web: "Dal portale", sms: "SMS" } as Record<string, string>)[a.kind] ?? a.kind);
  const files = a.attachments.filter((f) => !f.inline);
  return (
    <article
      className={cx(
        "min-w-0 rounded-lg border px-4 py-3",
        a.internal
          ? "border-warning/40 bg-warning-bg/50"
          : customer
            ? "border-line bg-surface"
            : system
              ? "border-line bg-subtle/60"
              : "border-primary/25 bg-primary/5",
        !customer && "sm:ml-8",
        customer && "sm:mr-8",
      )}
    >
      <header className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-body-sm">
        <span className="font-semibold text-fg">{senderName(a.from) || (customer ? "Cliente" : "Agente")}</span>
        <span className={cx("inline-flex items-center gap-1", a.internal ? "text-warning-text" : "text-muted")}>
          {a.internal ? <Lock size={12} /> : <Icon size={12} />} {kindLabel}
        </span>
        {a.to && !a.internal && a.kind === "email" && <span className="truncate text-muted">a {a.to}</span>}
        {a.time_unit && (
          <span className="inline-flex items-center gap-1 text-muted">
            <Clock size={12} /> {a.time_unit} min
          </span>
        )}
        <span className="ml-auto text-muted" title={fmtDateTime(a.created_at)}>
          {fmtAgo(a.created_at)}
        </span>
      </header>
      {a.cc && <p className="mb-1 text-body-sm text-muted">Cc: {a.cc}</p>}
      <ArticleText ticket={ticket} a={a} />
      {files.length > 0 && (
        <ul className="mt-3 flex flex-wrap gap-2">
          {files.map((f) => (
            <li key={f.id}>
              <button
                onClick={() => void download(ticket, a.id, f)}
                className="inline-flex max-w-72 items-center gap-1.5 rounded-md border border-line bg-surface px-2 py-1 text-body-sm hover:bg-subtle"
                title={`Scarica ${f.name}`}
              >
                <Paperclip size={13} className="shrink-0 text-muted" />
                <span className="truncate">{f.name}</span>
                <span className="shrink-0 text-muted">{fmtSize(f.size)}</span>
                <Download size={13} className="shrink-0 text-muted" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}

/** Testo del messaggio: le righe `[[img:ID]]` diventano le immagini allegate; le parti citate si aprono a richiesta. */
function ArticleText({ ticket, a }: { ticket: number; a: DeskArticle }) {
  const [quoted, setQuoted] = useState(false);
  const lines = a.text.split("\n");
  // La citazione della mail precedente: da «Il … ha scritto:» / «On … wrote:» / «-----Original Message» in giù.
  const cut = lines.findIndex(
    (l, i) =>
      i > 0 && /^(il .+ ha scritto:|on .+ wrote:|-{2,}\s*(original message|messaggio originale)|da:\s.+|from:\s.+)$/i.test(l.trim()),
  );
  const body = cut > 0 && !quoted ? lines.slice(0, cut) : lines;
  const parts: ReactNode[] = [];
  let buf: string[] = [];
  const flush = () => {
    if (buf.length)
      parts.push(
        <p key={`t${parts.length}`} className="whitespace-pre-wrap">
          {buf.join("\n").replace(/^\n+|\n+$/g, "")}
        </p>,
      );
    buf = [];
  };
  for (const l of body) {
    const m = /^\[\[img:(\d+)\]\]$/.exec(l.trim());
    if (m) {
      flush();
      const f = a.attachments.find((x) => x.id === Number(m[1]));
      if (f) parts.push(<InlineImage key={`i${f.id}`} ticket={ticket} article={a.id} f={f} />);
    } else buf.push(l);
  }
  flush();
  return (
    <div className="min-w-0 space-y-2 text-body-md break-words [overflow-wrap:anywhere]">
      {parts}
      {cut > 0 && (
        <button
          onClick={() => setQuoted(!quoted)}
          className="rounded bg-subtle px-2 text-body-sm text-muted hover:text-fg"
          aria-expanded={quoted}
        >
          {quoted ? "Nascondi il messaggio citato" : "··· messaggio citato"}
        </button>
      )}
    </div>
  );
}

function InlineImage({ ticket, article, f }: { ticket: number; article: number; f: DeskAttachment }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let u: string | null = null;
    let alive = true;
    fetchAttachment(ticket, article, f.id)
      .then((b) => {
        u = URL.createObjectURL(b);
        if (alive) setUrl(u);
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
      if (u) URL.revokeObjectURL(u);
    };
  }, [ticket, article, f.id]);
  if (failed) return <span className="text-body-sm text-muted">[immagine {f.name} non disponibile]</span>;
  if (!url) return <span className="block h-24 w-40 animate-pulse rounded bg-subtle" aria-label={`Carico ${f.name}`} />;
  return (
    // Mai più larga del messaggio (anche sul telefono): il collegamento non si allarga oltre il contenitore.
    <a href={url} target="_blank" rel="noreferrer" className="block w-fit max-w-full">
      <img src={url} alt={f.name} className="block h-auto max-h-96 max-w-full rounded border border-line object-contain" />
    </a>
  );
}

// ---------------------------------------------------------------- ordinamento dell'elenco

const SORT_LABEL = {
  zammad: "Ordine della vista di Zammad",
  updated_desc: "Aggiornati di recente",
  updated_asc: "Aggiornati meno di recente",
  created_desc: "Aperti di recente",
  created_asc: "Aperti da più tempo",
} as const;
type TicketSort = keyof typeof SORT_LABEL;
const SORT_KEY = "ticket-sort";

function readSort(): TicketSort {
  const v = localStorage.getItem(SORT_KEY);
  return v && v in SORT_LABEL ? (v as TicketSort) : "zammad";
}

/** Ordina per data di aggiornamento o di apertura; le date mancanti vanno in fondo. */
export function sortTickets(rows: DeskRow[] | undefined, sort: TicketSort): DeskRow[] | undefined {
  if (!rows || sort === "zammad") return rows;
  const field = sort.startsWith("updated") ? "updated_at" : "created_at";
  const dir = sort.endsWith("desc") ? -1 : 1;
  const t = (r: DeskRow) => {
    const v = Date.parse(r[field]);
    return Number.isNaN(v) ? null : v;
  };
  return [...rows].sort((a, b) => {
    const x = t(a);
    const y = t(b);
    if (x === null || y === null) return x === null ? (y === null ? 0 : 1) : -1;
    return (x - y) * dir;
  });
}

// ---------------------------------------------------------------- risposta

type Kind = "note" | "email" | "phone";

function Composer({ d, onSent }: { d: DeskTicket; onSent: (d: DeskTicket) => void }) {
  const [kind, setKind] = useState<Kind>("note");
  // Il messaggio in html (editor formattato); le bozze di prima erano testo semplice.
  const [text, setText] = useState("");
  const editor = useRef<RichEditorHandle>(null);
  const sig = useEmailSignature(d.group_id, kind === "email", d);
  const signature = sig.html;
  const sigLoading = sig.loading;
  const [to, setTo] = useState(() => mainAddress(d.reply_to));
  const [cc, setCc] = useState("");
  // «Rispondi a tutti»: chi era in A e Cc nell'ultima email del cliente.
  const everyone = useMemo(() => replyAllCc(d), [d]);
  const ccList = emailsIn(cc);
  const replyAll = everyone.length > 0 && everyone.every((a) => ccList.includes(a));
  const [subject, setSubject] = useState(d.title);
  const [files, setFiles] = useState<File[]>([]);
  const [minutes, setMinutes] = useState("");
  const [logHours, setLogHours] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [modules, setModules] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  // Bozza in html; quelle di prima (testo semplice) stavano in ticket-draft-<id> e si convertono una volta.
  const draftKey = `ticket-draft-html-${d.id}`;
  useEffect(() => {
    const old = `ticket-draft-${d.id}`;
    const plain = localStorage.getItem(old);
    localStorage.removeItem(old);
    setText(localStorage.getItem(draftKey) ?? (plain ? textToHtml(plain) : ""));
  }, [draftKey, d.id]);
  const empty = isEmptyHtml(text);
  useEffect(() => {
    if (!empty) localStorage.setItem(draftKey, text);
    else localStorage.removeItem(draftKey);
  }, [text, empty, draftKey]);
  useEffect(() => {
    setTo(mainAddress(d.reply_to));
    setSubject(d.title);
  }, [d.reply_to, d.title]);

  const time = Number(minutes.replace(",", "."));
  const send = async () => {
    if (busy || sigLoading || (empty && files.length === 0)) return;
    if (
      kind === "email" &&
      !(await ask({
        title: "Inviare l'email al cliente?",
        message: `Zammad la invia subito a ${to}${ccList.length > 0 ? `, in copia a ${ccList.join(", ")}` : ""}. ${signature ? `In fondo: ${SIGNATURE_PHRASE[sig.mode]}.` : "Senza firma."}`,
        confirmLabel: "Invia",
      }))
    )
      return;
    setBusy(true);
    setError(null);
    try {
      const clean = cleanHtml(text).html;
      const body = {
        kind,
        text: htmlToText(clean),
        html: withSignature(clean, kind === "email" ? signature : ""),
        to,
        cc,
        subject,
        time_unit: time > 0 ? time : null,
        log_hours: d.work_item_id && logHours && time > 0 ? Math.round((time / 60) * 100) / 100 : null,
        files: await Promise.all(files.map(async (f) => ({ name: f.name, mime: f.type, data: await fileBase64(f) }))),
      };
      onSent(await api.post<DeskTicket>(`/zammad/desk/tickets/${d.id}/articles`, body));
      setText("");
      setFiles([]);
      setMinutes("");
      toast(kind === "email" ? "Email inviata" : kind === "phone" ? "Telefonata registrata" : "Nota aggiunta");
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const total = files.reduce((n, f) => n + f.size, 0);
  return (
    <Card bodyClass="space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-md border border-line bg-subtle p-0.5" role="tablist" aria-label="Tipo di risposta">
          {(
            [
              ["note", "Nota interna", Lock],
              ["email", "Email al cliente", Mail],
              ["phone", "Telefonata", Phone],
            ] as const
          ).map(([v, label, Icon]) => (
            <button
              key={v}
              role="tab"
              aria-selected={kind === v}
              onClick={() => setKind(v)}
              className={cx(
                "inline-flex items-center gap-1.5 rounded-[5px] px-3 py-1 text-body-sm font-medium",
                kind === v ? "bg-surface text-fg shadow-sm" : "text-muted hover:text-fg",
              )}
            >
              <Icon size={14} /> {label}
            </button>
          ))}
        </div>
        <Button size="sm" variant="ghost" onClick={() => setModules(true)}>
          <MessageSquareText size={14} /> Risposte pronte
        </Button>
      </div>
      {kind === "email" && (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-[auto_1fr] sm:items-center">
          <span className="text-body-sm text-muted">A</span>
          <input
            className="input-sm"
            aria-label="Destinatario"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            placeholder="email del cliente"
          />
          {everyone.length > 0 && (
            <>
              <span className="hidden sm:block" />
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex rounded-md border border-line bg-subtle p-0.5" role="group" aria-label="Destinatari">
                  {(
                    [
                      [false, "Rispondi", Mail],
                      [true, `Rispondi a tutti (+${everyone.length})`, Users],
                    ] as const
                  ).map(([all, label, Icon]) => (
                    <button
                      key={String(all)}
                      type="button"
                      aria-pressed={replyAll === all}
                      onClick={() =>
                        setCc(
                          all
                            ? [...ccList, ...everyone.filter((a) => !ccList.includes(a))].join(", ")
                            : ccList.filter((a) => !everyone.includes(a)).join(", "),
                        )
                      }
                      className={cx(
                        "inline-flex items-center gap-1.5 rounded-[5px] px-2.5 py-0.5 text-body-sm font-medium",
                        replyAll === all ? "bg-surface text-fg shadow-sm" : "text-muted hover:text-fg",
                      )}
                    >
                      <Icon size={13} /> {label}
                    </button>
                  ))}
                </div>
                {!replyAll && (
                  <span className="min-w-0 truncate text-body-sm text-muted">in copia nell'ultima email: {everyone.join(", ")}</span>
                )}
              </div>
            </>
          )}
          <span className="text-body-sm text-muted">Cc</span>
          <input className="input-sm" aria-label="Copia a" value={cc} onChange={(e) => setCc(e.target.value)} placeholder="facoltativo" />
          <span className="text-body-sm text-muted">Oggetto</span>
          <input className="input-sm" aria-label="Oggetto" value={subject} onChange={(e) => setSubject(e.target.value)} />
        </div>
      )}
      <RichEditor
        ref={editor}
        note={kind === "note"}
        ariaLabel="Messaggio"
        placeholder={
          kind === "note"
            ? "Nota visibile solo ai colleghi…"
            : kind === "email"
              ? "Risposta al cliente…"
              : "Cosa vi siete detti al telefono…"
        }
        value={text}
        onChange={setText}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            void send();
          }
        }}
      />
      {kind === "email" && <SignatureBox sig={sig} group={d.group} />}
      {files.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {files.map((f, i) => (
            <li key={i} className="inline-flex max-w-64 items-center gap-1.5 rounded-md border border-line px-2 py-0.5 text-body-sm">
              <Paperclip size={12} className="shrink-0 text-muted" />
              <span className="truncate">{f.name}</span>
              <span className="text-muted">{fmtSize(f.size)}</span>
              <button
                aria-label={`Togli ${f.name}`}
                onClick={() => setFiles(files.filter((_, j) => j !== i))}
                className="text-muted hover:text-danger"
              >
                <X size={13} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {total > 20 * 1024 * 1024 && <p className="text-body-sm text-danger-text">Gli allegati superano 20 MB.</p>}
      <div className="flex flex-wrap items-center gap-3">
        <input
          ref={fileRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            setFiles([...files, ...Array.from(e.target.files ?? [])]);
            e.target.value = "";
          }}
        />
        <Button size="sm" variant="ghost" onClick={() => fileRef.current?.click()}>
          <Paperclip size={14} /> Allega
        </Button>
        <label className="inline-flex items-center gap-1.5 text-body-sm text-muted" title="Tempo contabilizzato nel ticket di Zammad">
          <Clock size={14} />
          <input
            className="input-sm w-16"
            inputMode="decimal"
            aria-label="Minuti di lavoro"
            placeholder="0"
            value={minutes}
            onChange={(e) => setMinutes(e.target.value.replace(/[^\d.,]/g, ""))}
          />
          minuti
        </label>
        {d.work_item_id && time > 0 && (
          <label className="inline-flex items-center gap-1.5 text-body-sm">
            <input type="checkbox" checked={logHours} onChange={(e) => setLogHours(e.target.checked)} /> anche nel timesheet di{" "}
            {itemCode(d.work_item_id)}
          </label>
        )}
        <span className="ml-auto text-label-sm text-muted">Ctrl+Invio</span>
        <Button
          variant="primary"
          disabled={busy || sigLoading || (empty && !files.length) || total > 20 * 1024 * 1024}
          onClick={() => void send()}
        >
          <Send size={15} /> {busy ? "Invio…" : kind === "email" ? "Invia email" : kind === "phone" ? "Registra" : "Aggiungi nota"}
        </Button>
      </div>
      <ErrorBox error={error} />
      {modules && (
        <TextModulesModal
          onClose={() => setModules(false)}
          onPick={(m) => {
            const name = d.customer.name.split(" ")[0] ?? "";
            const filled = m.text
              .replace(/#\{ticket\.customer\.firstname\}/g, name)
              .replace(/#\{ticket\.number\}/g, d.number)
              .replace(/#\{ticket\.title\}/g, d.title);
            editor.current?.append(textToHtml(filled));
            setModules(false);
          }}
        />
      )}
    </Card>
  );
}

type SigTicket = Pick<DeskTicket, "number" | "title" | "group" | "customer">;

/** La firma in fondo a un'email al cliente: quella scelta in Impostazioni, cambiabile per questa email. */
function useEmailSignature(group: number | undefined, on: boolean, t?: SigTicket) {
  const mine = useMySignature().data;
  const [choice, setChoice] = useState<SignatureMode | null>(null);
  const mode = choice ?? mine.mode;
  const groupSig = useGroupSignature(group, on && mode !== "none");
  const html = useMemo(() => signatureHtml(mode, mine.html, groupSig.data, t), [mode, mine.html, groupSig.data, t]);
  return { mode, setMode: setChoice, html, loading: on && mode !== "none" && groupSig.isLoading, failed: groupSig.isError };
}

function SignatureBox({ sig, group }: { sig: ReturnType<typeof useEmailSignature>; group: string }) {
  return (
    <div className="rounded-md border border-dashed border-line p-3">
      <label className="mb-2 flex flex-wrap items-center gap-2 text-body-sm text-muted">
        Firma
        <select
          className="input-sm w-auto"
          aria-label="Firma di questa email"
          value={sig.mode}
          onChange={(e) => sig.setMode(e.target.value as SignatureMode)}
        >
          {(["group", "mine", "none"] as const).map((m) => (
            <option key={m} value={m}>
              {SIGNATURE_LABEL[m]}
            </option>
          ))}
        </select>
        <Link to="/impostazioni?sezione=collegamenti" className="text-primary hover:underline">
          imposta la tua firma
        </Link>
      </label>
      {sig.loading ? (
        <p className="text-body-sm text-muted">Carico la firma del gruppo…</p>
      ) : sig.html ? (
        <div
          className="rich-html max-h-48 overflow-auto rounded border border-line p-2 text-body-sm"
          dangerouslySetInnerHTML={{ __html: sig.html }}
        />
      ) : (
        <p className="text-body-sm text-muted">
          {sig.mode === "none"
            ? "L'email parte senza firma."
            : sig.mode === "mine"
              ? "Non hai ancora una firma tua: scrivila o incollala da Outlook in Impostazioni → Collegamenti."
              : sig.failed
                ? "Non riesco a leggere la firma del gruppo da Zammad: l'email partirebbe senza firma."
                : `Il gruppo ${group || "scelto"} non ha una firma in Zammad: l'email parte senza firma.`}
        </p>
      )}
    </div>
  );
}

function TextModulesModal({ onClose, onPick }: { onClose: () => void; onPick: (m: TextModule) => void }) {
  const [q, setQ] = useState("");
  const list = useQuery({
    queryKey: ["desk-text-modules"],
    queryFn: () => api.get<TextModule[]>("/zammad/desk/text-modules"),
    staleTime: 600_000,
    ...net,
  });
  const shown = (list.data ?? []).filter((m) => `${m.name} ${m.keywords} ${m.text}`.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <Modal title="Risposte pronte di Zammad" onClose={onClose} width="max-w-2xl">
      <input
        autoFocus
        className="input mb-3"
        placeholder="Cerca…"
        aria-label="Cerca una risposta pronta"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      {list.isLoading && <Loading />}
      {list.isError && <ErrorBox error={list.error} />}
      {list.data && shown.length === 0 && (
        <p className="text-body-md text-muted">
          Nessuna risposta pronta{q ? " trovata" : ": si creano in Zammad (Gestione → Moduli di testo)"}.
        </p>
      )}
      <ul className="max-h-[50vh] divide-y divide-line overflow-y-auto">
        {shown.map((m) => (
          <li key={m.id}>
            <button onClick={() => onPick(m)} className="block w-full px-2 py-2 text-left hover:bg-subtle">
              <span className="block font-medium">{m.name}</span>
              <span className="line-clamp-2 text-body-sm text-muted">{m.text}</span>
            </button>
          </li>
        ))}
      </ul>
    </Modal>
  );
}

// ---------------------------------------------------------------- proprietà

function toLocalInput(iso: string) {
  if (!iso) return "";
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function tomorrowNine() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return toLocalInput(d.toISOString());
}

function Properties({ d, onChange }: { d: DeskTicket; onChange: (d: DeskTicket) => void }) {
  const [state, setState] = useState(d.state_id);
  const [prio, setPrio] = useState(d.priority_id);
  const [owner, setOwner] = useState(d.owner_id);
  const [group, setGroup] = useState(d.group_id);
  const [pending, setPending] = useState(toLocalInput(d.pending_time));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const reset = () => {
    setState(d.state_id);
    setPrio(d.priority_id);
    setOwner(d.owner_id);
    setGroup(d.group_id);
    setPending(toLocalInput(d.pending_time));
    setError(null);
  };
  useEffect(reset, [d]); // eslint-disable-line react-hooks/exhaustive-deps
  const pendingState = d.states.find((s) => s.id === state)?.kind === "pending";
  const dirty =
    state !== d.state_id ||
    prio !== d.priority_id ||
    owner !== d.owner_id ||
    group !== d.group_id ||
    (pendingState && pending !== toLocalInput(d.pending_time));

  const save = async (patch?: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    try {
      const body: Record<string, unknown> = patch ?? {};
      if (!patch) {
        if (state !== d.state_id) body.state_id = state;
        if (prio !== d.priority_id) body.priority_id = prio;
        if (owner !== d.owner_id) body.owner_id = owner;
        if (group !== d.group_id) body.group_id = group;
        if (pendingState) {
          if (!pending) throw new Error("Scegli fino a quando resta in attesa");
          body.pending_time = new Date(pending).toISOString();
        }
      }
      onChange(await api.put<DeskTicket>(`/zammad/desk/tickets/${d.id}`, body));
      toast("Ticket aggiornato");
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  const closed = d.states.find((s) => s.kind === "closed");
  const select = (label: string, value: number, set: (v: number) => void, opts: DeskOpt[], fmt: (o: DeskOpt) => string = (o) => o.name) => (
    <Field label={label}>
      <select className="input" value={value} onChange={(e) => set(Number(e.target.value))}>
        {opts.map((o) => (
          <option key={o.id} value={o.id}>
            {fmt(o)}
          </option>
        ))}
      </select>
    </Field>
  );
  return (
    <Card
      title="Ticket"
      actions={
        <div className="flex gap-1">
          {d.owner_id !== d.me && d.me > 1 && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void save({ owner_id: d.me })}>
              Prendilo tu
            </Button>
          )}
          {closed && d.kind !== "closed" && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void save({ state_id: closed.id })}>
              Chiudi
            </Button>
          )}
        </div>
      }
      bodyClass="space-y-3 p-4"
    >
      {select(
        "Stato",
        state,
        (v) => {
          setState(v);
          if (d.states.find((s) => s.id === v)?.kind === "pending" && !pending) setPending(tomorrowNine());
        },
        d.states,
        (o) => stateLabel(o.name),
      )}
      {pendingState && (
        <Field label="In attesa fino al" icon={AlarmClock}>
          <input type="datetime-local" className="input" value={pending} onChange={(e) => setPending(e.target.value)} />
        </Field>
      )}
      {select("Priorità", prio, setPrio, d.priorities, (o) => priorityLabel(o.name))}
      {select("Gruppo", group, setGroup, d.groups)}
      {select("Responsabile", owner, setOwner, d.owners, (o) => (o.id === d.me ? `${o.name} (tu)` : o.name))}
      {group !== d.group_id && (
        <p className="text-body-sm text-muted">I responsabili ammessi nel nuovo gruppo li controlla Zammad al salvataggio.</p>
      )}
      <ErrorBox error={error} />
      {dirty && (
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={reset} disabled={busy}>
            Annulla
          </Button>
          <Button size="sm" variant="primary" onClick={() => void save()} disabled={busy}>
            {busy ? "Salvo…" : "Salva"}
          </Button>
        </div>
      )}
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 border-t border-line pt-3 text-body-sm">
        <dt className="text-muted">Creato</dt>
        <dd>{fmtDateTime(d.created_at)}</dd>
        {d.time_unit > 0 && (
          <>
            <dt className="text-muted">Tempo</dt>
            <dd>{d.time_unit.toLocaleString("it-IT")} min contabilizzati</dd>
          </>
        )}
      </dl>
    </Card>
  );
}

function CustomerCard({ d }: { d: DeskTicket }) {
  const c = d.customer;
  return (
    <Card title="Cliente" bodyClass="space-y-1 p-4 text-body-md">
      <p className="font-medium">{c.name || "—"}</p>
      {d.org && (
        <p className="flex items-center gap-1.5 text-muted">
          <Building2 size={14} /> {d.org}
        </p>
      )}
      {c.email && (
        <a href={`mailto:${c.email}`} className="flex items-center gap-1.5 break-all text-primary hover:underline">
          <Mail size={14} className="shrink-0" /> {c.email}
        </a>
      )}
      {c.phone && (
        <a href={`tel:${c.phone.replace(/\s/g, "")}`} className="flex items-center gap-1.5 text-primary hover:underline">
          <Phone size={14} /> {c.phone}
        </a>
      )}
    </Card>
  );
}

function TagsCard({ d }: { d: DeskTicket }) {
  const [tags, setTags] = useState(d.tags);
  const [add, setAdd] = useState("");
  useEffect(() => setTags(d.tags), [d.tags]);
  const change = async (tag: string, remove: boolean) => {
    const v = tag.trim();
    if (!v || (!remove && tags.includes(v))) return;
    const before = tags;
    setTags(remove ? tags.filter((t) => t !== v) : [...tags, v]);
    try {
      const r = await api.post<{ tags: string[] }>(`/zammad/desk/tickets/${d.id}/tags`, { tag: v, remove });
      setTags(r.tags ?? []);
    } catch (e) {
      setTags(before);
      toast(errText(e), { tone: "error" });
    }
  };
  return (
    <Card title="Tag" icon={Tag} bodyClass="p-4">
      <div className="flex flex-wrap gap-1.5">
        {tags.map((t) => (
          <span key={t} className="inline-flex items-center gap-1 rounded-full bg-subtle px-2 py-0.5 text-body-sm">
            {t}
            <button aria-label={`Togli il tag ${t}`} onClick={() => void change(t, true)} className="text-muted hover:text-danger">
              <X size={12} />
            </button>
          </span>
        ))}
        <input
          className="input-sm min-w-24 flex-1"
          placeholder="+ tag"
          aria-label="Aggiungi un tag"
          value={add}
          onChange={(e) => setAdd(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === ",") {
              e.preventDefault();
              void change(add, false);
              setAdd("");
            }
          }}
        />
      </div>
    </Card>
  );
}

function EasyFlowCard({ d, onLinked }: { d: DeskTicket; onLinked: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Card title="In EasyFlow" bodyClass="p-4 text-body-md">
      {d.work_item_id ? (
        <p>
          Collegato a{" "}
          <Link to={`/lavori/${d.work_item_id}`} className="font-medium text-primary hover:underline">
            {itemCode(d.work_item_id)}
          </Link>
          : i messaggi diventano commenti e la chiusura vale per tutti e due.
        </p>
      ) : (
        <>
          <p className="mb-3 text-muted">Non ancora collegato a un lavoro.</p>
          <Button onClick={() => setOpen(true)}>
            <Plus size={15} /> Cosa da fare o lavoro
          </Button>
        </>
      )}
      {open && (
        <ZammadImportModal
          initial={{
            id: d.id,
            number: d.number,
            title: d.title,
            state: d.states.find((s) => s.id === d.state_id)?.name ?? "",
            priority: d.priorities.find((p) => p.id === d.priority_id)?.name ?? "",
            org_id: d.org_id,
            org_name: d.org,
            customer: d.customer.name,
            updated_at: d.updated_at,
          }}
          onClose={() => setOpen(false)}
          onDone={onLinked}
        />
      )}
    </Card>
  );
}

function SimilarCard({ d }: { d: DeskTicket }) {
  const words = useMemo(() => keywords(d.title), [d.title]);
  const q = words.join(" ");
  const found = useQuery({
    queryKey: ["desk-similar", q],
    queryFn: () => api.get<{ tickets: DeskRow[] }>(`/zammad/desk/search?q=${encodeURIComponent(q)}`),
    enabled: words.length > 0,
    staleTime: 300_000,
    ...net,
  });
  // Prima quelli dello stesso cliente, poi i chiusi (sono quelli che dicono come si è risolto).
  const list = (found.data?.tickets ?? [])
    .filter((t) => t.id !== d.id)
    .sort(
      (a, b) =>
        Number(b.who === (d.org || d.customer.name)) - Number(a.who === (d.org || d.customer.name)) ||
        Number(b.kind === "closed") - Number(a.kind === "closed"),
    )
    .slice(0, 5);
  if (!words.length || (found.data && list.length === 0)) return null;
  return (
    <Card title="Ticket simili" bodyClass="p-2">
      {found.isLoading && <p className="px-2 py-1 text-body-sm text-muted">Cerco…</p>}
      <ul>
        {list.map((t) => (
          <li key={t.id}>
            <Link to={`/ticket/${t.id}`} className="block rounded px-2 py-1.5 hover:bg-subtle">
              <span className="block truncate text-body-md">
                <span className="mono text-body-sm text-muted">#{t.number}</span> {t.title}
              </span>
              <span className="flex items-center gap-2 text-body-sm text-muted">
                <StateBadge name={t.state} kind={t.kind} />
                <span className="truncate">{t.who}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function MoreCard({ d, onMerged }: { d: DeskTicket; onMerged: (into: number | null) => void }) {
  const [history, setHistory] = useState(false);
  const merge = async () => {
    const into = await askText({
      title: `Unisci #${d.number} in un altro ticket`,
      message: "Questo ticket viene chiuso come «unito» e la conversazione passa all'altro. Non si può annullare.",
      placeholder: "Numero del ticket di destinazione",
      confirmLabel: "Unisci",
    });
    if (!into) return;
    try {
      const r = await api.post<{ into: number | null }>(`/zammad/desk/tickets/${d.id}/merge`, { into });
      toast(`Ticket #${d.number} unito`);
      onMerged(r.into);
    } catch (e) {
      toast(errText(e), { tone: "error" });
    }
  };
  return (
    <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="ghost" onClick={() => setHistory(true)}>
        <History size={14} /> Cronologia
      </Button>
      <Button size="sm" variant="ghost" onClick={() => void merge()}>
        <GitMerge size={14} /> Unisci…
      </Button>
      {history && <HistoryModal id={d.id} onClose={() => setHistory(false)} />}
    </div>
  );
}

/** Date e stati della cronologia leggibili: «2026-12-12T08:00:00Z» → «12 dic, 09:00», «open» → «Aperto». */
function historyText(what: string) {
  const dated = what.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z?/g, (iso) => fmtDateTime(iso));
  const m = /^stato: (.*?)(?: → (.*))?$/.exec(dated);
  if (!m) return dated;
  return m[2] ? `stato: ${stateLabel(m[1])} → ${stateLabel(m[2])}` : `stato: ${stateLabel(m[1])}`;
}

function HistoryModal({ id, onClose }: { id: number; onClose: () => void }) {
  const h = useQuery({
    queryKey: ["desk-history", id],
    queryFn: () => api.get<DeskHistoryLine[]>(`/zammad/desk/tickets/${id}/history`),
    ...net,
  });
  return (
    <Modal title="Cronologia del ticket" onClose={onClose} width="max-w-2xl">
      {h.isLoading && <Loading />}
      {h.isError && <ErrorBox error={h.error} />}
      <ul className="max-h-[60vh] space-y-1.5 overflow-y-auto text-body-md">
        {(h.data ?? []).map((l, i) => (
          <li key={i} className="grid grid-cols-[110px_1fr] gap-3">
            <span className="text-body-sm text-muted">{l.at ? fmtDateTime(l.at) : ""}</span>
            <span>
              {l.who && <strong className="font-medium">{l.who} </strong>}
              {historyText(l.what)}
            </span>
          </li>
        ))}
      </ul>
    </Modal>
  );
}

// ---------------------------------------------------------------- nuovo ticket

interface DeskForm {
  groups: DeskOpt[];
  default_group: string | null;
  states: DeskOpt[];
  priorities: DeskOpt[];
}

function NewTicketModal({ onClose, onCreated }: { onClose: () => void; onCreated: (id: number) => void }) {
  const form = useQuery({ queryKey: ["desk-form"], queryFn: () => api.get<DeskForm>("/zammad/desk/form"), ...net });
  const [title, setTitle] = useState("");
  const [group, setGroup] = useState(0);
  const [prio, setPrio] = useState(0);
  const [kind, setKind] = useState<Kind>("phone");
  const [text, setText] = useState("");
  const [assignMe, setAssignMe] = useState(true);
  const groupName = form.data?.groups.find((g) => g.id === group)?.name ?? "";
  const [q, setQ] = useState("");
  const query = useDebounced(q.trim());
  const [contact, setContact] = useState<ZammadContact | null>(null);
  const [newCustomer, setNewCustomer] = useState(false);
  const [nc, setNc] = useState({ firstname: "", lastname: "", email: "", phone: "", organization: "" });
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const found = useQuery({
    queryKey: ["zammad-contacts-q", query],
    queryFn: () => api.get<{ contacts: ZammadContact[] }>(`/zammad/contacts?q=${encodeURIComponent(query)}`),
    enabled: query.length >= 2 && !contact,
    ...net,
  });
  const sigTicket = useMemo<SigTicket>(
    () => ({ number: "", title, group: groupName, customer: { id: 0, name: contact?.name ?? "", email: contact?.email ?? "", phone: "" } }),
    [title, groupName, contact],
  );
  const sig = useEmailSignature(group || undefined, kind === "email", sigTicket);
  const empty = isEmptyHtml(text);
  useEffect(() => {
    const f = form.data;
    if (!f) return;
    if (!group) setGroup(f.groups.find((g) => g.name === f.default_group)?.id ?? f.groups[0]?.id ?? 0);
    if (!prio) setPrio(f.priorities.find((p) => /normal/i.test(p.name))?.id ?? f.priorities[0]?.id ?? 0);
  }, [form.data, group, prio]);

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      let customer = contact?.id ?? 0;
      if (newCustomer) {
        const c = await api.post<{ id: number; name: string }>("/zammad/desk/customers", nc);
        customer = c.id;
        setContact({ id: c.id, name: c.name, email: nc.email, org_name: nc.organization });
        setNewCustomer(false);
      }
      if (!customer) throw new Error("Scegli il cliente");
      const files64 = await Promise.all(files.map(async (f) => ({ name: f.name, mime: f.type, data: await fileBase64(f) })));
      const clean = cleanHtml(text).html;
      const r = await api.post<{ id: number; number: string }>("/zammad/desk/tickets", {
        title,
        group_id: group,
        customer_id: customer,
        kind,
        text: htmlToText(clean),
        html: withSignature(clean, kind === "email" ? sig.html : ""),
        priority_id: prio || null,
        assign_me: assignMe,
        files: files64,
      });
      toast(`Ticket #${r.number} creato`);
      onClose();
      onCreated(r.id);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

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
          <Button
            variant="primary"
            data-submit
            disabled={busy || sig.loading || !title.trim() || empty || (!contact && !newCustomer) || !group}
            onClick={() => void submit()}
          >
            {busy ? "Creo…" : "Crea il ticket"}
          </Button>
        </>
      }
    >
      {form.isError && <ErrorBox error={form.error} />}
      <div className="space-y-3">
        <Field
          label="Cliente"
          icon={User}
          hint={
            !newCustomer && !contact ? (
              <button className="text-primary hover:underline" onClick={() => setNewCustomer(true)}>
                + nuovo cliente
              </button>
            ) : undefined
          }
        >
          {contact ? (
            <div className="flex items-center justify-between gap-2 rounded-md border border-line px-3 py-2">
              <span className="min-w-0">
                <span className="block truncate font-medium">{contact.name}</span>
                <span className="block truncate text-body-sm text-muted">
                  {[contact.email, contact.org_name].filter(Boolean).join(" · ")}
                </span>
              </span>
              <Button size="sm" variant="ghost" onClick={() => setContact(null)}>
                Cambia
              </Button>
            </div>
          ) : newCustomer ? (
            <div className="grid grid-cols-1 gap-2 rounded-md border border-line p-3 sm:grid-cols-2">
              {(
                [
                  ["firstname", "Nome"],
                  ["lastname", "Cognome"],
                  ["email", "Email"],
                  ["phone", "Telefono"],
                ] as const
              ).map(([k, label]) => (
                <input
                  key={k}
                  className="input-sm"
                  placeholder={label}
                  aria-label={label}
                  value={nc[k]}
                  onChange={(e) => setNc({ ...nc, [k]: e.target.value })}
                />
              ))}
              <input
                className="input-sm sm:col-span-2"
                placeholder="Organizzazione (come si chiama in Zammad, facoltativa)"
                aria-label="Organizzazione"
                value={nc.organization}
                onChange={(e) => setNc({ ...nc, organization: e.target.value })}
              />
              <button className="text-left text-body-sm text-muted hover:text-fg sm:col-span-2" onClick={() => setNewCustomer(false)}>
                ← cerca tra i clienti di Zammad
              </button>
            </div>
          ) : (
            <>
              <input autoFocus className="input" placeholder="Nome, email o azienda" value={q} onChange={(e) => setQ(e.target.value)} />
              {found.data && (
                <ul className="mt-1 max-h-48 divide-y divide-line overflow-y-auto rounded-md border border-line">
                  {found.data.contacts.map((c) => (
                    <li key={c.id}>
                      <button className="block w-full px-3 py-1.5 text-left hover:bg-subtle" onClick={() => setContact(c)}>
                        <span className="block truncate">{c.name}</span>
                        <span className="block truncate text-body-sm text-muted">{[c.email, c.org_name].filter(Boolean).join(" · ")}</span>
                      </button>
                    </li>
                  ))}
                  {found.data.contacts.length === 0 && (
                    <li className="px-3 py-1.5 text-body-sm text-muted">Nessuno: crea un nuovo cliente.</li>
                  )}
                </ul>
              )}
            </>
          )}
        </Field>
        <Field label="Titolo">
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Di cosa si tratta" />
        </Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Gruppo">
            <select className="input" value={group} onChange={(e) => setGroup(Number(e.target.value))}>
              {(form.data?.groups ?? []).map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Priorità">
            <select className="input" value={prio} onChange={(e) => setPrio(Number(e.target.value))}>
              {(form.data?.priorities ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {priorityLabel(p.name)}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <Field label="Primo messaggio" group>
          <div className="mb-2 flex flex-wrap gap-3 text-body-md" role="radiogroup" aria-label="Tipo del primo messaggio">
            {(
              [
                ["phone", "Telefonata ricevuta"],
                ["email", "Email al cliente"],
                ["note", "Nota interna"],
              ] as const
            ).map(([v, label]) => (
              <label key={v} className="inline-flex items-center gap-1.5">
                <input type="radio" checked={kind === v} onChange={() => setKind(v)} /> {label}
              </label>
            ))}
          </div>
          <RichEditor ariaLabel="Testo del primo messaggio" value={text} onChange={setText} />
          {kind === "email" && (
            <div className="mt-2">
              <SignatureBox sig={sig} group={groupName} />
            </div>
          )}
        </Field>
        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-body-sm text-muted hover:text-fg">
            <Paperclip size={14} /> Allega
            <input type="file" multiple className="hidden" onChange={(e) => setFiles([...files, ...Array.from(e.target.files ?? [])])} />
          </label>
          {files.map((f, i) => (
            <span key={i} className="inline-flex items-center gap-1 rounded border border-line px-1.5 text-body-sm">
              {f.name}
              <button aria-label={`Togli ${f.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))}>
                <X size={12} />
              </button>
            </span>
          ))}
          <label className="ml-auto inline-flex items-center gap-1.5 text-body-md">
            <input type="checkbox" checked={assignMe} onChange={(e) => setAssignMe(e.target.checked)} /> Assegna a me
          </label>
        </div>
        <ErrorBox error={error} />
      </div>
    </Modal>
  );
}

/** Il destinatario principale: solo l'indirizzo, senza il nome («Mario <mario@x.it>» → «mario@x.it»). */
function mainAddress(replyTo: string): string {
  return emailsIn(replyTo)[0] ?? replyTo;
}
