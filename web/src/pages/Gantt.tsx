import { useState, type ReactNode } from "react";
import { ask } from "../components/confirm";
import { Link, useNavigate, useSearchParams } from "react-router";
import { Diamond, Plus } from "lucide-react";
import { GanttGrid, type Link as DepLink, type Row } from "../components/GanttGrid";
import { Button, Empty, ErrorBox, Field, FilterSelect, Loading, Modal, PageHeader } from "../components/ui";
import { TimelineTabs } from "./Timeline";
import { api, type Milestone, type Task, type WorkItem } from "../lib/api";
import { addDays, diffDays, fmtShort, startOfWeek, todayISO } from "../lib/dates";
import { useAction, useItems, useLookups, useProject, useTasks } from "../lib/hooks";
import { STATUS_BAR, shortName, involves, itemCode } from "../lib/labels";
import { taskEnd as endOf } from "../lib/local/replica";

type TaskDraft = Partial<Task> & { work_item_id?: number };

const taskEnd = (t: Task) => endOf(t.start_date!, t.duration_days);

export function Gantt() {
  const L = useLookups();
  const [sp, setSp] = useSearchParams();
  const active = useItems("active").data ?? [];
  // Un lavoro autonomo (senza progetto) può avere le sue attività e il suo Gantt.
  const standalone = active.filter((i) => !i.project_id && i.status !== "inbox");
  const candidates = L.projects.filter((p) => p.status !== "done");
  const itemId = Number(sp.get("lavoro")) || 0;
  const projectId = itemId ? 0 : Number(sp.get("progetto")) || candidates[0]?.id || 0;
  const person = Number(sp.get("persona")) || 0;
  const setParam = (k: string, v: string) => {
    const next = new URLSearchParams(sp);
    if (v && v !== "0") next.set(k, v);
    else next.delete(k);
    setSp(next, { replace: true });
  };
  const choosePlan = (v: string) => {
    const next = new URLSearchParams(sp);
    next.delete("progetto");
    next.delete("lavoro");
    const [kind, id] = v.split(":");
    next.set(kind === "l" ? "lavoro" : "progetto", id);
    setSp(next, { replace: true });
  };
  const planValue = itemId ? `l:${itemId}` : `p:${projectId}`;
  const linkedItem = itemId && !standalone.some((i) => i.id === itemId) ? active.find((i) => i.id === itemId) : undefined;

  return (
    <>
      <PageHeader
        title="Gantt dettagliato"
        actions={
          <>
            <TimelineTabs active="gantt" />
          </>
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <FilterSelect
          label="Piano"
          value={planValue}
          onChange={choosePlan}
          options={[
            ...L.projects.map((p) => ({
              value: `p:${p.id}`,
              label: `Progetto · ${p.name}${L.customer(p.customer_id) ? ` (${L.customer(p.customer_id)!.name})` : ""}`,
            })),
            ...[...standalone, ...(linkedItem ? [linkedItem] : [])].map((i) => ({
              value: `l:${i.id}`,
              label: `Lavoro · ${itemCode(i.id)} ${i.title}`,
            })),
          ]}
        />
        <FilterSelect
          label="Persona"
          value={String(person)}
          onChange={(v) => setParam("persona", v)}
          options={[{ value: "0", label: "Tutto il team" }, ...L.activeUsers.map((u) => ({ value: String(u.id), label: u.name }))]}
        />
        {person > 0 && (
          <span className="text-body-sm text-muted">Lavori di cui è responsabile e attività assegnate a {L.user(person)?.name}</span>
        )}
      </div>
      {itemId ? (
        <ItemGantt key={`l${itemId}`} itemId={itemId} person={person} />
      ) : projectId ? (
        <ProjectGantt key={`p${projectId}`} projectId={projectId} person={person} />
      ) : (
        <div className="card">
          <Empty>Crea un progetto, oppure aggiungi attività a un lavoro, per usare il Gantt dettagliato.</Empty>
        </div>
      )}
    </>
  );
}

function ProjectGantt({ projectId, person }: { projectId: number; person: number }) {
  const L = useLookups();
  const project = useProject(projectId);
  const itemsQ = useItems("all", projectId);
  const tasksQ = useTasks(projectId);
  if (project.isLoading || itemsQ.isLoading || tasksQ.isLoading) return <Loading />;
  const p = project.data;
  if (!p)
    return (
      <div className="card">
        <Empty>Progetto non trovato.</Empty>
      </div>
    );
  const items = (itemsQ.data ?? []).filter((i) => i.status !== "cancelled");
  return (
    <PlanView
      items={items}
      tasks={tasksQ.data ?? []}
      person={person}
      milestones={p.milestones}
      projectId={p.id}
      header={{
        label: (
          <div>
            <Link to={`/progetti/${p.id}`} className="font-semibold hover:text-primary">
              {p.name}
            </Link>
            <div className="text-label-sm text-muted">
              {Math.round(p.total_items ? (p.done_items / p.total_items) * 100 : 0)}% completato
            </div>
          </div>
        ),
        owner: L.user(p.owner_id)?.name,
        start: p.start_date,
        end: p.end_date,
      }}
    />
  );
}

/** Gantt di un singolo lavoro (anche senza progetto): le sue attività con dipendenze e avanzamento. */
export function ItemGantt({ itemId, person = 0 }: { itemId: number; person?: number }) {
  const L = useLookups();
  const itemsQ = useItems("all");
  const tasksQ = useTasks();
  if (itemsQ.isLoading || tasksQ.isLoading) return <Loading />;
  const it = (itemsQ.data ?? []).find((i) => i.id === itemId);
  if (!it)
    return (
      <div className="card">
        <Empty>Lavoro non trovato.</Empty>
      </div>
    );
  return (
    <PlanView
      single
      items={[it]}
      tasks={(tasksQ.data ?? []).filter((t) => t.work_item_id === it.id)}
      person={person}
      header={{
        label: (
          <div>
            <Link to={`/lavori/${it.id}`} className="font-semibold hover:text-primary">
              {itemCode(it.id)} · {it.title}
            </Link>
            <div className="text-label-sm text-muted">{L.project(it.project_id)?.name ?? "Lavoro autonomo"}</div>
          </div>
        ),
        owner: L.user(it.owner_id)?.name,
        start: it.start_date ?? it.due_date,
        end: it.due_date ?? it.start_date,
        barClass: STATUS_BAR[it.status],
      }}
    />
  );
}

interface PlanHeader {
  label: ReactNode;
  owner?: string;
  start: string | null;
  end: string | null;
  barClass?: string;
}

/**
 * Gantt riutilizzabile: un progetto (lavori numerati e le loro attività) oppure un singolo lavoro (`single`:
 * solo le attività). Disegna le dipendenze fine → inizio e permette di aggiungere e modificare le attività.
 */
function PlanView({
  header,
  items: allItems,
  tasks: allTasks,
  person,
  milestones = [],
  projectId,
  single = false,
}: {
  header: PlanHeader;
  items: WorkItem[];
  tasks: Task[];
  person: number;
  milestones?: Milestone[];
  projectId?: number;
  single?: boolean;
}) {
  const L = useLookups();
  const navigate = useNavigate();
  const [taskDraft, setTaskDraft] = useState<TaskDraft | null>(null);
  const [msOpen, setMsOpen] = useState(false);
  const items = [...allItems].sort(
    (a, b) => (a.start_date ?? a.due_date ?? "9").localeCompare(b.start_date ?? b.due_date ?? "9") || a.id - b.id,
  );
  // Filtro persona: lavori in cui è responsabile o collaboratore (con tutte le attività) e attività assegnate a lei.
  const tasks = person
    ? allTasks.filter((t) => t.assignee_id === person || items.some((i) => i.id === t.work_item_id && involves(i, person)))
    : allTasks;
  if (person) {
    const keep = new Set(tasks.map((t) => t.work_item_id));
    items.splice(0, items.length, ...items.filter((i) => involves(i, person) || keep.has(i.id)));
  }

  // Intervallo: dall'inizio più vicino alla fine più lontana, con margine.
  const dates = [
    header.start,
    header.end,
    todayISO(),
    ...items.flatMap((i) => [i.start_date, i.due_date]),
    ...tasks.filter((t) => t.start_date).flatMap((t) => [t.start_date, taskEnd(t)]),
    ...milestones.map((m) => m.date),
  ].filter(Boolean) as string[];
  const min = dates.reduce((a, b) => (a < b ? a : b));
  const max = dates.reduce((a, b) => (a > b ? a : b));
  const from = startOfWeek(addDays(min, -2));
  const days = Math.max(28, Math.ceil((diffDays(max, from) + 5) / 7) * 7);

  const wbs = new Map<number, string>();
  const rows: Row[] = [
    {
      key: "plan",
      group: true,
      label: header.label,
      cells: [
        shortName(header.owner),
        fmtShort(header.start),
        header.start && header.end ? `${diffDays(header.end, header.start) + 1} g` : "—",
        "",
      ],
      bars: [
        ...(header.start && header.end ? [{ start: header.start, end: header.end, className: header.barClass ?? "bg-fg/70 !h-2.5" }] : []),
        ...milestones.map((m) => ({
          start: m.date,
          end: m.date,
          milestone: true,
          className: m.done ? "bg-success" : "bg-warning",
          label: m.title,
          title: `${m.title} · ${fmtShort(m.date)}`,
        })),
      ],
    },
  ];

  items.forEach((it, idx) => {
    const n = `${idx + 1}`;
    const its = tasks.filter((t) => t.work_item_id === it.id);
    if (single) {
      // Lavoro singolo: il lavoro è già l'intestazione, si elencano solo le attività (1, 2, 3…).
      its.forEach((t, j) => rows.push(taskRow(t, `${j + 1}`, "pl-0")));
      return;
    }
    const progress = its.length ? Math.round(its.reduce((s, t) => s + t.progress, 0) / its.length) : it.status === "done" ? 100 : 0;
    const s = it.start_date ?? it.due_date;
    const e = it.due_date ?? it.start_date;
    rows.push({
      key: `i${it.id}`,
      label: (
        <div className="flex items-baseline gap-2">
          <span className="mono shrink-0">{n}.</span>
          <Link to={`/lavori/${it.id}`} className="truncate text-body-sm font-semibold hover:text-primary">
            {it.title}
          </Link>
        </div>
      ),
      cells: [shortName(L.user(it.owner_id)?.name), fmtShort(s), s && e ? `${diffDays(e, s) + 1} g` : "—", `${progress}%`],
      bars:
        s && e
          ? [
              {
                start: s,
                end: e,
                className: STATUS_BAR[it.status],
                progress,
                label: `${progress}%`,
                onClick: () => navigate(`/lavori/${it.id}`),
              },
            ]
          : [],
    });
    its.forEach((t, j) => rows.push(taskRow(t, `${n}.${j + 1}`, "pl-5")));
  });

  function taskRow(t: Task, code: string, indent: string): Row {
    wbs.set(t.id, code);
    return {
      key: `t${t.id}`,
      onClick: () => setTaskDraft(t),
      label: (
        <div className={`flex items-baseline gap-2 ${indent}`}>
          <span className="mono shrink-0">{code}</span>
          <span className="truncate text-body-sm">
            {t.is_milestone && <Diamond size={11} className="mr-1 inline text-warning" />}
            {t.title}
          </span>
        </div>
      ),
      cells: [
        shortName(L.user(t.assignee_id)?.name),
        fmtShort(t.start_date),
        t.is_milestone ? "M" : t.duration_days ? `${t.duration_days} g` : "—",
        `${t.progress}%${t.predecessor_id ? ` · ${"PRED"}${t.predecessor_id}` : ""}`,
      ],
      bars: t.start_date
        ? [
            t.is_milestone
              ? {
                  id: `t${t.id}`,
                  start: t.start_date,
                  end: t.start_date,
                  milestone: true,
                  className: t.done ? "bg-success" : "bg-fg",
                  label: fmtShort(t.start_date),
                  onClick: () => setTaskDraft(t),
                }
              : {
                  id: `t${t.id}`,
                  start: t.start_date,
                  end: taskEnd(t),
                  className: t.done ? "bg-success" : "bg-[#60a5fa]",
                  progress: t.progress,
                  label: `${t.progress}%`,
                  onClick: () => setTaskDraft(t),
                },
          ]
        : [],
    };
  }

  // Frecce fine → inizio tra le attività visibili; rosse se il successivo parte prima della fine del predecessore.
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const links: DepLink[] = tasks
    .filter((t) => t.predecessor_id && t.start_date && byId.get(t.predecessor_id)?.start_date)
    .map((t) => {
      const pred = byId.get(t.predecessor_id!)!;
      return { from: `t${pred.id}`, to: `t${t.id}`, late: t.start_date! <= taskEnd(pred) };
    });
  // Sostituisce il riferimento al predecessore con il suo codice WBS (es. "1.2 FS").
  for (const r of rows) {
    const c = r.cells?.[3];
    if (typeof c === "string" && c.includes("PRED")) {
      r.cells![3] = c.replace(/PRED(\d+)/, (_, id) => `${wbs.get(Number(id)) ?? "?"} FS`);
    }
  }

  return (
    <>
      <div className="mb-3 flex flex-wrap gap-2">
        <Button variant="primary" size="sm" onClick={() => setTaskDraft({ work_item_id: items[0]?.id })} disabled={!items.length}>
          <Plus size={14} /> Aggiungi attività
        </Button>
        {projectId !== undefined && (
          <Button size="sm" onClick={() => setMsOpen(true)}>
            <Diamond size={14} /> Aggiungi milestone
          </Button>
        )}
        <span className="self-center text-body-sm text-muted">
          Clicca un'attività per modificarla. FS = inizia al termine della precedente: spostando un'attività si spostano anche le
          successive.
        </span>
      </div>
      {items.length === 0 ? (
        <div className="card">
          <Empty>
            {person
              ? `${L.user(person)?.name ?? "Questa persona"} non ha lavori né attività in questo piano.`
              : "Questo progetto non ha ancora lavori."}
          </Empty>
        </div>
      ) : (
        <GanttGrid
          from={from}
          days={days}
          rows={rows}
          links={links}
          dayGrid={days <= 63}
          labelWidth={300}
          columns={[
            { label: "Resp.", width: 90 },
            { label: "Inizio", width: 64 },
            { label: "Durata", width: 60 },
            { label: "Avanz. / Prec.", width: 104 },
          ]}
        />
      )}
      {taskDraft && (
        <TaskModal
          draft={taskDraft}
          items={items.map((i) => ({ id: i.id, title: i.title }))}
          tasks={tasks}
          wbs={wbs}
          onClose={() => setTaskDraft(null)}
        />
      )}
      {msOpen && projectId !== undefined && <MilestoneModal projectId={projectId} onClose={() => setMsOpen(false)} />}
    </>
  );
}

function TaskModal({
  draft,
  items,
  tasks,
  wbs,
  onClose,
}: {
  draft: TaskDraft;
  items: { id: number; title: string }[];
  tasks: Task[];
  wbs: Map<number, string>;
  onClose: () => void;
}) {
  const L = useLookups();
  const editing = !!draft.id;
  const [f, setF] = useState({
    work_item_id: draft.work_item_id ?? items[0]?.id,
    title: draft.title ?? "",
    assignee_id: draft.assignee_id ?? null,
    start_date: draft.start_date ?? todayISO(),
    duration_days: draft.duration_days ?? 1,
    progress: draft.progress ?? 0,
    predecessor_id: draft.predecessor_id ?? null,
    is_milestone: draft.is_milestone ?? false,
  });
  const save = useAction(() => (editing ? api.patch(`/tasks/${draft.id}`, f) : api.post(`/work-items/${f.work_item_id}/tasks`, f)));
  const del = useAction(() => api.del(`/tasks/${draft.id}`));
  const set = (k: keyof typeof f, v: unknown) => setF((s) => ({ ...s, [k]: v }));
  const pred = tasks.find((t) => t.id === f.predecessor_id);

  return (
    <Modal
      title={editing ? "Modifica attività" : "Nuova attività"}
      onClose={onClose}
      footer={
        <>
          {editing && (
            <Button
              variant="danger"
              className="mr-auto"
              onClick={async () =>
                (await ask({ title: "Eliminare l'attività?", message: "Le attività che la seguono resteranno, senza predecessore.", confirmLabel: "Elimina", danger: true })) &&
                del.mutate(undefined, { onSuccess: onClose })
              }
            >
              Elimina
            </Button>
          )}
          <Button onClick={onClose}>Annulla</Button>
          <Button
            variant="primary"
            disabled={!f.title.trim() || save.isPending}
            onClick={() => save.mutate(undefined, { onSuccess: onClose })}
          >
            Salva
          </Button>
        </>
      }
    >
      <div className="form-grid">
        <Field label="Lavoro" className="col-span-2">
          <select className="input" disabled={editing} value={f.work_item_id} onChange={(e) => set("work_item_id", Number(e.target.value))}>
            {items.map((i) => (
              <option key={i.id} value={i.id}>
                {i.title}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Titolo" className="col-span-2">
          <input autoFocus className="input" value={f.title} onChange={(e) => set("title", e.target.value)} />
        </Field>
        <Field label="Assegnatario">
          <select
            className="input"
            value={f.assignee_id ?? ""}
            onChange={(e) => set("assignee_id", e.target.value ? Number(e.target.value) : null)}
          >
            <option value="">—</option>
            {L.activeUsers.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Precede (fine → inizio)">
          <select
            className="input"
            value={f.predecessor_id ?? ""}
            onChange={(e) => {
              const id = e.target.value ? Number(e.target.value) : null;
              const p = tasks.find((t) => t.id === id);
              setF((s) => ({ ...s, predecessor_id: id, start_date: p?.start_date ? addDays(taskEnd(p), 1) : s.start_date }));
            }}
          >
            <option value="">Nessun predecessore</option>
            {tasks
              .filter((t) => t.id !== draft.id)
              .map((t) => (
                <option key={t.id} value={t.id}>
                  {wbs.get(t.id) ?? ""} {t.title}
                </option>
              ))}
          </select>
        </Field>
        <Field label="Inizio">
          <input type="date" className="input" value={f.start_date} onChange={(e) => set("start_date", e.target.value)} />
        </Field>
        <Field label="Durata (giorni)">
          <input
            type="number"
            min={0}
            className="input"
            disabled={f.is_milestone}
            value={f.is_milestone ? 0 : f.duration_days}
            onChange={(e) => set("duration_days", Number(e.target.value))}
          />
        </Field>
        <Field label={`Avanzamento: ${f.progress}%`} className="col-span-2">
          <input
            type="range"
            min={0}
            max={100}
            step={5}
            className="w-full accent-primary"
            value={f.progress}
            onChange={(e) => set("progress", Number(e.target.value))}
          />
        </Field>
        <label className="col-span-2 flex items-center gap-2 text-body-md">
          <input type="checkbox" checked={f.is_milestone} onChange={(e) => set("is_milestone", e.target.checked)} /> È una milestone (durata
          zero)
        </label>
        {pred?.start_date && f.start_date <= taskEnd(pred) && (
          <p className="col-span-2 rounded-md bg-warning-bg px-3 py-2 text-body-sm text-warning-text">
            L'attività inizia prima che finisca il predecessore ({fmtShort(taskEnd(pred))}).
          </p>
        )}
        <div className="col-span-2">
          <ErrorBox error={save.error ?? del.error} />
        </div>
      </div>
    </Modal>
  );
}

export function MilestoneModal({ projectId, onClose }: { projectId: number; onClose: () => void }) {
  const [title, setTitle] = useState("");
  const [date, setDate] = useState(todayISO());
  const save = useAction(() => api.post(`/projects/${projectId}/milestones`, { title, date }));
  return (
    <Modal
      title="Nuova milestone"
      onClose={onClose}
      width="max-w-md"
      footer={
        <>
          <Button onClick={onClose}>Annulla</Button>
          <Button
            variant="primary"
            disabled={!title.trim() || save.isPending}
            onClick={() => save.mutate(undefined, { onSuccess: onClose })}
          >
            Aggiungi
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Titolo">
          <input autoFocus className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <Field label="Data">
          <input type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <ErrorBox error={save.error} />
      </div>
    </Modal>
  );
}
