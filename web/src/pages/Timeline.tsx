import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { RepeatMark } from "../components/WorkRefs";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { GanttGrid, type Row } from "../components/GanttGrid";
import { Avatar, Button, Empty, FilterSelect, Loading, PageHeader, TabLinks, Tabs, cx } from "../components/ui";
import type { Project, Task, WorkItem } from "../lib/api";
import { addDays, fmtDate, fmtHM, fmtShort, fmtShortAt, parseDate, period, todayISO, type Zoom } from "../lib/dates";
import { groupProgress, itemProgress, progressText } from "../lib/progress";
import { useItems, useLookups, useCategories, useTasks } from "../lib/hooks";
import { STATUS_BAR, STATUS_LABEL, involves } from "../lib/labels";
import { isOverdue } from "../lib/workload";

export function TimelineTabs({ active }: { active: "portfolio" | "team" | "gantt" }) {
  return (
    <TabLinks
      options={[
        { to: "/timeline", label: "Portafoglio", active: active === "portfolio" },
        { to: "/timeline?per=persone", label: "Team e persone", active: active === "team" },
        { to: "/gantt", label: "Gantt dettagliato", active: active === "gantt" },
      ]}
    />
  );
}

export function Timeline() {
  const cats = useCategories();
  const L = useLookups();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const byPerson = params.get("per") === "persone";
  const itemsQ = useItems("active");
  const everything = useItems("all").data ?? [];
  const tasksQ = useTasks();
  const [zoom, setZoomState] = useState<Zoom>(() => {
    const z = localStorage.getItem(ZOOM_KEY);
    return ZOOMS.some((o) => o.value === z) ? (z as Zoom) : "month";
  });
  const setZoom = (z: Zoom) => {
    localStorage.setItem(ZOOM_KEY, z);
    setZoomState(z);
  };
  const [offset, setOffset] = useState(0);
  const [owner, setOwner] = useState("all");
  const [cat, setCat] = useState("all");
  const [project, setProject] = useState("all");
  const [onlyProjects, setOnlyProjects] = useState(false);

  const { from, days } = period(zoom, offset, todayISO());
  const to = addDays(from, days - 1);

  const all = itemsQ.data ?? [];
  const unscheduled = all.filter((i) => i.status === "inbox" || (!i.start_date && !i.due_date)).length;
  const items = all
    .filter((i) => i.status !== "inbox" && (i.start_date || i.due_date))
    .filter((i) => owner === "all" || involves(i, Number(owner)))
    .filter((i) => cat === "all" || i.category === cat)
    .filter((i) => project === "all" || (project === "none" ? !i.project_id : i.project_id === Number(project)));

  /** "2 dic 9:00–12:00" nello stesso giorno, altrimenti "2 dic 9:00–5 dic 17:00". */
  const when = (s: string, e: string, st?: string | null, et?: string | null) =>
    s === e ? `${fmtShortAt(s, st)}${et && et !== st ? `–${fmtHM(et)}` : ""}` : `${fmtShortAt(s, st)}–${fmtShortAt(e, et)}`;

  const bar = (i: WorkItem) => {
    const s = i.start_date ?? i.due_date!;
    const e = i.due_date ?? i.start_date!;
    // L'ora vale solo per la data a cui appartiene (un lavoro con sola scadenza ha inizio = scadenza).
    const st = i.start_date ? i.start_time : i.due_time;
    const et = i.due_date ? i.due_time : i.start_time;
    const late = isOverdue(i);
    const pr = itemProgress(i);
    return {
      start: s,
      end: late ? todayISO() : e,
      className: late ? "bg-danger" : STATUS_BAR[i.status],
      progress: pr.pct,
      label: `${i.tasks_total ? `${pr.pct}% · ` : ""}${STATUS_LABEL[i.status]}${late ? " · scaduto" : ""} · ${when(s, e, st, et)}`,
      title: `${i.title}\n${fmtDate(s)}${st ? ` ${fmtHM(st)}` : ""} → ${fmtDate(e)}${et ? ` ${fmtHM(et)}` : ""}\nAvanzamento ${pr.pct}% (${progressText(pr, i)})`,
      onClick: () => navigate(`/lavori/${i.id}`),
    };
  };

  const itemRow = (i: WorkItem, who?: number): Row => ({
    key: who === undefined ? `i${i.id}` : `u${who}-i${i.id}`,
    label: byPerson ? (
      <div className="min-w-0 pl-2">
        <Link to={`/lavori/${i.id}`} className="block truncate text-body-sm font-medium hover:text-primary">
          {i.title}<RepeatMark item={i} />
        </Link>
        <div className="truncate text-label-sm text-muted">
          {L.project(i.project_id)?.name ?? "Lavoro autonomo"}
          {who !== undefined && i.owner_id !== who && ` · collabora (resp. ${L.user(i.owner_id)?.name ?? "nessuno"})`}
        </div>
      </div>
    ) : (
      <div className="flex items-center gap-2">
        <Avatar user={L.user(i.owner_id)} size={22} />
        <Link to={`/lavori/${i.id}`} className="truncate text-body-sm font-medium hover:text-primary">
          {i.title}<RepeatMark item={i} />
        </Link>
      </div>
    ),
    bars: [bar(i)],
    cells: [<DueCell date={i.due_date} late={isOverdue(i)} />, <PctCell pct={itemProgress(i).pct} hint={progressText(itemProgress(i), i)} />],
  });

  const byStart = (a: WorkItem, b: WorkItem) => (a.start_date ?? a.due_date!).localeCompare(b.start_date ?? b.due_date!);
  const taskEnd = (t: Task) => addDays(t.start_date!, Math.max(0, (t.duration_days ?? 1) - 1));

  /** Vista per persona: lavori di cui è responsabile e attività del Gantt assegnate a lei su lavori di altri. */
  const personRows = (): Row[] => {
    const out: Row[] = [];
    const itemById = new Map(all.map((i) => [i.id, i]));
    const outOfFilters = (i: WorkItem) =>
      (cat !== "all" && i.category !== cat) ||
      (project !== "all" && (project === "none" ? !!i.project_id : i.project_id !== Number(project)));
    const people = owner === "all" ? L.activeUsers : L.users.filter((u) => u.id === Number(owner));
    for (const u of people) {
      const mine = items.filter((i) => involves(i, u.id)).sort(byStart);
      const tasks = (tasksQ.data ?? []).filter((t) => {
        const it = itemById.get(t.work_item_id);
        return (
          t.assignee_id === u.id &&
          !t.done &&
          !!t.start_date &&
          !!it &&
          !involves(it, u.id) &&
          !outOfFilters(it) &&
          taskEnd(t) >= from &&
          t.start_date <= to
        );
      });
      out.push({
        key: `u${u.id}`,
        group: true,
        label: (
          <div className="flex items-center gap-2.5">
            <Avatar user={u} size={28} />
            <div className="min-w-0">
              <div className="font-semibold">{u.name}</div>
              <div className="truncate text-label-sm text-muted">
                {[u.title, `${mine.length} lavori`, tasks.length ? `${tasks.length} attività su lavori altrui` : ""]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
            </div>
          </div>
        ),
      });
      mine.forEach((i) => out.push(itemRow(i, u.id)));
      for (const t of tasks) {
        const it = itemById.get(t.work_item_id)!;
        const end = taskEnd(t);
        out.push({
          key: `t${t.id}`,
          cells: [<DueCell date={end} />, <PctCell pct={t.done ? 100 : t.progress} hint="avanzamento dell'attività" />],
          label: (
            <div className="min-w-0 pl-2">
              <Link to={`/lavori/${it.id}`} className="block truncate text-body-sm hover:text-primary">
                ↳ {t.title}
              </Link>
              <div className="truncate text-label-sm text-muted">
                attività di «{it.title}» · resp. {L.user(it.owner_id)?.name ?? "nessuno"}
              </div>
            </div>
          ),
          bars: [
            {
              start: t.start_date!,
              end,
              milestone: t.is_milestone,
              className: "bg-primary/45",
              progress: t.progress,
              label: `${fmtShort(t.start_date!)}–${fmtShort(end)}`,
              title: `${t.title} · ${fmtDate(t.start_date!)} → ${fmtDate(end)} · ${t.progress}%`,
              onClick: () => navigate(`/lavori/${it.id}`),
            },
          ],
        });
      }
      if (!mine.length && !tasks.length) {
        out.push({ key: `u${u.id}-free`, label: <div className="pl-2 text-body-sm text-muted">Nessun lavoro pianificato</div> });
      }
    }
    if (owner === "all") {
      const free = items.filter((i) => !i.owner_id).sort(byStart);
      if (free.length) {
        out.push({
          key: "unassigned",
          group: true,
          label: (
            <div>
              <div className="font-semibold">Non assegnati</div>
              <div className="text-label-sm text-muted">Lavori pianificati senza responsabile</div>
            </div>
          ),
        });
        free.forEach((i) => out.push(itemRow(i)));
      }
    }
    return out;
  };

  /** Barra del progetto: dall'inizio (o dal primo lavoro) alla scadenza (o all'ultimo lavoro), riempita con l'avanzamento. */
  const projectBars = (p: Project) => {
    const mine = everything.filter((i) => i.project_id === p.id && i.status !== "cancelled");
    const starts = mine.map((i) => i.start_date ?? i.due_date).filter((d): d is string => !!d);
    const ends = mine.map((i) => i.due_date ?? i.start_date).filter((d): d is string => !!d);
    const s = p.start_date ?? (starts.length ? starts.reduce((a, b) => (a < b ? a : b)) : p.end_date);
    const e = p.end_date ?? (ends.length ? ends.reduce((a, b) => (a > b ? a : b)) : p.start_date);
    const pr = groupProgress(mine);
    const late = !!p.end_date && p.end_date < todayISO() && p.status !== "done";
    if (!s || !e) return { bars: [], pr, late };
    const bars = [
      {
        start: s < e ? s : e,
        end: late ? todayISO() : e,
        className: late ? "bg-danger/80" : "bg-fg/55",
        progress: pr.pct,
        label: `${pr.pct}%${p.end_date ? ` · scadenza ${fmtShort(p.end_date)}` : ""}${late ? " · scaduto" : ""}`,
        title: `${p.name}\n${fmtDate(s)} → ${p.end_date ? `scadenza ${fmtDate(p.end_date)}` : fmtDate(e)}\nAvanzamento ${pr.pct}% (${pr.done}/${pr.total} attività)`,
        onClick: () => navigate(`/progetti/${p.id}`),
      },
    ];
    return { bars, pr, late };
  };

  const projectRows = (): Row[] => {
    const rows: Row[] = [];
    const groups = onlyProjects
      ? L.projects.filter(
          (p) =>
            (project === "all" || p.id === Number(project)) &&
            (owner === "all" || p.owner_id === Number(owner) || items.some((i) => i.project_id === p.id)) &&
            (p.status !== "done" || (p.end_date ?? "") >= from) &&
            !!(p.start_date || p.end_date || items.some((i) => i.project_id === p.id)),
        )
      : L.projects.filter((p) => items.some((i) => i.project_id === p.id));
    for (const p of groups) {
      const pb = projectBars(p);
      if (onlyProjects && !pb.bars.some((b) => b.end >= from && b.start <= to)) continue;
      rows.push({
        key: `p${p.id}`,
        group: true,
        label: (
          <div>
            <Link to={`/progetti/${p.id}`} className="font-semibold hover:text-primary">
              {p.name}
            </Link>
            <div className="truncate text-label-sm text-muted">
              {[L.customer(p.customer_id)?.name, pb.pr.total && `${pb.pr.done}/${pb.pr.total} attività`, L.user(p.owner_id)?.name]
                .filter(Boolean)
                .join(" · ")}
            </div>
          </div>
        ),
        bars: pb.bars,
        cells: [
          <DueCell date={p.end_date} late={pb.late} strong />,
          <PctCell pct={pb.pr.pct} hint={`${pb.pr.done}/${pb.pr.total} attività`} strong />,
        ],
      });
      if (onlyProjects) continue;
      items
        .filter((i) => i.project_id === p.id)
        .sort((a, b) => (a.start_date ?? a.due_date!).localeCompare(b.start_date ?? b.due_date!))
        .forEach((i) => rows.push(itemRow(i)));
    }
    const standalone = onlyProjects ? [] : items.filter((i) => !i.project_id);
    if (standalone.length) {
      rows.push({
        key: "standalone",
        group: true,
        label: (
          <div>
            <div className="font-semibold">Lavori autonomi</div>
            <div className="text-label-sm text-muted">Richieste e manutenzioni senza progetto</div>
          </div>
        ),
      });
      standalone
        .sort((a, b) => (a.start_date ?? a.due_date!).localeCompare(b.start_date ?? b.due_date!))
        .forEach((i) => rows.push(itemRow(i)));
    }
    return rows;
  };

  const rows = byPerson ? personRows() : projectRows();

  return (
    <>
      <PageHeader
        title={byPerson ? "Timeline del team" : "Timeline di portafoglio"}
        actions={
          <>
            <TimelineTabs active={byPerson ? "team" : "portfolio"} />
            {unscheduled > 0 && (
              <Link to="/backlog" className="rounded-md bg-warning-bg px-2.5 py-1.5 text-body-sm font-medium text-warning-text">
                {unscheduled} non pianificati nel backlog
              </Link>
            )}
          </>
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Tabs
          value={zoom}
          onChange={(z) => {
            setZoom(z);
            setOffset(0);
          }}
          options={ZOOMS}
        />
        {!byPerson && (
          <Tabs
            value={onlyProjects ? "p" : "all"}
            onChange={(v) => setOnlyProjects(v === "p")}
            options={[
              { value: "all", label: "Progetti e lavori" },
              { value: "p", label: "Solo progetti" },
            ]}
          />
        )}
        <FilterSelect
          label="Persona"
          value={owner}
          onChange={setOwner}
          options={[
            { value: "all", label: `Tutti (${L.activeUsers.length})` },
            ...L.activeUsers.map((u) => ({ value: String(u.id), label: u.name })),
          ]}
        />
        <FilterSelect label="Categoria" value={cat} onChange={setCat} options={[{ value: "all", label: "Tutte" }, ...cats.filterOptions]} />
        <FilterSelect
          label="Progetto"
          value={project}
          onChange={setProject}
          options={[
            { value: "all", label: "Tutti" },
            { value: "none", label: "Senza progetto" },
            ...L.projects.map((p) => ({ value: String(p.id), label: p.name })),
          ]}
        />
        <div className="ml-auto flex items-center gap-1">
          <Button size="sm" variant="ghost" onClick={() => setOffset((o) => o - 1)} aria-label="Indietro">
            <ChevronLeft size={16} />
          </Button>
          <Button size="sm" onClick={() => setOffset(0)}>
            Oggi
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setOffset((o) => o + 1)} aria-label="Avanti">
            <ChevronRight size={16} />
          </Button>
          <span className="ml-2 text-body-sm text-muted first-letter:uppercase">{periodLabel(zoom, from, to)}</span>
        </div>
      </div>
      {itemsQ.isLoading ? (
        <Loading />
      ) : rows.length === 0 ? (
        <div className="card">
          <Empty>
            {byPerson
              ? "Nessuna persona attiva."
              : onlyProjects
                ? "Nessun progetto con date in questo periodo."
                : "Nessun lavoro pianificato corrisponde ai filtri."}
          </Empty>
        </div>
      ) : (
        <GanttGrid
          from={from}
          days={days}
          rows={rows}
          labelWidth={300}
          columns={[
            { label: "Scadenza", width: 84 },
            { label: "Avanz.", width: 64 },
          ]}
          dayGrid={zoom === "week" || zoom === "month"}
          dayWidth={zoom === "week" ? 90 : zoom === "month" ? 20 : zoom === "semester" ? 3 : 1.5}
          scale={zoom === "semester" || zoom === "year" ? "month" : "week"}
        />
      )}
      <Legend />
    </>
  );
}

function Legend() {
  return (
    <div className="mt-3 flex flex-wrap gap-4 text-label-sm text-muted">
      {(["planned", "in_progress", "waiting", "blocked"] as const).map((s) => (
        <span key={s} className="flex items-center gap-1.5">
          <span className={`h-2.5 w-4 rounded-sm ${STATUS_BAR[s]}`} /> {STATUS_LABEL[s]}
        </span>
      ))}
      <span className="flex items-center gap-1.5">
        <span className="h-2.5 w-4 rounded-sm bg-danger" /> Scaduto
      </span>
      <span className="flex items-center gap-1.5">
        <span className="h-3 w-0.5 bg-danger/70" /> Oggi
      </span>
      <span className="flex items-center gap-1.5">
        <span className="h-2.5 w-4 rounded-sm bg-fg/55" /> Progetto (fino alla scadenza)
      </span>
      <span>La parte più scura della barra indica le attività completate.</span>
    </div>
  );
}

const ZOOM_KEY = "tf_timeline_zoom";
const ZOOMS: { value: Zoom; label: string }[] = [
  { value: "week", label: "Settimana" },
  { value: "month", label: "Mese" },
  { value: "semester", label: "Semestre" },
  { value: "year", label: "Anno" },
];

function periodLabel(zoom: Zoom, from: string, to: string): string {
  const d = parseDate(from);
  if (zoom === "month") return new Intl.DateTimeFormat("it-IT", { month: "long", year: "numeric" }).format(d);
  if (zoom === "semester") return `${d.getMonth() < 6 ? "1°" : "2°"} semestre ${d.getFullYear()} (${d.getMonth() < 6 ? "gen–giu" : "lug–dic"})`;
  if (zoom === "year") return `Anno ${d.getFullYear()}`;
  return `${fmtShort(from)} – ${fmtDate(to)}`;
}

function DueCell({ date, late, strong }: { date: string | null | undefined; late?: boolean; strong?: boolean }) {
  if (!date) return <span className="text-muted">—</span>;
  return <span className={cx("tabular-nums", late ? "font-medium text-danger" : strong && "font-medium text-fg")}>{fmtShort(date)}</span>;
}

function PctCell({ pct, hint, strong }: { pct: number; hint: string; strong?: boolean }) {
  return (
    <span title={hint} className={cx("tabular-nums", pct === 100 ? "text-success" : strong && "font-medium text-fg")}>
      {pct}%
    </span>
  );
}
