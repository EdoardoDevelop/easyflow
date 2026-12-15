// «Oggi» (era Dashboard + La mia giornata): in alto la propria giornata, cioè i lavori scelti per oggi, quelli nel
// calendario di oggi e quelli propri che non possono aspettare (scaduti, in scadenza oggi, urgenti), con suggerimenti
// e rimasti dai giorni scorsi; sotto la panoramica del team (TeamOverview in Dashboard.tsx), che si può chiudere.

import { Suspense, lazy, useState } from "react";
import { Link, useNavigate } from "react-router";
import { AlertTriangle, CalendarDays, ChevronRight, Clock, History, ListChecks, Plus, Sparkles, Sun, Users, X } from "lucide-react";
import type { WorkItem } from "../lib/api";
import { fmtLongDate, greeting, todayISO } from "../lib/dates";
import { useCategories, useItems, useLookups, useMe } from "../lib/hooks";
import { firstName, itemCode } from "../lib/labels";
import { useDialogs } from "../components/dialogs";
import { TeamOverview } from "./Dashboard";
import { addToMyDay, myDayView, removeFromMyDay, useMyDayEntries } from "../lib/myDay";
import { CompleteCheck } from "../components/CompleteCheck";
import { MyDayButton } from "../components/MyDayButton";

// Giornata consigliata dall'assistente (in una finestra): caricata a parte, porta con sé l'assistente.
const DayPlanButton = lazy(() => import("../components/DayPlan").then((m) => ({ default: m.DayPlanButton })));
import { QuickAdd } from "../components/QuickAdd";
import { ContextLine, DueDate, RepeatMark } from "../components/WorkRefs";
import { Button, Card, PriorityBadge, cx } from "../components/ui";

export function MyDay() {
  const navigate = useNavigate();
  const me = useMe().data!;
  const cats = useCategories();
  const items = useItems("all").data ?? [];
  const entries = useMyDayEntries().data ?? [];
  const today = todayISO();
  const v = myDayView(items, entries, me.id, today);
  const L = useLookups();
  const { openLogTime } = useDialogs();
  const [showDone, setShowDone] = useState(false);
  const [team, setTeam] = useTeamOpen();
  const total = v.open.length + v.done.length;

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-center gap-3 md:gap-4">
        <div className="min-w-[12rem] flex-1">
          <h1 className="text-headline-md font-semibold md:text-headline-lg">
            {greeting()}, {firstName(me.name)}
          </h1>
          <p className="mt-1 text-body-md text-muted first-letter:uppercase">
            {fmtLongDate(new Date())} · team di {L.activeUsers.length} persone
          </p>
        </div>
        <Suspense fallback={null}>
          <DayPlanButton onContinue={(c) => navigate(`/assistente?chat=${c.id}`)} />
        </Suspense>
        <Button onClick={() => openLogTime()}>
          <Clock size={16} /> Registra ore
        </Button>
        {total > 0 && (
          <div className="w-full sm:w-48" aria-label={`${v.done.length} di ${total} completati`}>
            <div className="mb-1 flex justify-between text-label-sm text-muted">
              <span>Completati</span>
              <span className="font-medium text-fg">
                {v.done.length} di {total}
              </span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-subtle">
              <div
                className="h-full rounded-full bg-success transition-[width] duration-500"
                style={{ width: `${(v.done.length / total) * 100}%` }}
              />
            </div>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0 space-y-3">
          <QuickAdd
            status="planned"
            category={cats.fallback}
            fields={{ owner_id: me.id }}
            onCreated={(item) => addToMyDay(item, true)}
            placeholder="Cosa devi fare oggi? (es. «Talenti: richiamare per il preventivo») e Invio"
          />
          <div className="card overflow-hidden">
            {v.open.length === 0 ? (
              <div className="flex flex-col items-center gap-2 px-6 py-12 text-center">
                <Sun size={32} className="text-warning" />
                <p className="text-title-md font-medium">{v.done.length ? "Tutto fatto per oggi" : "Concentrati sulla giornata"}</p>
                <p className="max-w-sm text-body-md text-muted">
                  {v.done.length
                    ? "Ottimo lavoro. Se avanza tempo, guarda i suggerimenti qui accanto."
                    : "Entrano da soli i lavori nel calendario di oggi e quelli tuoi scaduti o urgenti; gli altri scegli dai suggerimenti o con il sole nella pagina del lavoro."}
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-line">
                {v.open.map((i) => (
                  <DayRow key={i.id} item={i} fromCalendar={v.fromCalendar.has(i.id)} pressing={v.pressing.has(i.id)} />
                ))}
              </ul>
            )}
            {v.done.length > 0 && (
              <div className="border-t border-line">
                <button
                  type="button"
                  aria-expanded={showDone}
                  onClick={() => setShowDone((s) => !s)}
                  className="flex w-full items-center gap-1.5 px-4 py-2.5 text-left text-body-sm font-medium text-muted hover:text-fg"
                >
                  <ChevronRight size={16} className={cx("transition-transform", showDone && "rotate-90")} />
                  Completati <span className="font-normal">({v.done.length})</span>
                </button>
                {showDone && (
                  <ul className="divide-y divide-line border-t border-line">
                    {v.done.map((i) => (
                      <DayRow key={i.id} item={i} fromCalendar={v.fromCalendar.has(i.id)} />
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        </div>

        <aside className="min-w-0 space-y-4">
          {v.leftover.length > 0 && (
            <Card
              title={
                <span className="flex items-center gap-2">
                  <History size={16} className="text-muted" /> Rimasti dai giorni scorsi
                </span>
              }
              actions={
                <Button size="sm" variant="ghost" onClick={() => void Promise.all(v.leftover.map((i) => addToMyDay(i, true)))}>
                  Tutti a oggi
                </Button>
              }
            >
              <ul className="divide-y divide-line">
                {v.leftover.map((i) => (
                  <SuggestRow key={i.id} item={i} onDismiss={() => void removeFromMyDay(i, true)} />
                ))}
              </ul>
            </Card>
          )}
          <Card
            title={
              <span className="flex items-center gap-2">
                <Sparkles size={16} className="text-muted" /> Suggerimenti
              </span>
            }
          >
            {v.suggested.length === 0 ? (
              <p className="px-4 py-6 text-center text-body-sm text-muted">
                Nessun altro tuo lavoro in corso o in scadenza domani.{" "}
                <Link to={`/lavori?responsabile=${me.id}`} className="text-primary hover:underline">
                  I tuoi lavori
                </Link>
              </p>
            ) : (
              <ul className="divide-y divide-line">
                {v.suggested.map((i) => (
                  <SuggestRow key={i.id} item={i} />
                ))}
              </ul>
            )}
            <p className="border-t border-line px-4 py-2 text-label-sm text-muted">Tuoi lavori in corso o in scadenza domani.</p>
          </Card>
        </aside>
      </div>

      {/* Panoramica del team: aperta o chiusa a scelta, ricordato su questo dispositivo. */}
      <section className="mt-8 border-t border-line pt-5">
        <button
          type="button"
          aria-expanded={team}
          onClick={() => setTeam(!team)}
          className="mb-4 flex w-full items-center gap-2 text-left text-title-md font-semibold"
        >
          <ChevronRight size={18} className={cx("text-muted transition-transform", team && "rotate-90")} />
          <Users size={18} className="text-muted" /> Il team
          {!team && <span className="text-body-sm font-normal text-muted">numeri, scadenze, carico e aggiornamenti</span>}
        </button>
        {team && <TeamOverview />}
      </section>
    </div>
  );
}

const TEAM_KEY = "ef_oggi_team";

/** Panoramica del team aperta o chiusa: di serie aperta sul computer e chiusa sul telefono. */
function useTeamOpen(): [boolean, (v: boolean) => void] {
  const [open, setOpen] = useState(() => {
    try {
      const v = localStorage.getItem(TEAM_KEY);
      if (v !== null) return v === "1";
    } catch {
      /* archiviazione non disponibile */
    }
    return typeof window !== "undefined" && window.matchMedia("(min-width: 768px)").matches;
  });
  return [
    open,
    (v) => {
      setOpen(v);
      try {
        localStorage.setItem(TEAM_KEY, v ? "1" : "0");
      } catch {
        /* archiviazione non disponibile */
      }
    },
  ];
}

function DayRow({ item: i, fromCalendar, pressing }: { item: WorkItem; fromCalendar?: boolean; pressing?: boolean }) {
  const closed = i.status === "done" || i.status === "cancelled";
  return (
    <li className="group flex items-center gap-3 px-4 py-3 hover:bg-subtle/50">
      <CompleteCheck item={i} />
      <Link to={`/lavori/${i.id}`} className="min-w-0 flex-1">
        <span className={cx("line-clamp-2 text-body-md font-medium break-words", closed && "text-muted line-through")}>
          {i.title}
          <RepeatMark item={i} />
        </span>
        <span className="flex flex-wrap items-center gap-x-2 text-body-sm text-muted">
          <span className="mono">{itemCode(i.id)}</span>
          <ContextLine item={i} />
          {i.due_date && !closed && (
            <span>
              · <DueDate item={i} short />
            </span>
          )}
          {i.tasks_total > 0 && (
            <span className="inline-flex items-center gap-1">
              · <ListChecks size={13} /> {i.tasks_done}/{i.tasks_total}
            </span>
          )}
        </span>
      </Link>
      {/* Sul telefono la priorità toglierebbe spazio al titolo: l'urgenza si vede già dall'icona a destra. */}
      {!closed && i.priority !== "normal" && (
        <span className="hidden sm:inline-flex">
          <PriorityBadge p={i.priority} />
        </span>
      )}
      {pressing ? (
        <span
          title="Entrato da solo: è tuo ed è scaduto, in scadenza oggi o urgente. Esce quando lo completi o cambi la scadenza."
          aria-label="Entrato da solo: scaduto, in scadenza oggi o urgente"
          className="shrink-0 rounded-md p-1.5 text-danger"
        >
          <AlertTriangle size={16} />
        </span>
      ) : fromCalendar ? (
        <span
          title="Nel calendario di oggi: per toglierlo dalla giornata cambia le date"
          aria-label="Nel calendario di oggi"
          className="shrink-0 rounded-md p-1.5 text-warning-text"
        >
          <CalendarDays size={16} />
        </span>
      ) : (
        <MyDayButton item={i} />
      )}
    </li>
  );
}

function SuggestRow({ item: i, onDismiss }: { item: WorkItem; onDismiss?: () => void }) {
  return (
    <li className="flex items-center gap-2 px-4 py-2.5">
      <Link to={`/lavori/${i.id}`} className="min-w-0 flex-1">
        <span className="block truncate text-body-md">{i.title}</span>
        <span className="flex items-center gap-1.5 text-label-sm text-muted">
          {i.due_date ? <DueDate item={i} short /> : <ContextLine item={i} className="text-label-sm" />}
          {i.priority === "urgent" && <PriorityBadge p={i.priority} />}
        </span>
      </Link>
      <button
        type="button"
        onClick={() => void addToMyDay(i)}
        title="Aggiungi alla mia giornata"
        aria-label={`Aggiungi ${i.title} alla mia giornata`}
        className="rounded-md p-1.5 text-muted hover:bg-warning-bg hover:text-warning-text"
      >
        <Plus size={16} />
      </button>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          title="Lascia perdere"
          aria-label={`Togli ${i.title} dai rimasti`}
          className="rounded-md p-1.5 text-muted hover:bg-subtle hover:text-fg"
        >
          <X size={16} />
        </button>
      )}
    </li>
  );
}
