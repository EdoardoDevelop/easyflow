// «La mia giornata»: i lavori scelti per oggi, i suggerimenti presi dai propri lavori e quelli rimasti dai giorni
// scorsi. Si aggiungono con il sole (qui, nel lavoro o nella Dashboard) o scrivendo una riga nuova.

import { Suspense, lazy, useState } from "react";
import { Link, useNavigate } from "react-router";
import { CalendarDays, ChevronRight, History, ListChecks, Plus, Sparkles, Sun, X } from "lucide-react";
import type { WorkItem } from "../lib/api";
import { todayISO } from "../lib/dates";
import { useCategories, useItems, useMe } from "../lib/hooks";
import { itemCode } from "../lib/labels";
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
  const [showDone, setShowDone] = useState(false);
  const total = v.open.length + v.done.length;
  const date = new Date().toLocaleDateString("it-IT", {
    weekday: "long",
    day: "numeric",
    month: "long",
  });

  return (
    <div className="mx-auto max-w-6xl">
      <div className="mb-6 flex flex-wrap items-center gap-4">
        <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-warning-bg text-warning-text">
          <Sun size={26} />
        </span>
        <div className="min-w-[10rem] flex-1">
          <h1 className="text-headline-lg font-semibold">La mia giornata</h1>
          <p className="text-body-md text-muted first-letter:uppercase">{date}</p>
        </div>
        <Suspense fallback={null}>
          <DayPlanButton onContinue={(c) => navigate(`/assistente?chat=${c.id}`)} />
        </Suspense>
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
                    : "I lavori nel calendario di oggi entrano da soli; gli altri scegli dai suggerimenti o con il sole nel lavoro o nella Dashboard."}
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-line">
                {v.open.map((i) => (
                  <DayRow key={i.id} item={i} fromCalendar={v.fromCalendar.has(i.id)} />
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
                Nessun tuo lavoro scaduto, in scadenza o in corso.{" "}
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
            <p className="border-t border-line px-4 py-2 text-label-sm text-muted">
              Tuoi lavori scaduti, in scadenza entro domani o in corso.
            </p>
          </Card>
        </aside>
      </div>
    </div>
  );
}

function DayRow({ item: i, fromCalendar }: { item: WorkItem; fromCalendar?: boolean }) {
  const closed = i.status === "done" || i.status === "cancelled";
  return (
    <li className="group flex items-center gap-3 px-4 py-3 hover:bg-subtle/50">
      <CompleteCheck item={i} />
      <Link to={`/lavori/${i.id}`} className="min-w-0 flex-1">
        <span className={cx("block truncate text-body-md font-medium", closed && "text-muted line-through")}>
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
      {!closed && i.priority !== "normal" && <PriorityBadge p={i.priority} />}
      {fromCalendar ? (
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
