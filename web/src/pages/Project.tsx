import { DueCell, OwnerCell, StatusCell, TitleCell } from "../components/InlineEdit";
import { Fragment, useState } from "react";
import { ask } from "../components/confirm";
import { Link, useNavigate, useParams } from "react-router";
import {
  CalendarClock,
  CalendarRange,
  Diamond,
  FolderKanban,
  History,
  ListChecks,
  Pencil,
  Plus,
  Timer,
  Trash2,
  UserRound,
} from "lucide-react";
import { useDialogs } from "../components/dialogs";
import {
  Avatar,
  Button,
  Card,
  Empty,
  ErrorBox,
  IconTile,
  Loading,
  Person,
  Progress,
  ProjectStatusBadge,
  cx,
  type Tone,
} from "../components/ui";
import type { LucideIcon } from "lucide-react";

/** Etichetta dei riquadri in cima al progetto, con l'icona del gruppo (stessi colori del lavoro). */
function KpiLabel({ icon, tone, children }: { icon: LucideIcon; tone: Tone; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2 text-label-sm font-medium text-muted">
      <IconTile icon={icon} tone={tone} size={22} />
      {children}
    </div>
  );
}
import { ProjectCharts } from "../components/ProjectCharts";
import { ExpandAllButton, ExpandButton, ItemPreview, useExpanded } from "../components/ItemPreview";
import { dueKey } from "../lib/workload";
import { ActivityText } from "./Dashboard";
import { MilestoneModal } from "./Gantt";
import { ProjectDeadline, ProjectForm } from "./Projects";
import { groupProgress, itemProgress, progressText } from "../lib/progress";
import { api } from "../lib/api";
import { fmtAgo, fmtDate, fmtHours, todayISO } from "../lib/dates";
import { useAction, useActivity, useItems, useLookups, useMe, useProject, useResolvedId } from "../lib/hooks";
import { itemCode } from "../lib/labels";

export function ProjectPage() {
  const id = Number(useParams().id);
  useResolvedId(id, "/progetti");
  const L = useLookups();
  const me = useMe().data!;
  const navigate = useNavigate();
  const q = useProject(id);
  const items = useItems("all", id);
  const unlinked = (useItems("active").data ?? []).filter((i) => !i.project_id);
  const activity = useActivity({ project_id: id, limit: 15 });
  const { openWorkItem } = useDialogs();
  const [edit, setEdit] = useState(false);
  const [ms, setMs] = useState(false);
  const exp = useExpanded(`progetto-${id}`);
  const link = useAction((itemId: number) => api.patch(`/work-items/${itemId}`, { project_id: id }));
  const toggleMs = useAction(({ mid, done }: { mid: number; done: boolean }) => api.patch(`/milestones/${mid}`, { done }));
  const delMs = useAction((mid: number) => api.del(`/milestones/${mid}`));
  const del = useAction(() => api.del(`/projects/${id}`));

  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} />;
  const p = q.data!;
  const prog = groupProgress(items.data ?? []);
  const pct = prog.pct;
  const list = [...(items.data ?? [])].sort(
    (a, b) =>
      Number(a.status === "done" || a.status === "cancelled") - Number(b.status === "done" || b.status === "cancelled") ||
      dueKey(a).localeCompare(dueKey(b)),
  );

  return (
    <>
      <div className="mb-6">
        <div className="mb-2 flex items-center gap-2">
          <ProjectStatusBadge s={p.status} />
          <span className="text-body-sm text-muted">Cliente: {L.customer(p.customer_id)?.name ?? "Interno"}</span>
        </div>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-3xl">
            <h1 className="text-headline-lg font-semibold">{p.name}</h1>
            {p.description && <p className="mt-1 text-body-md text-muted">{p.description}</p>}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="ghost" onClick={() => setEdit(true)}>
              <Pencil size={15} /> Modifica
            </Button>
            <Link to={`/gantt?progetto=${p.id}`}>
              <Button>
                <CalendarRange size={16} /> Apri Gantt
              </Button>
            </Link>
            <Button variant="primary" onClick={() => openWorkItem({ project_id: p.id, customer_id: p.customer_id, status: "planned" })}>
              <Plus size={16} /> Nuovo lavoro nel progetto
            </Button>
          </div>
        </div>
      </div>

      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="card px-4 py-3">
          <KpiLabel icon={UserRound} tone="violet">
            Responsabile
          </KpiLabel>
          <div className="mt-1.5">
            <Person user={L.user(p.owner_id)} empty="—" />
          </div>
        </div>
        <div className="card px-4 py-3">
          <KpiLabel icon={CalendarClock} tone="green">
            Scadenza
          </KpiLabel>
          <ProjectDeadline p={p} className="mt-1.5 block font-medium" />
          {p.start_date && <div className="text-label-sm text-muted">iniziato il {fmtDate(p.start_date)}</div>}
        </div>
        <div className="card px-4 py-3">
          <KpiLabel icon={Timer} tone="amber">
            Ore (effettive / stimate)
          </KpiLabel>
          <div
            className={cx("mt-1.5 font-medium tabular-nums", p.actual_hours > p.estimate_hours && p.estimate_hours > 0 && "text-danger")}
          >
            {fmtHours(p.actual_hours)} / {fmtHours(p.estimate_hours)}
          </div>
        </div>
        <div className="card px-4 py-3">
          <KpiLabel icon={ListChecks} tone="blue">
            Avanzamento (attività)
          </KpiLabel>
          <div className="mt-1.5 font-medium">
            {pct}%{" "}
            <span className="text-body-sm font-normal text-muted">
              {prog.done}/{prog.total} attività · {p.open_items} lavori aperti, {p.done_items} completati
            </span>
          </div>
          <Progress value={pct} tone={pct === 100 ? "bg-success" : "bg-primary"} className="mt-2" />
        </div>
      </div>

      <ProjectCharts items={items.data ?? []} projectId={p.id} />

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[1fr_340px]">
        <Card
          icon={FolderKanban}
          tone="blue"
          title={`Lavori collegati (${list.length})`}
          actions={
            unlinked.length > 0 && (
              <select className="input-sm max-w-64" value="" onChange={(e) => e.target.value && link.mutate(Number(e.target.value))}>
                <option value="">+ Collega un lavoro esistente</option>
                {unlinked.map((i) => (
                  <option key={i.id} value={i.id}>
                    {itemCode(i.id)} · {i.title}
                  </option>
                ))}
              </select>
            )
          }
        >
          {list.length === 0 ? (
            <Empty
              title="Nessun lavoro in questo progetto"
              action={
                <Button size="sm" onClick={() => openWorkItem({ project_id: p.id, customer_id: p.customer_id, status: "planned" })}>
                  Aggiungi il primo lavoro
                </Button>
              }
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-body-md">
                <thead className="border-b border-line bg-bg">
                  <tr>
                    <th className="th w-0 pr-0">
                      <ExpandAllButton ids={list.map((i) => i.id)} exp={exp} />
                    </th>
                    <th className="th">Titolo</th>
                    <th className="th">Responsabile</th>
                    <th className="th">Stato</th>
                    <th className="th w-40">Avanzamento</th>
                    <th className="th text-right">Scadenza</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {list.map((i) => (
                    <Fragment key={i.id}>
                      <tr className={cx("hover:bg-bg", (i.status === "done" || i.status === "cancelled") && "opacity-60")}>
                        <td className="td w-0 pr-0">
                          <ExpandButton item={i} exp={exp} />
                        </td>
                        <td className="td min-w-[220px]">
                          <div className="flex items-baseline gap-2">
                            <span className="mono shrink-0 whitespace-nowrap">{itemCode(i.id)}</span>
                            <span className="line-clamp-2">
                              <TitleCell item={i} />
                            </span>
                          </div>
                        </td>
                        <td className="td">
                          <OwnerCell item={i} />
                        </td>
                        <td className="td">
                          <StatusCell item={i} />
                        </td>
                        <td className="td">
                          <ItemProgressCell item={i} />
                        </td>
                        <td className="td text-right text-body-sm">
                          <DueCell item={i} />
                        </td>
                      </tr>
                      {exp.has(i.id) && (
                        <tr>
                          <td colSpan={6} className="p-0">
                            <ItemPreview id={i.id} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <div className="space-y-6">
          <Card
            icon={Diamond}
            tone="amber"
            title="Milestone"
            actions={
              <Button size="sm" variant="ghost" onClick={() => setMs(true)}>
                <Plus size={14} /> Aggiungi
              </Button>
            }
          >
            {p.milestones.length === 0 ? (
              <Empty>Nessuna milestone.</Empty>
            ) : (
              <ul className="divide-y divide-line">
                {p.milestones.map((m) => (
                  <li key={m.id} className="group flex items-center gap-3 px-4 py-2.5">
                    <input
                      type="checkbox"
                      checked={m.done}
                      onChange={(e) => toggleMs.mutate({ mid: m.id, done: e.target.checked })}
                      className="accent-success"
                    />
                    <Diamond size={13} className={m.done ? "text-success" : m.date < todayISO() ? "text-danger" : "text-warning"} />
                    <span className={cx("flex-1 text-body-md", m.done && "text-muted line-through")}>{m.title}</span>
                    <span className="text-body-sm text-muted">{fmtDate(m.date)}</span>
                    <button
                      onClick={async () =>
                        (await ask({ title: `Eliminare la milestone «${m.title}»?`, confirmLabel: "Elimina", danger: true })) &&
                        delMs.mutate(m.id)
                      }
                      className="text-muted opacity-0 group-hover:opacity-100 hover:text-danger"
                      aria-label="Elimina"
                    >
                      <Trash2 size={14} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card icon={History} tone="slate" title="Cronologia">
            {(activity.data ?? []).length === 0 ? (
              <Empty>Nessuna attività.</Empty>
            ) : (
              <ul className="divide-y divide-line">
                {activity.data!.map((a) => (
                  <li key={a.id} className="flex gap-3 px-4 py-2.5 text-body-sm">
                    <Avatar user={L.user(a.actor_id)} name={a.actor_name} size={24} />
                    <div className="min-w-0">
                      <ActivityText a={a} />
                      <div className="text-label-sm text-muted">{fmtAgo(a.created_at)}</div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {me.role !== "member" && (
            <div className="flex justify-end">
              <Button
                variant="danger"
                size="sm"
                onClick={async () =>
                  (await ask({
                    title: `Eliminare il progetto «${p.name}»?`,
                    message: "I lavori resteranno, senza progetto. Le milestone del progetto verranno cancellate.",
                    confirmLabel: "Elimina progetto",
                    danger: true,
                  })) && del.mutate(undefined, { onSuccess: () => navigate("/progetti") })
                }
              >
                <Trash2 size={14} /> Elimina progetto
              </Button>
            </div>
          )}
        </div>
      </div>
      {edit && <ProjectForm project={p} onClose={() => setEdit(false)} />}
      {ms && <MilestoneModal projectId={p.id} onClose={() => setMs(false)} />}
    </>
  );
}

/** Barra di avanzamento di un lavoro con «3/5 attività». */
export function ItemProgressCell({ item }: { item: Parameters<typeof itemProgress>[0] }) {
  const pr = itemProgress(item);
  return (
    <div title={progressText(pr, item)}>
      <div className="flex items-center gap-2">
        <Progress value={pr.pct} tone={pr.pct === 100 ? "bg-success" : "bg-primary"} />
        <span className="w-9 text-right text-body-sm tabular-nums">{pr.pct}%</span>
      </div>
      <div className="text-label-sm whitespace-nowrap text-muted">{progressText(pr, item)}</div>
    </div>
  );
}
