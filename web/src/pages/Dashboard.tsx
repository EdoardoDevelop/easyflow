import { Suspense, lazy, useMemo } from "react";
import { Link, useNavigate } from "react-router";
import { aiReady, useAi } from "../lib/ai/prefs";

// Il piano dell'assistente porta con sé il client di Claude: si carica solo per chi lo usa.
const DayPlanCard = lazy(() => import("../components/DayPlan").then((m) => ({ default: m.DayPlanCard })));
import { AlertTriangle, Ban, CalendarClock, CheckCircle2, CircleDot, Clock, History, Inbox, Shapes, UserRound, Users } from "lucide-react";
import { useDialogs } from "../components/dialogs";
import { Avatar, Button, Card, CategoryBadge, Empty, Kpi, Loading, Person, PriorityBadge, Progress, StatusBadge } from "../components/ui";
import { ContextLine, DueDate, RepeatMark } from "../components/WorkRefs";
import { MyDayButton } from "../components/MyDayButton";
import type { Activity, CategoryDef } from "../lib/api";
import { addDays, fmtAgo, fmtHours, fmtLongDate, greeting, startOfWeek, todayISO } from "../lib/dates";
import { useActivity, useItems, useLookups, useMe, useCategories } from "../lib/hooks";
import { PRIORITY_RANK, STATUS_LABEL, firstName, itemCode, categoryColor, involves } from "../lib/labels";
import { computeWorkload, dueKey, isOverdue, loadOf, loadTone } from "../lib/workload";

export function Dashboard() {
  const cats = useCategories();
  const me = useMe().data!;
  const L = useLookups();
  const active = useItems("active");
  const archive = useItems("archive");
  const activity = useActivity({ limit: 8 });
  const navigate = useNavigate();
  const ai = useAi(me.id).data;
  const aiPlan = aiReady(ai, me.id) && !!ai?.prefs.plan;
  const { openLogTime } = useDialogs();
  const today = todayISO();
  const week = startOfWeek(today);

  const items = active.data ?? [];
  const working = items.filter((i) => i.status !== "inbox");
  const backlog = items.filter((i) => i.status === "inbox");
  const overdue = working.filter((i) => isOverdue(i, today));
  const blocked = working.filter((i) => i.status === "blocked");
  const monthStart = today.slice(0, 8) + "01";
  const doneMonth = (archive.data ?? []).filter((i) => i.status === "done" && (i.completed_at ?? "") >= monthStart);
  const owners = new Set(working.map((i) => i.owner_id).filter(Boolean));

  const mine = working
    .filter((i) => involves(i, me.id))
    .sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || dueKey(a).localeCompare(dueKey(b)));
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
    <div className="flex flex-col">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3 md:mb-6">
        <div>
          <h1 className="text-headline-md font-semibold md:text-headline-lg">
            {greeting()}, {firstName(me.name)}
          </h1>
          <p className="mt-1 text-body-md text-muted first-letter:uppercase">
            {fmtLongDate(new Date())} · team di {L.activeUsers.length} persone
          </p>
        </div>
        <Button onClick={() => openLogTime()}>
          <Clock size={16} /> Registra ore
        </Button>
      </div>

      {aiPlan && (
        <div className="mb-4 md:mb-6">
          <Suspense fallback={null}>
            <DayPlanCard compact onContinue={(c) => navigate(`/assistente?chat=${c.id}`)} />
          </Suspense>
        </div>
      )}

      {/* Sul telefono prima «Il mio lavoro», poi i numeri del team. */}
      <div className="order-3 mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:order-none lg:mt-0 lg:mb-6 lg:grid-cols-5">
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

      <div className="order-2 grid grid-cols-1 gap-6 lg:order-none xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0 space-y-6">
          <Card
            icon={UserRound}
            tone="violet"
            title={
              <>
                Il mio lavoro <span className="rounded-full bg-subtle px-2 text-label-sm text-subtle-fg">{mine.length}</span>
              </>
            }
            actions={
              <Link to={`/lavori?responsabile=${me.id}`} className="text-body-sm font-medium text-primary">
                Vedi tutti i miei
              </Link>
            }
          >
            {mine.length === 0 ? (
              <Empty
                title="Niente di assegnato a te"
                action={
                  <Link to="/da-fare" className="text-body-sm font-medium text-primary hover:underline">
                    Guarda le cose da fare
                  </Link>
                }
              />
            ) : (
              <ul className="divide-y divide-line">
                {mine.slice(0, 6).map((i) => (
                  <li key={i.id} className="flex items-center gap-3 px-4 py-3 hover:bg-bg sm:gap-4">
                    <span className="mono hidden w-14 shrink-0 sm:block">{itemCode(i.id)}</span>
                    <div className="min-w-0 flex-1">
                      <Link to={`/lavori/${i.id}`} className="line-clamp-2 font-medium break-words hover:text-primary" title={i.title}>
                        {i.title}
                        <RepeatMark item={i} />
                      </Link>
                      <div className="mt-0.5 flex items-center gap-2">
                        <CategoryBadge c={i.category} />
                        <ContextLine item={i} className="truncate" />
                      </div>
                    </div>
                    <span className="hidden sm:contents">
                      <PriorityBadge p={i.priority} />
                      <StatusBadge s={i.status} />
                    </span>
                    <span className="shrink-0 text-right text-body-sm sm:w-28">
                      <DueDate item={i} short />
                    </span>
                    <MyDayButton item={i} />
                  </li>
                ))}
              </ul>
            )}
          </Card>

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
                        <Link to={`/lavori/${i.id}`} className="line-clamp-2 font-medium break-words hover:text-primary" title={i.title}>
                          {i.title}
                          <RepeatMark item={i} />
                        </Link>
                        <ContextLine item={i} className="block truncate" />
                      </td>
                      <td className="td hidden sm:table-cell">
                        <Person user={L.user(i.owner_id)} others={(i.collaborators ?? []).map((c) => L.user(c))} />
                      </td>
                      <td className="td hidden sm:table-cell">
                        <StatusBadge s={i.status} />
                      </td>
                      <td className="td text-right">
                        <DueDate item={i} />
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
                      {Math.round(w.hours)}h / {u.capacity_hours}h{w.unestimated ? ` + ${w.unestimated} n.s.` : ""} · {n}
                    </span>
                  </div>
                  <Progress value={tone.pct * 100} tone={tone.bar} />
                </div>
              );
            })}
            <p className="text-label-sm text-muted">Ore rimanenti stimate distribuite fino alla scadenza. n.s. = lavori non stimati.</p>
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
