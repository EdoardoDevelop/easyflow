import { useId, useLayoutEffect, useRef, useState, type HTMLAttributes, type KeyboardEvent, type ReactNode } from "react";
import { addDays, diffDays, fmtShort, fmtWeekdayShort, isWeekend, isoWeek, parseDate, todayISO } from "../lib/dates";
import { cx } from "./ui";

const fmtMonth = new Intl.DateTimeFormat("it-IT", { month: "short" });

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
  /** Identificativo per collegare la barra ad altre con `links` (frecce delle dipendenze). */
  id?: string;
}

/** Dipendenza fine → inizio tra due barre (`Bar.id`); `late` = il successivo inizia prima della fine del predecessore. */
export interface Link {
  from: string;
  to: string;
  late?: boolean;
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
  scale = "week",
  dayWidth,
  links = [],
}: {
  from: string;
  days: number;
  rows: Row[];
  labelWidth?: number;
  columns?: { label: string; width: number }[];
  dayGrid?: boolean;
  /** Intestazione per settimane (predefinita) o per mesi, per le viste di semestre e anno. */
  scale?: "week" | "month";
  /** Larghezza minima di un giorno in pixel. */
  dayWidth?: number;
  links?: Link[];
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const markerId = useId().replace(/:/g, "");
  const [paths, setPaths] = useState<{ key: string; d: string; late: boolean }[]>([]);

  // Frecce delle dipendenze: si misurano le barre già disegnate e si tracciano percorsi ad angolo retto.
  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const compute = () => {
      const box = wrap.getBoundingClientRect();
      const rect = (id: string) => {
        const el = wrap.querySelector(`[data-bar="${CSS.escape(id)}"]`);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return {
          l: r.left - box.left,
          r: r.right - box.left,
          t: r.top - box.top,
          b: r.bottom - box.top,
          m: (r.top + r.bottom) / 2 - box.top,
        };
      };
      const out: { key: string; d: string; late: boolean }[] = [];
      for (const k of links) {
        const a = rect(k.from);
        const b = rect(k.to);
        if (!a || !b) continue;
        const [x1, y1, x2, y2] = [a.r, a.m, b.l, b.m];
        const d =
          x2 - x1 >= 14
            ? `M${x1},${y1} H${x1 + 7} V${y2} H${x2 - 1}`
            : // Il successivo inizia prima: si gira attorno passando tra le due righe.
              `M${x1},${y1} H${x1 + 7} V${y2 > y1 ? b.t - 5 : b.b + 5} H${x2 - 9} V${y2} H${x2 - 1}`;
        out.push({ key: `${k.from}>${k.to}`, d, late: !!k.late });
      }
      setPaths((prev) => (JSON.stringify(prev) === JSON.stringify(out) ? prev : out));
    };
    compute();
    const ro = new ResizeObserver(compute);
    ro.observe(wrap);
    return () => ro.disconnect();
  });

  const today = todayISO();
  const pct = (d: string) => (diffDays(d, from) / days) * 100;
  const leftWidth = labelWidth + columns.reduce((s, c) => s + c.width, 0);

  // Intestazione: settimane o mesi (e giorni se dayGrid)
  const weeks: { start: string; len: number }[] = [];
  for (let i = 0; i < days;) {
    const d = addDays(from, i);
    const pd = parseDate(d);
    const left =
      scale === "month"
        ? new Date(pd.getFullYear(), pd.getMonth() + 1, 0).getDate() - pd.getDate() + 1
        : 7 - ((pd.getDay() + 6) % 7);
    const len = Math.min(left, days - i);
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
      {todayIn && <div className="absolute inset-y-0 z-10 w-0.5 bg-danger/70" style={{ left: `${pct(today) + 100 / days / 2}%` }} />}
    </div>
  );

  return (
    <div className="card overflow-x-auto">
      <div ref={wrapRef} className="relative" style={{ minWidth: leftWidth + Math.max(560, days * (dayWidth ?? (dayGrid ? 26 : 12))) }}>
        {paths.length > 0 && (
          <svg className="pointer-events-none absolute inset-0 z-[15] h-full w-full overflow-visible" aria-hidden>
            <defs>
              {(["ok", "late"] as const).map((k) => (
                <marker key={k} id={`${markerId}-${k}`} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
                  <path d="M0,0 L8,4 L0,8 z" className={k === "late" ? "fill-danger" : "fill-subtle-fg"} />
                </marker>
              ))}
            </defs>
            {paths.map((p) => (
              <path
                key={p.key}
                d={p.d}
                fill="none"
                strokeWidth={1.5}
                className={p.late ? "stroke-danger" : "stroke-subtle-fg/70"}
                markerEnd={`url(#${markerId}-${p.late ? "late" : "ok"})`}
              />
            ))}
          </svg>
        )}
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
                    className={cx(
                      "truncate border-l border-line px-2 py-1.5 text-label-sm",
                      isNow ? "font-semibold text-primary" : "text-muted",
                    )}
                    style={{ width: `${(w.len / days) * 100}%` }}
                  >
                    {scale === "month" ? (
                      <span className="capitalize">{fmtMonth.format(parseDate(w.start)).replace(".", "")}</span>
                    ) : (
                      <>
                        S{isoWeek(w.start)} · {fmtShort(w.start)}
                        {w.len > 3 && ` – ${fmtShort(end)}`}
                        {isNow && " (oggi)"}
                      </>
                    )}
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
              {...pressable(r.onClick)}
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
                      {...pressable(b.onClick, b.title)}
                      className="absolute top-1/2 z-10 flex -translate-y-1/2 items-center gap-1.5"
                      style={{ left: `calc(${left + 100 / days / 2}% - 7px)` }}
                    >
                      <span data-bar={b.id} className={cx("block h-3.5 w-3.5 rotate-45 rounded-[2px]", b.className)} />
                      {b.label && <span className="text-label-sm font-medium whitespace-nowrap text-fg">{b.label}</span>}
                    </div>
                  );
                }
                return (
                  <div
                    key={i}
                    data-bar={b.id}
                    title={b.title}
                    {...pressable(b.onClick, b.title)}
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

/** Rende cliccabile anche da tastiera (Tab, Invio, Spazio) un elemento della griglia che ha un'azione. */
function pressable(onClick?: () => void, label?: string): HTMLAttributes<HTMLDivElement> {
  if (!onClick) return {};
  return {
    role: "button",
    tabIndex: 0,
    "aria-label": label,
    onClick,
    onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        onClick();
      }
    },
  };
}
