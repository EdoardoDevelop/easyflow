import { useEffect, useState } from "react";
import { MyDayButton } from "../components/MyDayButton";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { RepeatMark } from "../components/WorkRefs";
import { ArrowLeft, CheckCircle2, ExternalLink, Pencil, Play, Plus, RotateCcw, Square, Trash2, X } from "lucide-react";
import { MentionInput, useMentionHighlight } from "../components/MentionInput";
import { useDialogs } from "../components/dialogs";
import {
  Avatar,
  Button,
  Card,
  CategoryBadge,
  Empty,
  ErrorBox,
  IconTile,
  Loading,
  PRIORITY_ICON,
  Pill,
  Progress,
  STATUS_ICON,
  cx,
  type Tone,
} from "../components/ui";
import { deadlineText, itemProgress, progressText } from "../lib/progress";
import { ActivityText } from "./Dashboard";
import { Markdown, MarkdownHint } from "../components/Markdown";
import { toast } from "../components/toast";
import { ask } from "../components/confirm";
import { Attachments } from "../components/Attachments";
import { ZammadBox } from "../components/Zammad";
import { startTimer, stopTimer, useTimer } from "../lib/timer";
import { api, type WorkItemDetail } from "../lib/api";
import { fmtAgo, fmtDate, fmtDateTime, fmtHours, todayISO } from "../lib/dates";
import { changeItems } from "../lib/undo";
import { useAction, useActivity, useCategories, useItem, useItems, useLookups, useMe, useResolvedId } from "../lib/hooks";
import { createProjectFor } from "../lib/newProject";
import { draftFromRecurrence, RecurrenceField, recurrenceFromDraft } from "../components/RecurrenceField";
import {
  PRIORITIES,
  PRIORITY_CLASS,
  PRIORITY_LABEL,
  PRIORITY_RANK,
  STATUSES,
  STATUS_CLASS,
  STATUS_LABEL,
  itemCode,
  involves,
} from "../lib/labels";
import { isOverdue } from "../lib/workload";
import { describeItemRecurrence, nextOccurrence, recurrenceAnchor } from "../lib/recurrence";
import {
  AlertTriangle,
  Building2,
  CalendarClock,
  CalendarDays,
  CalendarPlus,
  ChevronDown,
  Clock,
  FileText,
  FolderKanban,
  History,
  Link2,
  ListChecks,
  MessageSquare,
  Repeat,
  Server,
  Tags,
  Timer,
  UserRound,
  Users,
  Wrench,
  type LucideIcon,
} from "lucide-react";

export function WorkItemPage() {
  const id = Number(useParams().id);
  useResolvedId(id, "/lavori");
  const q = useItem(id);
  // L'elenco dei lavori a sinistra solo sugli schermi molto larghi: altrimenti toglie spazio al lavoro.
  return (
    <div className="grid grid-cols-1 gap-6 2xl:grid-cols-[250px_1fr]">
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
    <aside className="hidden 2xl:block">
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
  const { openLogTime } = useDialogs();
  const patch = useAction((body: Record<string, unknown>) => api.patch(`/work-items/${item.id}`, body));
  const timer = useTimer();
  const timing = timer?.work_item_id === item.id;
  const closed = item.status === "done" || item.status === "cancelled";
  const project = L.project(item.project_id);
  const customer = L.customer(item.customer_id);
  const owner = L.user(item.owner_id);
  const canDelete = me.role !== "member" || item.created_by === me.id;

  const remove = async () => {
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
  };

  return (
    <div className="grid min-w-0 grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
      <div className="min-w-0 space-y-6">
        <BackButton />
        {/* Intestazione: di cosa si tratta, a che punto è, cosa si può fare. */}
        <div className="card p-5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="mono">{itemCode(item.id)}</span>
            <CategorySelect item={item} onChange={(category) => patch.mutate({ category })} />
            {isOverdue(item) && (
              <Pill className="bg-danger-bg text-danger-text">
                <AlertTriangle size={13} strokeWidth={2.4} /> Scaduto
              </Pill>
            )}
            {/* Sul telefono i pulsanti stanno in una riga loro, sotto codice e categoria. */}
            <div className="flex w-full flex-wrap items-center gap-1.5 sm:ml-auto sm:w-auto">
              {!closed && <MyDayButton item={item} className="border" />}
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
                    <Play size={13} /> Timer
                  </Button>
                ))}
              {closed ? (
                <Button size="sm" onClick={() => void changeItems([item], { status: "in_progress" }, "riaperto")}>
                  <RotateCcw size={14} /> Riapri
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="primary"
                  className="ml-auto sm:ml-0"
                  onClick={() => void changeItems([item], { status: "done" }, "completato")}
                >
                  <CheckCircle2 size={14} /> Completa
                </Button>
              )}
            </div>
          </div>

          <TitleEdit item={item} onSave={(title) => patch.mutate({ title })} />

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <PillSelect
              label="Stato"
              value={item.status}
              icon={STATUS_ICON[item.status]}
              className={STATUS_CLASS[item.status]}
              options={STATUSES.map((s) => ({ value: s, label: STATUS_LABEL[s] }))}
              onChange={(v) => void changeItems([item], { status: v }, STATUS_LABEL[v].toLowerCase())}
            />
            <PillSelect
              label="Priorità"
              value={item.priority}
              icon={PRIORITY_ICON[item.priority]}
              className={PRIORITY_CLASS[item.priority]}
              options={PRIORITIES.map((p) => ({ value: p, label: `Priorità ${PRIORITY_LABEL[p].toLowerCase()}` }))}
              onChange={(v) => void changeItems([item], { priority: v }, `priorità ${PRIORITY_LABEL[v].toLowerCase()}`)}
            />
            <span className="mx-1 hidden h-4 w-px bg-line sm:block" aria-hidden />
            <span className="inline-flex items-center gap-1.5 text-body-sm">
              {owner ? (
                <>
                  <Avatar user={owner} size={20} /> {owner.name}
                </>
              ) : (
                <span className="text-muted">Non assegnato</span>
              )}
            </span>
            {customer && (
              <span className="inline-flex items-center gap-1.5 text-body-sm text-subtle-fg">
                <Building2 size={14} className="text-muted" /> {customer.name}
              </span>
            )}
            {project && (
              <Link to={`/progetti/${project.id}`} className="inline-flex items-center gap-1.5 text-body-sm text-primary hover:underline">
                <FolderKanban size={14} /> {project.name}
              </Link>
            )}
          </div>

          <RecurrenceInfo item={item} closed={closed} />
          <RecurrenceEdit item={item} onSave={(recurrence, done) => patch.mutate({ recurrence }, { onSuccess: done })} />
          <ItemProgressLine item={item} closed={closed} />
          <ErrorBox error={patch.error} />
        </div>

        <Description item={item} onSave={(description, done) => patch.mutate({ description }, { onSuccess: done })} />
        <Tasks item={item} />
        <Comments item={item} />
        <Attachments itemId={item.id} />
        <ActivityLog item={item} />
      </div>

      {/* Pannello dei dettagli: gli stessi gruppi e colori della finestra «Modifica». */}
      <aside className="space-y-6">
        <section className="card divide-y divide-line">
          <PropGroup icon={Users} tone="violet" title="Chi">
            <Prop label="Responsabile" icon={UserRound}>
              <select
                className="input-ghost w-full"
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
            </Prop>
            <Prop label="Collaboratori" icon={Users} top>
              <Collaborators item={item} />
            </Prop>
          </PropGroup>

          <PropGroup icon={CalendarDays} tone="green" title="Quando">
            <Prop label="Inizio" icon={CalendarPlus}>
              <div className="flex gap-1">
                <input
                  type="date"
                  className="input-ghost min-w-0 flex-1"
                  aria-label="Data di inizio"
                  value={item.start_date ?? ""}
                  onChange={(e) => patch.mutate({ start_date: e.target.value || null })}
                />
                <TimeField
                  value={item.start_time}
                  disabled={!item.start_date}
                  label="Ora di inizio"
                  onSave={(v) => patch.mutate({ start_time: v })}
                />
              </div>
            </Prop>
            <Prop label="Scadenza" icon={CalendarClock}>
              <div className="flex gap-1">
                <input
                  type="date"
                  className={cx("input-ghost min-w-0 flex-1", isOverdue(item) && "text-danger")}
                  aria-label="Scadenza"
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
            </Prop>
          </PropGroup>

          <PropGroup icon={Timer} tone="amber" title="Ore">
            <Prop label="Stima" icon={Timer}>
              <div className="flex items-center gap-1">
                <input
                  key={item.estimate_hours ?? "x"}
                  type="number"
                  min={0}
                  step={0.5}
                  className="input-ghost w-20"
                  aria-label="Ore stimate"
                  defaultValue={item.estimate_hours ?? ""}
                  placeholder="Aggiungi"
                  onBlur={(e) => {
                    const v = e.target.value === "" ? null : Number(e.target.value);
                    if (v !== item.estimate_hours) patch.mutate({ estimate_hours: v });
                  }}
                />
                {item.estimate_hours !== null && <span className="text-body-sm text-muted">ore</span>}
              </div>
            </Prop>
            <Prop label="Effettive" icon={Clock}>
              <HoursUsed item={item} />
            </Prop>
          </PropGroup>

          <PropGroup icon={Wrench} tone="teal" title="Riferimenti">
            <Prop label="Cliente" icon={Building2}>
              <select
                className="input-ghost w-full"
                aria-label="Cliente"
                value={item.customer_id ?? ""}
                onChange={(e) => patch.mutate({ customer_id: e.target.value ? Number(e.target.value) : null })}
              >
                <option value="">Interno</option>
                {L.customers
                  .filter((c) => !c.archived || c.id === item.customer_id)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
              </select>
            </Prop>
            <Prop label="Progetto" icon={FolderKanban}>
              <select
                className="input-ghost w-full"
                aria-label="Progetto"
                value={item.project_id ?? ""}
                onChange={(e) => {
                  if (e.target.value === "__new") return void createProjectFor([item], me.id);
                  const p = L.project(e.target.value ? Number(e.target.value) : null);
                  patch.mutate(p && !item.customer_id ? { project_id: p.id, customer_id: p.customer_id } : { project_id: p?.id ?? null });
                }}
              >
                <option value="">Nessuno</option>
                {L.projects
                  .filter((p) => p.status !== "done" || p.id === item.project_id)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                <option value="__new">+ Nuovo progetto…</option>
              </select>
            </Prop>
            <Prop label="Host" icon={Server}>
              <TextField
                value={item.host}
                mono
                placeholder="Aggiungi host"
                label="Host o asset"
                onSave={(v) => patch.mutate({ host: v })}
              />
            </Prop>
            <Prop label="Ticket" icon={Link2}>
              <TextField
                value={item.external_ref}
                placeholder="Aggiungi riferimento"
                label="Riferimento esterno"
                onSave={(v) => patch.mutate({ external_ref: v })}
                link
              />
            </Prop>
            <Prop label="Tag" icon={Tags} top>
              <TagEditor item={item} onSave={(tags) => patch.mutate({ tags })} />
            </Prop>
          </PropGroup>

          <div className="space-y-0.5 px-4 py-3 text-label-sm text-muted">
            <p>
              Creato il {fmtDate(item.created_at)} da {L.user(item.created_by)?.name ?? "—"}
            </p>
            <p>{closed ? `Chiuso il ${fmtDate(item.completed_at)}` : `Aggiornato ${fmtAgo(item.updated_at)}`}</p>
          </div>
        </section>

        <ZammadBox item={item} />

        <Card
          icon={Clock}
          tone="amber"
          title={`Ore registrate (${fmtHours(item.actual_hours)})`}
          actions={
            <Button size="sm" variant="ghost" onClick={() => openLogTime({ work_item_id: item.id })}>
              <Plus size={14} /> Registra
            </Button>
          }
        >
          <TimeList item={item} />
        </Card>

        {canDelete && (
          <div className="flex justify-end">
            <Button variant="danger" size="sm" onClick={remove}>
              <Trash2 size={14} /> Elimina lavoro
            </Button>
          </div>
        )}
      </aside>
    </div>
  );
}

/** Gruppo del pannello dei dettagli, con icona colorata (stessi colori della finestra «Modifica»). */
function PropGroup({ icon, tone, title, children }: { icon: LucideIcon; tone: Tone; title: string; children: React.ReactNode }) {
  return (
    <div className="px-4 py-3">
      <h3 className="mb-2 flex items-center gap-2 text-body-sm font-semibold">
        <IconTile icon={icon} tone={tone} size={22} />
        {title}
      </h3>
      <dl className="space-y-1">{children}</dl>
    </div>
  );
}

/** Riga «etichetta → valore» del pannello dei dettagli. */
function Prop({ label, icon: Icon, children, top }: { label: string; icon: LucideIcon; children: React.ReactNode; top?: boolean }) {
  return (
    <div className={cx("grid min-h-8 grid-cols-[92px_minmax(0,1fr)] gap-2", top ? "items-start" : "items-center")}>
      <dt className={cx("flex items-center gap-1.5 text-body-sm text-muted", top && "pt-1.5")}>
        <Icon size={13} strokeWidth={2.2} className="shrink-0" />
        {label}
      </dt>
      <dd className="min-w-0 text-body-md">{children}</dd>
    </div>
  );
}

/** Stato o priorità come etichetta colorata che si cambia con un clic. */
function PillSelect<T extends string>({
  label,
  value,
  options,
  onChange,
  icon: Icon,
  className,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  icon: LucideIcon;
  className: string;
}) {
  return (
    <label
      className={cx(
        "relative inline-flex cursor-pointer items-center gap-1.5 rounded-md py-1 pr-1.5 pl-2 text-body-sm font-medium transition hover:brightness-95",
        className,
      )}
      title={`${label}: clic per cambiare`}
    >
      <Icon size={14} strokeWidth={2.2} aria-hidden />
      <select
        aria-label={label}
        className="cursor-pointer appearance-none bg-transparent pr-4 outline-none"
        value={value}
        onChange={(e) => onChange(e.target.value as T)}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value} className="bg-surface text-fg">
            {o.label}
          </option>
        ))}
      </select>
      <ChevronDown size={13} className="pointer-events-none absolute right-1.5 opacity-70" aria-hidden />
    </label>
  );
}

/** Ore registrate rispetto alla stima, con una barra che diventa rossa se si sfora. */
function HoursUsed({ item }: { item: WorkItemDetail }) {
  const est = item.estimate_hours;
  const over = est !== null && est > 0 && item.actual_hours > est;
  return (
    <div className="px-2">
      <span className={cx("font-medium tabular-nums", over && "text-danger")}>{fmtHours(item.actual_hours)}</span>
      {est !== null && est > 0 && (
        <>
          <span className="text-body-sm text-muted"> su {fmtHours(est)}</span>
          <Progress value={Math.min(100, (item.actual_hours / est) * 100)} tone={over ? "bg-danger" : "bg-warning"} className="mt-1" />
        </>
      )}
    </div>
  );
}

function Description({ item, onSave }: { item: WorkItemDetail; onSave: (description: string, done: () => void) => void }) {
  const [edit, setEdit] = useState(false);
  const [desc, setDesc] = useState(item.description);
  useEffect(() => setDesc(item.description), [item.description]);
  const cancel = () => {
    setDesc(item.description);
    setEdit(false);
  };
  return (
    <Card
      icon={FileText}
      tone="blue"
      title="Descrizione"
      actions={
        !edit && (
          <Button size="sm" variant="ghost" onClick={() => setEdit(true)}>
            <Pencil size={14} /> {item.description ? "Modifica" : "Scrivi"}
          </Button>
        )
      }
      bodyClass="p-4"
    >
      {edit ? (
        <div className="space-y-2">
          <textarea
            autoFocus
            className="input min-h-40"
            value={desc}
            onChange={(e) => setDesc(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) onSave(desc, () => setEdit(false));
              if (e.key === "Escape") cancel();
            }}
          />
          <div className="flex items-center justify-end gap-2">
            <span className="mr-auto text-label-sm text-muted">
              <MarkdownHint /> · Ctrl+Invio salva
            </span>
            <Button size="sm" onClick={cancel}>
              Annulla
            </Button>
            <Button size="sm" variant="primary" onClick={() => onSave(desc, () => setEdit(false))}>
              Salva
            </Button>
          </div>
        </div>
      ) : item.description ? (
        <Markdown text={item.description} />
      ) : (
        <button type="button" onClick={() => setEdit(true)} className="w-full text-left text-body-md text-muted italic hover:text-fg">
          Nessuna descrizione: clic per aggiungere dettagli, passi da seguire o note per i colleghi.
        </button>
      )}
    </Card>
  );
}

/** Cronologia del lavoro: le ultime voci, le altre a richiesta. */
function ActivityLog({ item }: { item: WorkItemDetail }) {
  const activity = useActivity({ work_item_id: item.id, limit: 30 });
  const [all, setAll] = useState(false);
  const list = activity.data ?? [];
  const shown = all ? list : list.slice(0, 5);
  return (
    <Card icon={History} tone="slate" title="Cronologia">
      {list.length === 0 ? (
        <Empty>Nessuna attività registrata.</Empty>
      ) : (
        <>
          <ul className="divide-y divide-line">
            {shown.map((a) => (
              <li key={a.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-body-sm">
                <ActivityText a={a} showItem={false} />
                <span className="shrink-0 text-label-sm text-muted">{fmtAgo(a.created_at)}</span>
              </li>
            ))}
          </ul>
          {list.length > 5 && (
            <button
              type="button"
              onClick={() => setAll(!all)}
              className="w-full border-t border-line px-4 py-2 text-left text-body-sm font-medium text-primary hover:bg-subtle"
            >
              {all ? "Mostra meno" : `Mostra tutte (${list.length})`}
            </button>
          )}
        </>
      )}
    </Card>
  );
}

/**
 * Ora facoltativa: senza data non compare, senza ora è solo un'icona per aggiungerla (la data resta leggibile).
 * Salvata quando si esce dal campo, non a ogni cifra.
 */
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
  const [open, setOpen] = useState(false);
  useEffect(() => setV(value ?? ""), [value]);
  const commit = () => {
    if ((v || null) !== (value ?? null)) onSave(v || null);
    setOpen(false);
  };
  if (disabled) return null;
  if (!value && !open)
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="shrink-0 rounded-md p-1.5 text-muted hover:bg-subtle hover:text-fg"
        title="Aggiungi un'ora"
        aria-label={label}
      >
        <Clock size={14} />
      </button>
    );
  return (
    <input
      type="time"
      autoFocus={open}
      className="input-ghost w-[5.75rem] shrink-0"
      aria-label={label}
      title="Ora facoltativa"
      value={v}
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
        className={cx("input-ghost w-full", mono && "font-mono text-body-sm")}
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
      icon={ListChecks}
      tone="green"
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
          // Sul telefono la persona va sotto il titolo, così il nome si legge intero.
          <li key={t.id} className="group flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2.5 sm:flex-nowrap">
            <input
              type="checkbox"
              checked={t.done}
              onChange={(e) => upd.mutate({ id: t.id, done: e.target.checked })}
              className="h-4 w-4 accent-primary"
            />
            <span className={cx("min-w-0 flex-1 basis-[calc(100%-2rem)] text-body-md sm:basis-0", t.done && "text-muted line-through")}>
              {t.is_milestone && <span className="mr-1 text-warning">◆</span>}
              {t.title}
            </span>
            {t.start_date && (
              <span className="hidden text-label-sm whitespace-nowrap text-muted sm:inline">
                {fmtDate(t.start_date)}
                {t.duration_days ? ` · ${t.duration_days} g` : ""}
              </span>
            )}
            <select
              className="input-sm ml-7 min-w-0 flex-1 sm:ml-0 sm:max-w-40 sm:flex-none"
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
  const highlight = useMentionHighlight();
  return (
    <Card icon={MessageSquare} tone="violet" title={`Commenti (${item.comments.length})`}>
      <ul className="divide-y divide-line">
        {item.comments.map((c) => (
          <li key={c.id} className="flex gap-3 px-4 py-3">
            <Avatar user={L.user(c.author_id)} name={c.author_name} size={30} />
            <div className="min-w-0">
              <div className="text-body-sm">
                <span className="font-medium">{c.author_name ?? (c.body.includes("· da Zammad") ? "Zammad" : "—")}</span>{" "}
                <span className="text-muted">· {fmtDateTime(c.created_at)}</span>
              </div>
              <Markdown text={c.body} className="mt-1" highlight={highlight} />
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
        <MentionInput
          className="input min-h-10 w-full resize-y"
          placeholder="Aggiornamento per il team: @nome per avvisare qualcuno (Ctrl+Invio per pubblicare)…"
          value={body}
          onChange={setBody}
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
    <div className="space-y-0.5">
      {item.collaborators.map((id) => (
        <div key={id} className="group flex items-center justify-between rounded-md px-2 py-1 hover:bg-subtle">
          <span className="flex min-w-0 items-center gap-2 truncate">
            <Avatar user={L.user(id)} size={20} /> {L.user(id)?.name}
          </span>
          <button
            onClick={() => save.mutate(item.collaborators.filter((c) => c !== id))}
            className="text-muted opacity-0 group-hover:opacity-100 hover:text-danger focus:opacity-100"
            aria-label={`Togli ${L.user(id)?.name ?? "collaboratore"}`}
          >
            <X size={14} />
          </button>
        </div>
      ))}
      {available.length > 0 && (
        <select
          className="input-ghost w-full text-muted"
          value=""
          aria-label="Aggiungi collaboratore"
          onChange={(e) => e.target.value && save.mutate([...item.collaborators, Number(e.target.value)])}
        >
          <option value="">+ Aggiungi</option>
          {available.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

function TagEditor({ item, onSave }: { item: WorkItemDetail; onSave: (tags: string[]) => void }) {
  const [t, setT] = useState("");
  return (
    <div>
      {item.tags.length > 0 && (
        <div className="flex flex-wrap gap-1 px-2 pt-1 pb-1">
          {item.tags.map((tag) => (
            <span
              key={tag}
              className="inline-flex items-center gap-1 rounded-sm bg-teal-bg px-1.5 py-0.5 font-mono text-label-sm text-teal-text"
            >
              #{tag}
              <button onClick={() => onSave(item.tags.filter((x) => x !== tag))} className="hover:text-danger" aria-label={`Togli ${tag}`}>
                <X size={12} />
              </button>
            </span>
          ))}
        </div>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (t.trim() && !item.tags.includes(t.trim())) onSave([...item.tags, t.trim()]);
          setT("");
        }}
      >
        <input
          className="input-ghost w-full"
          placeholder="Aggiungi tag + Invio"
          aria-label="Nuovo tag"
          value={t}
          onChange={(e) => setT(e.target.value)}
        />
      </form>
    </div>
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

/** Titolo modificabile: clic (o matita) per scrivere, Invio o uscire dal campo per salvare, Esc per annullare. */
function TitleEdit({ item, onSave }: { item: WorkItemDetail; onSave: (title: string) => void }) {
  const [edit, setEdit] = useState(false);
  if (edit)
    return (
      <input
        autoFocus
        className="input mt-3 w-full text-headline-lg! font-semibold"
        defaultValue={item.title}
        aria-label="Titolo"
        maxLength={200}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") {
            e.currentTarget.value = item.title;
            e.currentTarget.blur();
          }
        }}
        onBlur={(e) => {
          const v = e.target.value.trim();
          if (v && v !== item.title) onSave(v);
          setEdit(false);
        }}
      />
    );
  return (
    <h1 className="group mt-3 text-headline-lg font-semibold">
      <button type="button" className="cursor-text text-left" onClick={() => setEdit(true)} title="Clic per modificare il titolo">
        {item.title}
      </button>
      <RepeatMark item={item} className="ml-2 align-middle [&_svg]:size-5" />
      <button
        type="button"
        onClick={() => setEdit(true)}
        className="ml-2 inline-flex rounded p-1 align-middle text-muted opacity-0 group-hover:opacity-100 hover:bg-subtle focus:opacity-100 max-sm:opacity-100"
        aria-label="Modifica il titolo"
      >
        <Pencil size={15} />
      </button>
    </h1>
  );
}

/** Categoria come etichetta colorata che si cambia con un clic. */
function CategorySelect({ item, onChange }: { item: WorkItemDetail; onChange: (key: string) => void }) {
  const cats = useCategories();
  const options = cats.all.filter((c) => !c.archived || c.key === item.category);
  return (
    <label className="relative inline-flex cursor-pointer items-center" title="Categoria: clic per cambiare">
      <CategoryBadge c={item.category} />
      <select
        aria-label="Categoria"
        className="absolute inset-0 cursor-pointer opacity-0"
        value={item.category}
        onChange={(e) => onChange(e.target.value)}
      >
        {options.map((c) => (
          <option key={c.key} value={c.key}>
            {c.name}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Ripetizione: si imposta qui, con lo stesso editor del modulo, e si salva con un clic. */
function RecurrenceEdit({ item, onSave }: { item: WorkItemDetail; onSave: (recurrence: object | null, done: () => void) => void }) {
  const [open, setOpen] = useState(false);
  const [rec, setRec] = useState(() => draftFromRecurrence(item.recurrence));
  useEffect(() => setRec(draftFromRecurrence(item.recurrence)), [item.recurrence]);
  const anchor = item.due_date ?? item.start_date ?? null;
  const rule = recurrenceFromDraft(rec, item.recurrence, true);
  if (!open)
    return (
      <button
        type="button"
        className="mt-2 inline-flex items-center gap-1.5 text-body-sm text-primary hover:underline"
        onClick={() => setOpen(true)}
      >
        <Repeat size={13} /> {item.recurrence ? "Cambia la ripetizione" : "Ripeti questo lavoro"}
      </button>
    );
  return (
    <div className="mt-3 rounded-md border border-line p-3">
      <RecurrenceField value={rec} onChange={setRec} anchor={anchor} rule={rule} />
      {!anchor && rec.kind !== "none" && <p className="mt-2 text-body-sm text-muted">Serve una data di inizio o una scadenza.</p>}
      <div className="mt-3 flex justify-end gap-2">
        <Button size="sm" onClick={() => setOpen(false)}>
          Annulla
        </Button>
        <Button size="sm" variant="primary" onClick={() => onSave(rule, () => setOpen(false))}>
          Salva ripetizione
        </Button>
      </div>
    </div>
  );
}

/** Torna alla pagina di prima (tabella con i suoi filtri e la stessa posizione); aperto da un link diretto, ai lavori. */
function BackButton() {
  const navigate = useNavigate();
  const location = useLocation();
  const first = location.key === "default";
  return (
    <button
      type="button"
      className="-mb-3 inline-flex items-center gap-1.5 rounded-md px-1.5 py-1 text-body-sm text-subtle-fg hover:bg-subtle hover:text-fg"
      onClick={() => (first ? navigate("/lavori") : navigate(-1))}
    >
      <ArrowLeft size={16} /> {first ? "Tutti i lavori" : "Indietro"}
    </button>
  );
}
