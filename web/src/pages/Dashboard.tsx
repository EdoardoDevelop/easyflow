import { DueCell, OwnerCell, StatusCell, TitleCell } from "../components/InlineEdit";
import { useMemo } from "react";
import { Link } from "react-router";
import { AlertTriangle, Ban, CalendarClock, CheckCircle2, CircleDot, History, Inbox, Shapes, Users } from "lucide-react";
import { Avatar, Card, Empty, Kpi, Loading, Progress } from "../components/ui";
import { ContextLine } from "../components/WorkRefs";
import type { Activity, CategoryDef } from "../lib/api";
import { addDays, fmtAgo, fmtHours, startOfWeek, todayISO } from "../lib/dates";
import { useActivity, useItems, useLookups, useCategories } from "../lib/hooks";
import { STATUS_LABEL, categoryColor, involves } from "../lib/labels";
import { computeWorkload, dueKey, isOverdue, loadOf, loadTone } from "../lib/workload";

/**
 * Panoramica del team, in fondo alla pagina «Oggi» (pages/MyDay.tsx): numeri, scadenze, carico, categorie e
 * aggiornamenti recenti. Il proprio lavoro sta nella giornata, sopra.
 */
export function TeamOverview() {
  const cats = useCategories();
  const L = useLookups();
  const active = useItems("active");
  const archive = useItems("archive");
  const activity = useActivity({ limit: 8 });
  const today = todayISO();
  const week = startOfWeek(today);

  const items = active.data ?? [];
  const working = items.filter((i) => i.status !== "inbox");
  const backlog = items.filter((i) => i.status === "inbox" && !i.project_id);
  const overdue = working.filter((i) => isOverdue(i, today));
  const blocked = working.filter((i) => i.status === "blocked");
  const monthStart = today.slice(0, 8) + "01";
  const doneMonth = (archive.data ?? []).filter((i) => i.status === "done" && (i.completed_at ?? "") >= monthStart);
  const owners = new Set(working.map((i) => i.owner_id).filter(Boolean));
  const upcoming = working
    .filter((i) => i.due_date && i.due_date <= addDays(today, 14))
    .sort((a, b) => dueKey(a).localeCompare(dueKey(b)))
    .slice(0, 8);
  const load = useMemo(() => computeWorkload(items, [week]), [items, week]);
  const byCat = cats.all
    .map((c) => [c, working.filter((i) => i.category === c.key).length] as [CategoryDef, number])
    .filter(([c, n]) => !c.archived || n > 0);
  const maxCat = Math.max(1, ...byCat.map(([, n]) => n));

  if (active.isLoading) return <Loading />;

  return (
    <div>
      <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <Kpi
          label="Lavori attivi"
          icon={CircleDot}
          iconTone="blue"
          value={working.length}
          hint={`tra ${owners.size} responsabili`}
          to="/lavori"
        />
        <Kpi
          label="Da fare"
          icon={Inbox}
          iconTone="slate"
          value={backlog.length}
          hint={`${backlog.filter((i) => !i.owner_id).length} senza responsabile`}
          to="/da-fare"
        />
        <Kpi
          label="Scaduti"
          icon={AlertTriangle}
          iconTone={overdue.length ? "red" : "slate"}
          value={overdue.length}
          hint="Da gestire"
          tone={overdue.length ? "text-danger" : undefined}
          to="/lavori?scaduti=1"
        />
        <Kpi
          label="Bloccati"
          icon={Ban}
          iconTone={blocked.length ? "amber" : "slate"}
          value={blocked.length}
          hint="In attesa di sblocco"
          tone={blocked.length ? "text-warning" : undefined}
          to="/lavori?stato=blocked"
        />
        <Kpi
          label="Completati nel mese"
          icon={CheckCircle2}
          iconTone="green"
          value={doneMonth.length}
          hint="dal 1° del mese"
          tone="text-success"
          to="/archivio"
        />
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0 space-y-6">
          <Card
            icon={CalendarClock}
            tone="amber"
            title="Scadenze (prossimi 14 giorni)"
            actions={
              <Link to="/timeline" className="text-body-sm font-medium text-primary">
                Apri timeline
              </Link>
            }
          >
            {upcoming.length === 0 ? (
              <Empty>Nessuna scadenza nelle prossime due settimane.</Empty>
            ) : (
              <table className="w-full text-body-md">
                <thead className="border-b border-line bg-bg">
                  <tr>
                    <th className="th">Lavoro</th>
                    <th className="th hidden sm:table-cell">Responsabile</th>
                    <th className="th hidden sm:table-cell">Stato</th>
                    <th className="th text-right">Scadenza</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {upcoming.map((i) => (
                    <tr key={i.id} className="hover:bg-bg">
                      <td className="td max-w-0 w-full">
                        <span className="line-clamp-2 break-words">
                          <TitleCell item={i} />
                        </span>
                        <ContextLine item={i} className="block truncate" />
                      </td>
                      <td className="td hidden sm:table-cell">
                        <OwnerCell item={i} />
                      </td>
                      <td className="td hidden sm:table-cell">
                        <StatusCell item={i} />
                      </td>
                      <td className="td text-right">
                        <DueCell item={i} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
        </div>

        <div className="space-y-6">
          <Card
            icon={Users}
            tone="teal"
            title="Carico della settimana"
            actions={
              <Link to="/team/carico" className="text-body-sm font-medium text-primary">
                Vista team
              </Link>
            }
            bodyClass="space-y-4 p-4"
          >
            {L.activeUsers.map((u) => {
              const w = loadOf(load, u.id, week);
              const tone = loadTone(w.hours, u);
              const n = working.filter((i) => involves(i, u.id)).length;
              return (
                <div key={u.id}>
                  <div className="mb-1.5 flex items-center justify-between gap-2 text-body-sm">
                    <span className="flex items-center gap-2 font-medium">
                      <Avatar user={u} size={22} /> {u.name}
                    </span>
                    <span className={tone.pct > 1 ? "font-medium text-danger" : "text-muted"}>
                      {Math.round(w.hours)}h / {u.capacity_hours}h{w.unestimated ? ` + ${w.unestimated} senza stima` : ""} · {n} lavori
                    </span>
                  </div>
                  <Progress value={tone.pct * 100} tone={tone.bar} />
                </div>
              );
            })}
            <p className="text-label-sm text-muted">Ore rimanenti stimate distribuite fino alla scadenza.</p>
          </Card>

          <Card icon={Shapes} tone="blue" title="Lavoro attivo per categoria" bodyClass="space-y-3 p-4">
            {byCat.map(([c, n]) => (
              <Link key={c.key} to={`/lavori?categoria=${c.key}`} className="block">
                <div className="mb-1 flex justify-between text-body-sm">
                  <span>{c.name}</span>
                  <span className="text-muted">{n} lavori</span>
                </div>
                <Progress value={(n / maxCat) * 100} color={categoryColor(c.color).bar} />
              </Link>
            ))}
          </Card>

          <Card icon={History} tone="slate" title="Aggiornati di recente">
            {(activity.data ?? []).length === 0 ? (
              <Empty>Ancora nessuna attività.</Empty>
            ) : (
              <ul className="divide-y divide-line">
                {activity.data!.map((a) => (
                  <li key={a.id} className="flex gap-3 px-4 py-3 text-body-sm">
                    <Avatar name={a.actor_name} user={L.user(a.actor_id)} size={26} />
                    <div className="min-w-0">
                      <ActivityText a={a} />
                      <div className="mt-0.5 text-label-sm text-muted">{fmtAgo(a.created_at)}</div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}

export function ActivityText({ a, showItem = true }: { a: Activity; showItem?: boolean }) {
  const L = useLookups();
  const verb = (() => {
    switch (a.action) {
      case "created":
        return a.detail === "inbox" ? "ha aggiunto alle cose da fare" : "ha creato";
      case "status":
        return `ha impostato «${STATUS_LABEL[a.detail as keyof typeof STATUS_LABEL] ?? a.detail}» su`;
      case "assigned":
        return `ha assegnato a ${L.user(Number(a.detail))?.name ?? "nessuno"}`;
      case "commented":
        return "ha commentato";
      case "mentioned":
        return `ha menzionato ${L.user(Number(a.detail))?.name ?? "qualcuno"} in`;
      case "logged":
        return `ha registrato ${fmtHours(Number(a.detail))} su`;
      case "project_created":
        return "ha creato il progetto";
      case "project_status":
        return "ha cambiato lo stato del progetto";
      default:
        return "ha aggiornato";
    }
  })();
  return (
    <p className="leading-snug">
      <span className="font-medium">{a.actor_name ?? "Qualcuno"}</span> {verb}{" "}
      {showItem && a.work_item_id && (
        <Link to={`/lavori/${a.work_item_id}`} className="font-medium text-primary hover:underline">
          {a.work_item_title}
        </Link>
      )}
      {showItem && !a.work_item_id && a.project_id && (
        <Link to={`/progetti/${a.project_id}`} className="font-medium text-primary hover:underline">
          {L.project(a.project_id)?.name}
        </Link>
      )}
    </p>
  );
}
