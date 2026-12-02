import type { ReactNode } from "react";
import { addDays, diffDays, fmtShort, fmtWeekdayShort, isWeekend, isoWeek, parseDate, todayISO } from "../lib/dates";
import { cx } from "./ui";

export interface Bar {
  start: string;
  end: string;
  className: string;
  label?: ReactNode;
  title?: string;
  /** 0–100: parte riempita della barra. */
  progress?: number;
  milestone?: boolean;
  onClick?: () => void;
}

export interface Row {
  key: string;
  label: ReactNode;
  cells?: ReactNode[];
  bars?: Bar[];
  group?: boolean;
  onClick?: () => void;
}

/**
 * Griglia Gantt: colonne a sinistra (etichetta + celle facoltative), timeline a destra.
 * `from` è il primo giorno visualizzato, `days` il numero di giorni.
 */
export function GanttGrid({
  from,
  days,
  rows,
  labelWidth = 340,
  columns = [],
  dayGrid = false,
}: {
  from: string;
  days: number;
  rows: Row[];
  labelWidth?: number;
  columns?: { label: string; width: number }[];
  dayGrid?: boolean;
}) {
  const today = todayISO();
  const pct = (d: string) => (diffDays(d, from) / days) * 100;
  const leftWidth = labelWidth + columns.reduce((s, c) => s + c.width, 0);

  // Intestazione: settimane (e giorni se dayGrid)
  const weeks: { start: string; len: number }[] = [];
  for (let i = 0; i < days; ) {
    const d = addDays(from, i);
    const dow = (parseDate(d).getDay() + 6) % 7;
    const len = Math.min(7 - dow, days - i);
    weeks.push({ start: d, len });
    i += len;
  }
  const dayList = Array.from({ length: days }, (_, i) => addDays(from, i));
  const todayIn = today >= from && diffDays(today, from) < days;

  const background = (
    <div className="pointer-events-none absolute inset-0">
      {dayGrid &&
        dayList.map((d, i) =>
          isWeekend(d) ? (
            <div key={d} className="absolute inset-y-0 bg-subtle/70" style={{ left: `${(i / days) * 100}%`, width: `${100 / days}%` }} />
          ) : null,
        )}
      {weeks.map((w) => (
        <div key={w.start} className="absolute inset-y-0 border-l border-line" style={{ left: `${pct(w.start)}%` }} />
      ))}
      {todayIn && (
        <div className="absolute inset-y-0 z-10 w-0.5 bg-danger/70" style={{ left: `${pct(today) + 100 / days / 2}%` }} />
      )}
    </div>
  );

  return (
    <div className="card overflow-x-auto">
      <div style={{ minWidth: leftWidth + Math.max(560, days * (dayGrid ? 26 : 12)) }}>
        {/* intestazione */}
        <div className="sticky top-0 z-20 flex border-b border-line bg-bg">
          <div className="flex shrink-0 border-r border-line" style={{ width: leftWidth }}>
            <div className="th flex items-end" style={{ width: labelWidth }}>
              Lavoro / Progetto
            </div>
            {columns.map((c) => (
              <div key={c.label} className="th flex items-end px-2" style={{ width: c.width }}>
                {c.label}
              </div>
            ))}
          </div>
          <div className="relative flex-1">
            <div className="flex">
              {weeks.map((w) => {
                const end = addDays(w.start, w.len - 1);
                const isNow = today >= w.start && today <= end;
                return (
                  <div
                    key={w.start}
                    className={cx("truncate border-l border-line px-2 py-1.5 text-label-sm", isNow ? "font-semibold text-primary" : "text-muted")}
                    style={{ width: `${(w.len / days) * 100}%` }}
                  >
                    S{isoWeek(w.start)} · {fmtShort(w.start)}
                    {w.len > 3 && ` – ${fmtShort(end)}`}
                    {isNow && " (oggi)"}
                  </div>
                );
              })}
            </div>
            {dayGrid && (
              <div className="flex border-t border-line">
                {dayList.map((d) => (
                  <div
                    key={d}
                    className={cx(
                      "py-0.5 text-center",
                      days <= 14 ? "text-label-sm" : "text-[10px]",
                      d === today ? "font-bold text-danger" : isWeekend(d) ? "text-line-strong" : "text-muted",
                    )}
                    style={{ width: `${100 / days}%` }}
                  >
                    {days <= 14 ? `${fmtWeekdayShort(d)} ${parseDate(d).getDate()}` : parseDate(d).getDate()}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* righe */}
        {rows.map((r) => (
          <div key={r.key} className={cx("flex border-b border-line last:border-b-0", r.group ? "bg-bg" : "hover:bg-bg/60")}>
            <div
              className={cx("flex shrink-0 items-center border-r border-line", r.onClick && "cursor-pointer")}
              style={{ width: leftWidth }}
              onClick={r.onClick}
            >
              <div className="min-w-0 px-4 py-2" style={{ width: labelWidth }}>
                {r.label}
              </div>
              {columns.map((c, i) => (
                <div key={c.label} className="truncate px-2 text-body-sm text-subtle-fg" style={{ width: c.width }}>
                  {r.cells?.[i]}
                </div>
              ))}
            </div>
            <div className="relative min-h-11 flex-1">
              {background}
              {r.bars?.map((b, i) => {
                const s = b.start < from ? from : b.start;
                const last = addDays(from, days - 1);
                const e = b.end > last ? last : b.end;
                if (b.end < from || b.start > last) return null;
                const left = pct(s);
                const width = ((diffDays(e, s) + 1) / days) * 100;
                if (b.milestone) {
                  return (
                    <div
                      key={i}
                      title={b.title}
                      onClick={b.onClick}
                      className="absolute top-1/2 z-10 flex -translate-y-1/2 items-center gap-1.5"
                      style={{ left: `calc(${left + 100 / days / 2}% - 7px)` }}
                    >
                      <span className={cx("block h-3.5 w-3.5 rotate-45 rounded-[2px]", b.className)} />
                      {b.label && <span className="text-label-sm font-medium whitespace-nowrap text-fg">{b.label}</span>}
                    </div>
                  );
                }
                return (
                  <div
                    key={i}
                    title={b.title}
                    onClick={b.onClick}
                    className={cx(
                      "absolute top-1/2 z-10 flex h-6 -translate-y-1/2 items-center overflow-hidden rounded-md text-label-sm font-medium whitespace-nowrap text-white shadow-xs",
                      b.className,
                      b.onClick && "cursor-pointer",
                    )}
                    style={{ left: `${left}%`, width: `max(${width}%, 8px)` }}
                  >
                    {b.progress !== undefined && b.progress > 0 && (
                      <div className="absolute inset-y-0 left-0 bg-black/20" style={{ width: `${b.progress}%` }} />
                    )}
                    {b.label && <span className="relative truncate px-2">{b.label}</span>}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
