import { useEffect, useState } from "react";
import { MyDayButton } from "../components/MyDayButton";
import { Link, useNavigate, useParams } from "react-router";
import { RepeatMark } from "../components/WorkRefs";
import { CheckCircle2, ExternalLink, Pencil, Play, Plus, RotateCcw, Square, Trash2, X } from "lucide-react";
import { useDialogs } from "../components/dialogs";
import {
  Avatar,
  Button,
  Card,
  CategoryBadge,
  Empty,
  ErrorBox,
  Loading,
  PRIORITY_ICON,
  PriorityBadge,
  Progress,
  STATUS_ICON,
  StatusBadge,
  cx,
} from "../components/ui";
import { deadlineText, itemProgress, progressText } from "../lib/progress";
import { ActivityText } from "./Dashboard";
import { Markdown, MarkdownHint } from "../components/Markdown";
import { toast } from "../components/toast";
import { ask } from "../components/confirm";
import { Attachments } from "../components/Attachments";
import { startTimer, stopTimer, useTimer } from "../lib/timer";
import { api, type Priority, type Status, type WorkItemDetail } from "../lib/api";
import { fmtAgo, fmtDate, fmtDateTime, fmtHours, todayISO } from "../lib/dates";
import { useAction, useActivity, useItem, useItems, useLookups, useMe, useResolvedId } from "../lib/hooks";
import {
  PRIORITIES,
  PRIORITY_FG,
  PRIORITY_LABEL,
  PRIORITY_RANK,
  STATUSES,
  STATUS_FG,
  STATUS_LABEL,
  itemCode,
  involves,
} from "../lib/labels";
import { isOverdue } from "../lib/workload";
import { describeItemRecurrence, nextAfterClose, nextOccurrence, recurrenceAnchor } from "../lib/recurrence";
import {
  Building2,
  CalendarDays,
  CalendarPlus,
  Flag,
  FolderKanban,
  History,
  Link2,
  Repeat,
  Server,
  Timer,
  UserRound,
  type LucideIcon,
} from "lucide-react";

export function WorkItemPage() {
  const id = Number(useParams().id);
  useResolvedId(id, "/lavori");
  const q = useItem(id);
  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-[250px_1fr]">
      <SideList current={id} />
      {q.isLoading ? <Loading /> : q.error ? <ErrorBox error={q.error} /> : <Detail item={q.data!} />}
    </div>
  );
}

function SideList({ current }: { current: number }) {
  const me = useMe().data;
  const items = (useItems("active").data ?? [])
    .filter((i) => i.status !== "inbox")
    .sort((a, b) => Number(involves(b, me?.id)) - Number(involves(a, me?.id)) || PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]);
  return (
    <aside className="hidden xl:block">
      <div className="sticky top-0">
        <h2 className="mb-2 px-2 text-body-sm font-semibold text-muted">Lavori attivi</h2>
        <nav className="max-h-[calc(100vh-140px)] space-y-0.5 overflow-y-auto">
          {items.map((i) => (
            <Link
              key={i.id}
              to={`/lavori/${i.id}`}
              className={cx(
                "block rounded-md px-2 py-2 text-body-sm",
                i.id === current ? "bg-primary-container text-on-primary-container" : "hover:bg-subtle",
              )}
            >
              <span className="mono block">
                {itemCode(i.id)}
                {i.owner_id === me?.id ? " · mio" : involves(i, me?.id) ? " · collaboro" : ""}
              </span>
              <span className="line-clamp-2 font-medium">
                {i.title}
                <RepeatMark item={i} />
              </span>
            </Link>
          ))}
        </nav>
      </div>
    </aside>
  );
}

function Detail({ item }: { item: WorkItemDetail }) {
  const L = useLookups();
  const me = useMe().data!;
  const navigate = useNavigate();
  const { openWorkItem, openLogTime } = useDialogs();
  const activity = useActivity({ work_item_id: item.id, limit: 30 });
  const patch = useAction((body: Record<string, unknown>) => api.patch(`/work-items/${item.id}`, body));
  const timer = useTimer();
  const timing = timer?.work_item_id === item.id;
  const closed = item.status === "done" || item.status === "cancelled";
  const project = L.project(item.project_id);
  const StatusIcon = STATUS_ICON[item.status];
  const PrioIcon = PRIORITY_ICON[item.priority];
  const customer = L.customer(item.customer_id);
  const [descEdit, setDescEdit] = useState(false);
  const [desc, setDesc] = useState(item.description);
  useEffect(() => setDesc(item.description), [item.description]);

  return (
    <div className="grid min-w-0 grid-cols-1 gap-6 lg:grid-cols-[1fr_300px]">
      <div className="min-w-0 space-y-6">
        <div className="card p-5">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <span className="mono">{itemCode(item.id)}</span>
            <CategoryBadge c={item.category} />
            <StatusBadge s={item.status} />
            <PriorityBadge p={item.priority} />
            {isOverdue(item) && <span className="text-body-sm font-medium text-danger">Scaduto</span>}
            <div className="ml-auto flex flex-wrap gap-2">
              {!closed && <MyDayButton item={item} withLabel />}
              <Button size="sm" variant="ghost" onClick={() => openWorkItem(item)}>
                <Pencil size={14} /> Modifica
              </Button>
              {!closed &&
                (timing ? (
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={() => {
                      const r = stopTimer();
                      if (r) openLogTime({ work_item_id: item.id, hours: r.hours });
                    }}
                  >
                    <Square size={12} fill="currentColor" /> Ferma e registra
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    onClick={() => {
                      if (timer) toast(`Timer spostato da ${itemCode(timer.work_item_id)} a ${itemCode(item.id)}`, { tone: "info" });
                      startTimer(item.id, item.title);
                    }}
                    title="Conta il tempo dell'intervento: fermandolo si registrano le ore"
                  >
                    <Play size={13} /> Avvia timer
                  </Button>
                ))}
              {closed ? (
                <Button size="sm" onClick={() => patch.mutate({ status: "in_progress" })}>
                  <RotateCcw size={14} /> Riapri
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() =>
                    patch.mutate({ status: "done" }, { onSuccess: () => toast(`${itemCode(item.id)} completato${nextAfterClose(item)}`) })
                  }
                >
                  <CheckCircle2 size={14} /> Segna come completato
                </Button>
              )}
            </div>
          </div>
          <h1 className="text-headline-lg font-semibold">
            {item.title}
            <RepeatMark item={item} className="ml-2 align-middle [&_svg]:size-5" />
          </h1>
          <RecurrenceInfo item={item} closed={closed} />
          <ItemProgressLine item={item} closed={closed} />
          <ErrorBox error={patch.error} />

          <dl className="mt-5 grid grid-cols-1 gap-x-6 gap-y-4 border-t border-line pt-4 sm:grid-cols-2 min-[1700px]:grid-cols-4">
            <Info label="Responsabile" icon={UserRound}>
              <select
                className="input-sm w-full"
                value={item.owner_id ?? ""}
                onChange={(e) => patch.mutate({ owner_id: e.target.value ? Number(e.target.value) : null })}
              >
                <option value="">Non assegnato</option>
                {L.activeUsers.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </select>
            </Info>
            <Info label="Stato e priorità" icon={Flag}>
              <div className="flex items-center gap-1.5">
                <StatusIcon size={16} strokeWidth={2.2} className={cx("shrink-0", STATUS_FG[item.status])} aria-hidden />
                <select
                  className="input-sm min-w-0 flex-1"
                  value={item.status}
                  onChange={(e) => patch.mutate({ status: e.target.value as Status })}
                >
                  {STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {STATUS_LABEL[s]}
                    </option>
                  ))}
                </select>
                <PrioIcon size={16} strokeWidth={2.4} className={cx("ml-1 shrink-0", PRIORITY_FG[item.priority])} aria-hidden />
                <select
                  className="input-sm min-w-0 flex-1"
                  value={item.priority}
                  onChange={(e) => patch.mutate({ priority: e.target.value as Priority })}
                >
                  {PRIORITIES.map((p) => (
                    <option key={p} value={p}>
                      {PRIORITY_LABEL[p]}
                    </option>
                  ))}
                </select>
              </div>
            </Info>
            <Info label="Inizio e scadenza" icon={CalendarDays} className="sm:col-span-2">
              <div className="grid grid-cols-[auto_1fr_auto] items-center gap-1">
                <span className="w-9 text-body-sm text-muted">dal</span>
                <input
                  type="date"
                  className="input-sm min-w-0"
                  value={item.start_date ?? ""}
                  onChange={(e) => patch.mutate({ start_date: e.target.value || null })}
                />
                <TimeField
                  value={item.start_time}
                  disabled={!item.start_date}
                  label="Ora di inizio"
                  onSave={(v) => patch.mutate({ start_time: v })}
                />
                <span className="w-9 text-body-sm text-muted">entro</span>
                <input
                  type="date"
                  className="input-sm min-w-0"
                  value={item.due_date ?? ""}
                  min={item.start_date ?? undefined}
                  onChange={(e) => patch.mutate({ due_date: e.target.value || null })}
                />
                <TimeField
                  value={item.due_time}
                  disabled={!item.due_date}
                  label="Ora di scadenza"
                  onSave={(v) => patch.mutate({ due_time: v })}
                />
              </div>
            </Info>
            <Info label="Stima / Effettive" icon={Timer}>
              <div className="flex items-center gap-2 text-body-md">
                <input
                  key={item.estimate_hours ?? "x"}
                  type="number"
                  min={0}
                  step={0.5}
                  className="input-sm w-20"
                  defaultValue={item.estimate_hours ?? ""}
                  placeholder="—"
                  onBlur={(e) => {
                    const v = e.target.value === "" ? null : Number(e.target.value);
                    if (v !== item.estimate_hours) patch.mutate({ estimate_hours: v });
                  }}
                />
                <span
                  className={cx("tabular-nums", item.estimate_hours !== null && item.actual_hours > item.estimate_hours && "text-danger")}
                >
                  h stimate · {fmtHours(item.actual_hours)}
                </span>
              </div>
            </Info>
            <Info label="Host / asset" icon={Server}>
              <TextField
                value={item.host}
                mono
                placeholder="srv-fs01, 10.0.1.12"
                label="Host o asset"
                onSave={(v) => patch.mutate({ host: v })}
              />
            </Info>
            <Info label="Riferimento esterno" icon={Link2}>
              <TextField
                value={item.external_ref}
                placeholder="Ticket del cliente o fornitore"
                label="Riferimento esterno"
                onSave={(v) => patch.mutate({ external_ref: v })}
                link
              />
            </Info>
            <Info label="Progetto" icon={FolderKanban}>
              {project ? (
                <Link to={`/progetti/${project.id}`} className="font-medium text-primary hover:underline">
                  {project.name}
                </Link>
              ) : (
                <span className="text-muted">Lavoro autonomo</span>
              )}
            </Info>
            <Info label="Cliente" icon={Building2}>
              {customer?.name ?? <span className="text-muted">Interno</span>}
            </Info>
            <Info label="Creato" icon={CalendarPlus}>
              {fmtDate(item.created_at)} da {L.user(item.created_by)?.name ?? "—"}
            </Info>
            <Info label={closed ? "Chiuso" : "Ultimo aggiornamento"} icon={History}>
              {closed ? fmtDate(item.completed_at) : fmtAgo(item.updated_at)}
            </Info>
          </dl>
        </div>

        <Card
          title="Descrizione"
          actions={
            !descEdit && (
              <Button size="sm" variant="ghost" onClick={() => setDescEdit(true)}>
                <Pencil size={14} /> Modifica
              </Button>
            )
          }
          bodyClass="p-4"
        >
          {descEdit ? (
            <div className="space-y-2">
              <textarea
                autoFocus
                className="input min-h-40"
                value={desc}
                onChange={(e) => setDesc(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.ctrlKey || e.metaKey))
                    patch.mutate({ description: desc }, { onSuccess: () => setDescEdit(false) });
                  if (e.key === "Escape") {
                    setDesc(item.description);
                    setDescEdit(false);
                  }
                }}
              />
              <div className="flex items-center justify-end gap-2">
                <span className="mr-auto text-label-sm text-muted">
                  <MarkdownHint /> · Ctrl+Invio salva
                </span>
                <Button
                  size="sm"
                  onClick={() => {
                    setDesc(item.description);
                    setDescEdit(false);
                  }}
                >
                  Annulla
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => patch.mutate({ description: desc }, { onSuccess: () => setDescEdit(false) })}
                >
                  Salva
                </Button>
              </div>
            </div>
          ) : item.description ? (
            <Markdown text={item.description} />
          ) : (
            <p className="text-body-md text-muted italic">Nessuna descrizione.</p>
          )}
        </Card>

        <Tasks item={item} />
        <Attachments itemId={item.id} />
        <Comments item={item} />

        <Card title="Cronologia">
          {(activity.data ?? []).length === 0 ? (
            <Empty>Nessuna attività registrata.</Empty>
          ) : (
            <ul className="divide-y divide-line">
              {activity.data!.map((a) => (
                <li key={a.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-body-sm">
                  <ActivityText a={a} showItem={false} />
                  <span className="shrink-0 text-label-sm text-muted">{fmtAgo(a.created_at)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {(me.role !== "member" || item.created_by === me.id) && (
          <div className="flex justify-end">
            <Button
              variant="danger"
              size="sm"
              onClick={async () => {
                if (
                  !(await ask({
                    title: `Eliminare ${itemCode(item.id)} «${item.title}»?`,
                    message: "Verranno eliminati anche commenti, attività, ore registrate e allegati. Non si può annullare.",
                    confirmLabel: "Elimina",
                    danger: true,
                  }))
                )
                  return;
                // Prima si lascia la pagina, così non si vede per un attimo «lavoro non trovato».
                navigate("/lavori");
                api
                  .del(`/work-items/${item.id}`)
                  .then(() => toast(`${itemCode(item.id)} eliminato`))
                  .catch((e) => toast(e instanceof Error ? e.message : String(e), { tone: "error" }));
              }}
            >
              <Trash2 size={14} /> Elimina lavoro
            </Button>
          </div>
        )}
      </div>

      <div className="space-y-6">
        <Collaborators item={item} />
        <Tags item={item} onSave={(tags) => patch.mutate({ tags })} />
        <Card
          title={`Ore registrate (${fmtHours(item.actual_hours)})`}
          actions={
            <Button size="sm" variant="ghost" onClick={() => openLogTime({ work_item_id: item.id })}>
              <Plus size={14} /> Registra
            </Button>
          }
        >
          <TimeList item={item} />
        </Card>
      </div>
    </div>
  );
}

/** Ora facoltativa: salvata quando si esce dal campo (non a ogni cifra). */
function TimeField({
  value,
  disabled,
  label,
  onSave,
}: {
  value?: string | null;
  disabled: boolean;
  label: string;
  onSave: (v: string | null) => void;
}) {
  const [v, setV] = useState(value ?? "");
  useEffect(() => setV(value ?? ""), [value]);
  const commit = () => {
    if ((v || null) !== (value ?? null)) onSave(v || null);
  };
  return (
    <input
      type="time"
      className="input-sm w-[5.75rem]"
      aria-label={label}
      title={disabled ? "Imposta prima la data" : "Facoltativa"}
      value={disabled ? "" : v}
      disabled={disabled}
      onChange={(e) => setV(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()}
    />
  );
}

/** Ripetizione del lavoro e collegamenti all'occorrenza precedente e alla successiva. */
function RecurrenceInfo({ item, closed }: { item: WorkItemDetail; closed: boolean }) {
  const all = useItems("all").data ?? [];
  const next = all.find((w) => w.recurrence_prev_id === item.id);
  const prev = item.recurrence_prev_id ? all.find((w) => w.id === item.recurrence_prev_id) : undefined;
  if (!item.recurrence && !prev && !next) return null;
  const anchor = recurrenceAnchor(item);
  const upcoming = item.recurrence && anchor && !closed ? nextOccurrence(anchor, item.recurrence, todayISO()) : null;
  const link = (w: { id: number }, label: string) => (
    <Link to={`/lavori/${w.id}`} className="text-primary hover:underline">
      {label} {itemCode(w.id)}
    </Link>
  );
  return (
    <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-body-sm text-muted">
      {item.recurrence && (
        <span className="inline-flex items-center gap-1.5 font-medium text-fg">
          <Repeat size={14} /> {describeItemRecurrence(item)}
        </span>
      )}
      {upcoming && <span>· al completamento il prossimo sarà per il {fmtDate(upcoming)}</span>}
      {item.recurrence && !closed && anchor && !upcoming && <span>· è l'ultimo della serie</span>}
      {prev && <span>· {link(prev, "precedente")}</span>}
      {next && (
        <span>
          · {link(next, "successivo")}
          {next.due_date || next.start_date ? ` (${fmtDate(next.due_date ?? next.start_date)})` : ""}
        </span>
      )}
    </p>
  );
}

function Info({
  label,
  children,
  className,
  icon: Icon,
}: {
  label: string;
  children: React.ReactNode;
  className?: string;
  icon?: LucideIcon;
}) {
  return (
    <div className={cx("min-w-0", className)}>
      <dt className="mb-1 flex items-center gap-1.5 text-label-sm font-medium text-muted">
        {Icon && <Icon size={13} strokeWidth={2.2} className="shrink-0" />}
        {label}
      </dt>
      <dd className="text-body-md">{children}</dd>
    </div>
  );
}

/** Campo di testo breve modificabile al volo: salva uscendo dal campo o con Invio; vuoto = nessun valore. */
function TextField({
  value,
  onSave,
  placeholder,
  label,
  mono,
  link,
}: {
  value?: string | null;
  onSave: (v: string | null) => void;
  placeholder: string;
  label: string;
  mono?: boolean;
  link?: boolean;
}) {
  const url = link && value && /^https?:\/\//i.test(value) ? value : null;
  return (
    <div className="flex items-center gap-1">
      <input
        key={value ?? ""}
        className={cx("input-sm w-full min-w-0", mono && "font-mono")}
        defaultValue={value ?? ""}
        placeholder={placeholder}
        maxLength={200}
        aria-label={label}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        onBlur={(e) => {
          const v = e.target.value.trim() || null;
          if (v !== (value ?? null)) onSave(v);
        }}
      />
      {url && (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="shrink-0 rounded p-1 text-primary hover:bg-subtle"
          aria-label="Apri il riferimento"
        >
          <ExternalLink size={14} />
        </a>
      )}
    </div>
  );
}

function Tasks({ item }: { item: WorkItemDetail }) {
  const L = useLookups();
  const [title, setTitle] = useState("");
  const add = useAction((t: string) => api.post(`/work-items/${item.id}/tasks`, { title: t, assignee_id: item.owner_id }));
  const upd = useAction(({ id, ...body }: { id: number } & Record<string, unknown>) => api.patch(`/tasks/${id}`, body));
  const del = useAction((id: number) => api.del(`/tasks/${id}`));
  const done = item.tasks.filter((t) => t.done).length;
  return (
    <Card
      title={
        <>
          Attività{" "}
          <span className="text-body-sm font-normal text-muted">
            ({done} / {item.tasks.length} completate)
          </span>
        </>
      }
      actions={
        <Link
          to={item.project_id ? `/gantt?progetto=${item.project_id}` : `/gantt?lavoro=${item.id}`}
          className="text-body-sm font-medium text-primary"
        >
          Apri nel Gantt
        </Link>
      }
    >
      <ul className="divide-y divide-line">
        {item.tasks.map((t) => (
          <li key={t.id} className="group flex items-center gap-3 px-4 py-2.5">
            <input
              type="checkbox"
              checked={t.done}
              onChange={(e) => upd.mutate({ id: t.id, done: e.target.checked })}
              className="h-4 w-4 accent-primary"
            />
            <span className={cx("min-w-0 flex-1 text-body-md", t.done && "text-muted line-through")}>
              {t.is_milestone && <span className="mr-1 text-warning">◆</span>}
              {t.title}
            </span>
            {t.start_date && (
              <span className="text-label-sm whitespace-nowrap text-muted">
                {fmtDate(t.start_date)}
                {t.duration_days ? ` · ${t.duration_days} g` : ""}
              </span>
            )}
            <select
              className="input-sm max-w-40"
              value={t.assignee_id ?? ""}
              onChange={(e) => upd.mutate({ id: t.id, assignee_id: e.target.value ? Number(e.target.value) : null })}
            >
              <option value="">—</option>
              {L.activeUsers.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
            <button
              onClick={async () =>
                (await ask({ title: `Eliminare l'attività «${t.title}»?`, confirmLabel: "Elimina", danger: true })) && del.mutate(t.id)
              }
              className="text-muted hover:text-danger sm:opacity-0 sm:group-hover:opacity-100 sm:focus:opacity-100"
              aria-label="Elimina attività"
            >
              <Trash2 size={15} />
            </button>
          </li>
        ))}
      </ul>
      <form
        className="flex items-center gap-2 border-t border-line px-4 py-2 focus-within:bg-bg focus-within:ring-2 focus-within:ring-primary/40 focus-within:ring-inset"
        onSubmit={(e) => {
          e.preventDefault();
          if (title.trim()) add.mutate(title.trim(), { onSuccess: () => setTitle("") });
        }}
      >
        <Plus size={16} className="text-muted" />
        <input
          className="flex-1 bg-transparent py-1 text-body-md outline-none"
          placeholder="Aggiungi un'attività e premi Invio"
          aria-label="Nuova attività"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </form>
    </Card>
  );
}

function Comments({ item }: { item: WorkItemDetail }) {
  const L = useLookups();
  const [body, setBody] = useState("");
  const post = useAction((b: string) => api.post(`/work-items/${item.id}/comments`, { body: b }));
  return (
    <Card title={`Commenti (${item.comments.length})`}>
      <ul className="divide-y divide-line">
        {item.comments.map((c) => (
          <li key={c.id} className="flex gap-3 px-4 py-3">
            <Avatar user={L.user(c.author_id)} name={c.author_name} size={30} />
            <div className="min-w-0">
              <div className="text-body-sm">
                <span className="font-medium">{c.author_name ?? "—"}</span>{" "}
                <span className="text-muted">· {fmtDateTime(c.created_at)}</span>
              </div>
              <Markdown text={c.body} className="mt-1" />
            </div>
          </li>
        ))}
      </ul>
      <form
        className="flex items-end gap-2 border-t border-line p-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (body.trim()) post.mutate(body.trim(), { onSuccess: () => setBody("") });
        }}
      >
        <textarea
          className="input min-h-10 flex-1 resize-y"
          rows={2}
          placeholder="Aggiornamento per il team (Markdown, Ctrl+Invio per pubblicare)…"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) (e.currentTarget.form as HTMLFormElement).requestSubmit();
          }}
        />
        <Button variant="primary" disabled={!body.trim() || post.isPending}>
          Pubblica
        </Button>
      </form>
    </Card>
  );
}

function Collaborators({ item }: { item: WorkItemDetail }) {
  const L = useLookups();
  const save = useAction((ids: number[]) => api.put(`/work-items/${item.id}/collaborators`, ids));
  const available = L.activeUsers.filter((u) => u.id !== item.owner_id && !item.collaborators.includes(u.id));
  return (
    <Card title="Collaboratori" bodyClass="p-4 space-y-2">
      {item.collaborators.length === 0 && <p className="text-body-sm text-muted">Nessun collaboratore.</p>}
      {item.collaborators.map((id) => (
        <div key={id} className="group flex items-center justify-between text-body-md">
          <span className="flex items-center gap-2">
            <Avatar user={L.user(id)} size={24} /> {L.user(id)?.name}
          </span>
          <button
            onClick={() => save.mutate(item.collaborators.filter((c) => c !== id))}
            className="text-muted opacity-0 group-hover:opacity-100 hover:text-danger"
            aria-label="Rimuovi"
          >
            <X size={15} />
          </button>
        </div>
      ))}
      {available.length > 0 && (
        <select
          className="input-sm w-full"
          value=""
          onChange={(e) => e.target.value && save.mutate([...item.collaborators, Number(e.target.value)])}
        >
          <option value="">+ Aggiungi collaboratore</option>
          {available.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name}
            </option>
          ))}
        </select>
      )}
    </Card>
  );
}

function Tags({ item, onSave }: { item: WorkItemDetail; onSave: (tags: string[]) => void }) {
  const [t, setT] = useState("");
  return (
    <Card title="Tag" bodyClass="p-4">
      <div className="mb-2 flex flex-wrap gap-1.5">
        {item.tags.length === 0 && <span className="text-body-sm text-muted">Nessun tag.</span>}
        {item.tags.map((tag) => (
          <span
            key={tag}
            className="inline-flex items-center gap-1 rounded-sm bg-subtle px-1.5 py-0.5 font-mono text-label-sm text-subtle-fg"
          >
            #{tag}
            <button onClick={() => onSave(item.tags.filter((x) => x !== tag))} className="hover:text-danger" aria-label={`Rimuovi ${tag}`}>
              <X size={12} />
            </button>
          </span>
        ))}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (t.trim()) {
            onSave([...item.tags, t.trim()]);
            setT("");
          }
        }}
      >
        <input
          className="input-sm w-full"
          placeholder="Nuovo tag + Invio"
          aria-label="Nuovo tag"
          value={t}
          onChange={(e) => setT(e.target.value)}
        />
      </form>
    </Card>
  );
}

function TimeList({ item }: { item: WorkItemDetail }) {
  const L = useLookups();
  const me = useMe().data!;
  const del = useAction((id: number) => api.del(`/time-entries/${id}`));
  if (item.time_entries.length === 0) return <Empty>Nessuna ora registrata.</Empty>;
  return (
    <ul className="divide-y divide-line">
      {item.time_entries.map((t) => (
        <li key={t.id} className="group flex items-start justify-between gap-2 px-4 py-2.5 text-body-sm">
          <div className="min-w-0">
            <div className="truncate font-medium">{t.note || item.tasks.find((k) => k.id === t.task_id)?.title || "Lavoro"}</div>
            <div className="text-label-sm text-muted">
              {L.user(t.user_id)?.name} · {t.date === todayISO() ? "oggi" : fmtDate(t.date)}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span className="font-medium tabular-nums">{fmtHours(t.hours)}</span>
            {(t.user_id === me.id || me.role !== "member") && (
              <button
                onClick={async () =>
                  (await ask({
                    title: `Eliminare ${fmtHours(t.hours)} del ${fmtDate(t.date)}?`,
                    confirmLabel: "Elimina",
                    danger: true,
                  })) && del.mutate(t.id)
                }
                className="text-muted hover:text-danger sm:opacity-0 sm:group-hover:opacity-100 sm:focus:opacity-100"
                aria-label="Elimina"
              >
                <Trash2 size={14} />
              </button>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Avanzamento sulle attività e quanto manca alla scadenza, sotto il titolo. */
function ItemProgressLine({ item, closed }: { item: WorkItemDetail; closed: boolean }) {
  const pr = itemProgress(item);
  const due = item.due_date && !closed ? deadlineText(item.due_date) : null;
  if (!item.tasks_total && !due) return null;
  return (
    <div className="mt-2 flex max-w-xl flex-wrap items-center gap-x-3 gap-y-1 text-body-sm">
      {item.tasks_total > 0 && (
        <>
          <Progress value={pr.pct} tone={pr.pct === 100 ? "bg-success" : "bg-primary"} className="w-40" />
          <span className="tabular-nums">
            <span className="font-medium">{pr.pct}%</span> <span className="text-muted">· {progressText(pr, item)} completate</span>
          </span>
        </>
      )}
      {due && (
        <span className={cx(due.late ? "font-medium text-danger" : due.soon ? "font-medium text-warning-text" : "text-muted")}>
          {/^scad/.test(due.text) ? due.text[0].toUpperCase() + due.text.slice(1) : `Scade ${due.text}`}
        </span>
      )}
    </div>
  );
}
