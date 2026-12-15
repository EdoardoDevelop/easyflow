import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { ChevronLeft, ChevronRight, Minus, Plus, X } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { Avatar, Button, Card, Empty, ErrorBox, FilterSelect, Kpi, Loading, PageHeader, cx } from "../components/ui";
import { api, type TimeEntry } from "../lib/api";
import { addDays, fmtDate, fmtHours, fmtShort, fmtWeekdayShort, isoWeek, parseDate, startOfWeek, todayISO } from "../lib/dates";
import { useItems, useLookups, useMe, useTasks, useTime } from "../lib/hooks";
import { useDialogs } from "../components/dialogs";
import { itemCode, involves } from "../lib/labels";

interface RowKey {
  item: number;
  task: number | null;
}
const keyOf = (r: RowKey) => `${r.item}:${r.task ?? ""}`;

export function Timesheets() {
  const me = useMe().data!;
  const L = useLookups();
  const qc = useQueryClient();
  const { openLogTime } = useDialogs();
  const [userId, setUserId] = useState(me.id);
  const [offset, setOffset] = useState(0);
  const [extra, setExtra] = useState<RowKey[]>([]);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const today = todayISO();
  const week = addDays(startOfWeek(today), offset * 7);
  const days = Array.from({ length: 7 }, (_, i) => addDays(week, i));
  const timeQ = useTime({ user_id: userId, from: week, to: days[6] });
  const allItems = useItems("all").data ?? [];
  const activeItems = useItems("active").data ?? [];
  const tasks = useTasks().data ?? [];
  const user = L.user(userId);
  const canEdit = userId === me.id || me.role !== "member";
  const entries = timeQ.data ?? [];

  const rowMap = new Map<string, RowKey>();
  for (const e of entries) rowMap.set(keyOf({ item: e.work_item_id, task: e.task_id }), { item: e.work_item_id, task: e.task_id });
  for (const r of extra) rowMap.set(keyOf(r), r);
  const rows = [...rowMap.values()].sort((a, b) => a.item - b.item || (a.task ?? 0) - (b.task ?? 0));

  const cellEntries = (r: RowKey, d: string) => entries.filter((e) => e.work_item_id === r.item && e.task_id === r.task && e.date === d);
  const sum = (list: TimeEntry[]) => list.reduce((s, e) => s + e.hours, 0);
  const total = sum(entries);

  const commit = async (r: RowKey, d: string, raw: string) => {
    const v = raw.trim() === "" ? 0 : Number(raw.replace(",", "."));
    if (Number.isNaN(v) || v < 0 || v > 24) return setError(new Error("Inserisci un numero di ore tra 0 e 24"));
    const list = cellEntries(r, d);
    if (Math.abs(sum(list) - v) < 0.001) return;
    setError(null);
    try {
      if (v === 0) {
        for (const e of list) await api.del(`/time-entries/${e.id}`);
      } else if (list.length === 0) {
        await api.post("/time-entries", { work_item_id: r.item, task_id: r.task, user_id: userId, date: d, hours: v });
      } else {
        await api.patch(`/time-entries/${list[0].id}`, { hours: v });
        for (const e of list.slice(1)) await api.del(`/time-entries/${e.id}`);
      }
    } catch (err) {
      setError(err);
    }
    qc.invalidateQueries();
  };

  return (
    <>
      <PageHeader
        title="Timesheet"
        actions={
          <FilterSelect
            label="Persona"
            value={String(userId)}
            onChange={(v) => {
              setUserId(Number(v));
              setExtra([]);
            }}
            options={L.activeUsers.map((u) => ({ value: String(u.id), label: u.id === me.id ? `${u.name} (tu)` : u.name }))}
          />
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Button size="sm" variant="ghost" onClick={() => setOffset((o) => o - 1)} aria-label="Settimana precedente">
          <ChevronLeft size={16} />
        </Button>
        <span className="min-w-56 text-center font-medium">
          S{isoWeek(week)} · {fmtShort(week)} – {fmtDate(days[6])}
        </span>
        <Button size="sm" variant="ghost" onClick={() => setOffset((o) => o + 1)} aria-label="Settimana successiva">
          <ChevronRight size={16} />
        </Button>
        {offset !== 0 && (
          <Button size="sm" onClick={() => setOffset(0)}>
            Questa settimana
          </Button>
        )}
      </div>

      {/* Telefono: una riga di riepilogo al posto dei tre riquadri. */}
      <p className="mb-4 text-body-md text-muted md:hidden">
        <span className="font-semibold text-fg">{fmtHours(total)}</span> registrate su {fmtHours(user?.capacity_hours ?? 40)}
        {user ? ` · ${Math.round((total / (user.capacity_hours || 40)) * 100)}%` : ""}
      </p>
      <div className="mb-6 hidden grid-cols-3 gap-3 md:grid">
        <Kpi label="Registrate nella settimana" value={fmtHours(total)} />
        <Kpi
          label="Capacità settimanale"
          value={fmtHours(user?.capacity_hours ?? 40)}
          hint={user ? `${Math.round((total / (user.capacity_hours || 40)) * 100)}% registrato` : undefined}
        />
        <Kpi label="Lavori tracciati" value={rows.length} />
      </div>

      <ErrorBox error={error} />
      {/* Telefono: un giorno alla volta, con «+ / −» di mezz'ora sui lavori recenti. */}
      <div className="md:hidden">
        <PhoneDay
          days={days}
          today={today}
          rows={rows}
          suggestions={activeItems
            .filter((i) => i.status !== "inbox" && involves(i, userId) && !rows.some((r) => r.item === i.id && r.task === null))
            .slice(0, 6)
            .map((i) => ({ item: i.id, task: null }))}
          label={(r) => {
            const item = allItems.find((i) => i.id === r.item);
            return {
              title: item?.title ?? "…",
              sub: r.task
                ? `Attività: ${tasks.find((t) => t.id === r.task)?.title ?? "—"}`
                : (L.customer(item?.customer_id)?.name ?? L.project(item?.project_id)?.name ?? ""),
            };
          }}
          hours={(r, d) => sum(cellEntries(r, d))}
          canEdit={canEdit}
          onCommit={(r, d, v) => commit(r, d, String(v))}
          onAdd={() => openLogTime()}
        />
      </div>
      <Card className="mt-2 hidden md:block">
        {timeQ.isLoading ? (
          <Loading />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-body-md">
              <thead className="border-b border-line bg-bg">
                <tr>
                  <th className="th">Lavoro / attività</th>
                  {days.map((d) => (
                    <th key={d} className={cx("th w-20 text-center", d === today && "text-primary")}>
                      <span className="capitalize">{fmtWeekdayShort(d)}</span> {parseDate(d).getDate()}
                    </th>
                  ))}
                  <th className="th w-32 text-right">Totale / Stima</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={9}>
                      <Empty
                        title="Nessuna ora registrata in questa settimana"
                        action={
                          <Button size="sm" onClick={() => openLogTime()}>
                            Registra ore <kbd className="ml-1 rounded border border-line px-1 font-mono text-[11px]">R</kbd>
                          </Button>
                        }
                      >
                        Dal timer di un lavoro, oppure a mano.
                      </Empty>
                    </td>
                  </tr>
                )}
                {rows.map((r) => {
                  const item = allItems.find((i) => i.id === r.item);
                  const rowEntries = entries.filter((e) => e.work_item_id === r.item && e.task_id === r.task);
                  const rowTotal = sum(rowEntries);
                  const note = rowEntries.find((e) => e.note)?.note;
                  return (
                    <tr key={keyOf(r)}>
                      <td className="td max-w-[340px]">
                        <Link to={`/lavori/${r.item}`} className="block truncate font-medium hover:text-primary">
                          <span className="mono mr-1.5">{itemCode(r.item)}</span>
                          {item?.title ?? "…"}
                        </Link>
                        <div className="truncate text-body-sm text-muted">
                          {r.task
                            ? `Attività: ${tasks.find((t) => t.id === r.task)?.title ?? note ?? "—"}`
                            : (L.project(item?.project_id)?.name ?? note ?? "Lavoro autonomo")}
                        </div>
                      </td>
                      {days.map((d) => {
                        const v = sum(cellEntries(r, d));
                        return (
                          <td key={`${d}${v}`} className={cx("px-1 py-2 text-center", d === today && "bg-primary-container/30")}>
                            <input
                              className="input-sm w-16 text-center tabular-nums disabled:bg-transparent disabled:text-line-strong"
                              defaultValue={v ? String(v).replace(".", ",") : ""}
                              placeholder="—"
                              aria-label={`Ore di ${new Date(`${d}T12:00:00`).toLocaleDateString("it-IT", { weekday: "long", day: "numeric", month: "long" })} su ${itemCode(r.item)} ${item?.title ?? ""}`}
                              disabled={!canEdit || d > today}
                              inputMode="decimal"
                              onBlur={(e) => commit(r, d, e.target.value)}
                              onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
                            />
                          </td>
                        );
                      })}
                      <td className="td text-right text-body-sm whitespace-nowrap tabular-nums">
                        <span className="font-medium">{fmtHours(rowTotal)}</span>
                        <span className="text-muted"> / {fmtHours(item?.estimate_hours)}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              {rows.length > 0 && (
                <tfoot className="border-t border-line-strong bg-bg">
                  <tr>
                    <td className="td font-medium">Totale giornaliero</td>
                    {days.map((d) => (
                      <td key={d} className="px-1 py-3 text-center font-medium tabular-nums">
                        {fmtHours(sum(entries.filter((e) => e.date === d)), "0,0 h")}
                      </td>
                    ))}
                    <td className="td text-right font-semibold tabular-nums">{fmtHours(total)}</td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        )}
        {canEdit && (
          <div className="border-t border-line px-4 py-2">
            {adding ? (
              <div className="flex items-center gap-2">
                <select
                  autoFocus
                  className="input-sm flex-1"
                  defaultValue=""
                  onChange={(e) => {
                    if (!e.target.value) return;
                    setExtra((x) => [...x, { item: Number(e.target.value), task: null }]);
                    setAdding(false);
                  }}
                >
                  <option value="">Scegli il lavoro da aggiungere…</option>
                  {activeItems
                    .filter((i) => i.status !== "inbox")
                    .sort((a, b) => Number(involves(b, userId)) - Number(involves(a, userId)))
                    .map((i) => (
                      <option key={i.id} value={i.id}>
                        {involves(i, userId) ? "★ " : ""}
                        {itemCode(i.id)} · {i.title}
                      </option>
                    ))}
                </select>
                <Button size="sm" variant="ghost" onClick={() => setAdding(false)} aria-label="Annulla">
                  <X size={15} />
                </Button>
              </div>
            ) : (
              <Button size="sm" variant="ghost" onClick={() => setAdding(true)}>
                <Plus size={14} /> Aggiungi riga
              </Button>
            )}
          </div>
        )}
      </Card>
      <p className="mt-3 flex items-center gap-2 text-label-sm text-muted">
        {user && <Avatar user={user} size={18} />}
        <span className="hidden md:inline">Scrivi le ore nelle celle (es. 1,5) e premi Invio.</span>{" "}
        <span className="hidden md:inline">Una cella vuota cancella le ore di quel giorno.</span> Le ore per attività specifiche si
        registrano dal dettaglio del lavoro.
      </p>
    </>
  );
}

/** Timesheet sul telefono: scelta del giorno (di serie oggi), poi una riga per lavoro con «− / +» di mezz'ora. */
function PhoneDay({
  days,
  today,
  rows,
  suggestions,
  label,
  hours,
  canEdit,
  onCommit,
  onAdd,
}: {
  days: string[];
  today: string;
  rows: RowKey[];
  suggestions: RowKey[];
  label: (r: RowKey) => { title: string; sub: string };
  hours: (r: RowKey, d: string) => number;
  canEdit: boolean;
  onCommit: (r: RowKey, d: string, v: number) => Promise<void>;
  onAdd: () => void;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const day = picked && days.includes(picked) ? picked : days.includes(today) ? today : days[0];
  const yesterday = addDays(today, -1);
  const dayTotal = rows.reduce((s, r) => s + hours(r, day), 0);
  const list = [...rows, ...suggestions];
  return (
    <Card>
      <div className="flex gap-1 overflow-x-auto border-b border-line p-2" role="tablist" aria-label="Giorno">
        {days.map((d) => (
          <button
            key={d}
            type="button"
            role="tab"
            aria-selected={d === day}
            disabled={d > today}
            onClick={() => setPicked(d)}
            className={cx(
              "flex min-h-11 min-w-11 flex-1 flex-col items-center justify-center rounded-md px-1 text-label-sm font-medium disabled:opacity-40",
              d === day ? "bg-primary-solid text-white" : "text-muted active:bg-subtle",
            )}
          >
            <span className="capitalize">{d === today ? "Oggi" : d === yesterday ? "Ieri" : fmtWeekdayShort(d)}</span>
            <span className="tabular-nums">{parseDate(d).getDate()}</span>
          </button>
        ))}
      </div>
      <div className="flex items-center justify-between px-4 py-2.5 text-body-sm text-muted">
        <span className="first-letter:uppercase">
          {parseDate(day).toLocaleDateString("it-IT", { weekday: "long", day: "numeric", month: "long" })}
        </span>
        <span className="font-semibold text-fg tabular-nums">{fmtHours(dayTotal, "0 h")}</span>
      </div>
      {list.length === 0 ? (
        <Empty title="Nessun lavoro da segnare">Registra le ore su un lavoro qualsiasi con il pulsante qui sotto.</Empty>
      ) : (
        <ul className="divide-y divide-line border-t border-line">
          {list.map((r) => (
            <PhoneRow
              key={`${keyOf(r)}@${day}`}
              label={label(r)}
              value={hours(r, day)}
              disabled={!canEdit}
              onCommit={(v) => onCommit(r, day, v)}
            />
          ))}
        </ul>
      )}
      {canEdit && (
        <div className="border-t border-line p-3">
          <Button className="w-full" onClick={onAdd}>
            <Plus size={16} /> Ore su un altro lavoro
          </Button>
        </div>
      )}
    </Card>
  );
}

/** Una riga: il valore cambia subito sullo schermo e si salva un attimo dopo l'ultimo tocco. */
function PhoneRow({
  label,
  value,
  disabled,
  onCommit,
}: {
  label: { title: string; sub: string };
  value: number;
  disabled: boolean;
  onCommit: (v: number) => Promise<void>;
}) {
  const [local, setLocal] = useState(value);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirty = useRef(false);
  useEffect(() => {
    if (!dirty.current) setLocal(value);
  }, [value]);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  const change = (v: number) => {
    const next = Math.min(24, Math.max(0, Math.round(v * 2) / 2));
    setLocal(next);
    dirty.current = true;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      void onCommit(next).finally(() => (dirty.current = false));
    }, 700);
  };
  return (
    <li className="flex items-center gap-3 px-4 py-3">
      <div className="min-w-0 flex-1">
        <div className="line-clamp-2 text-body-md font-medium">{label.title}</div>
        {label.sub && <div className="truncate text-body-sm text-muted">{label.sub}</div>}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          disabled={disabled || local <= 0}
          onClick={() => change(local - 0.5)}
          className="flex h-11 w-11 items-center justify-center rounded-md border border-line text-muted active:bg-subtle disabled:opacity-40"
          aria-label={`Mezz'ora in meno su ${label.title}`}
        >
          <Minus size={18} />
        </button>
        <span className={cx("w-12 text-center text-title-md font-semibold tabular-nums", !local && "text-line-strong")}>
          {local ? String(local).replace(".", ",") : "0"}
        </span>
        <button
          type="button"
          disabled={disabled}
          onClick={() => change(local + 0.5)}
          className="flex h-11 w-11 items-center justify-center rounded-md border border-line text-fg active:bg-subtle disabled:opacity-40"
          aria-label={`Mezz'ora in più su ${label.title}`}
        >
          <Plus size={18} />
        </button>
      </div>
    </li>
  );
}
