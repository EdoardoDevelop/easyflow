import { Link } from "react-router";
import { Repeat } from "lucide-react";
import { describeItemRecurrence } from "../lib/recurrence";
import type { WorkItem } from "../lib/api";
import { addDays, fmtDate, fmtHM, todayISO } from "../lib/dates";
import { useLookups } from "../lib/hooks";
import { itemCode } from "../lib/labels";
import { isOverdue } from "../lib/workload";
import { cx } from "./ui";

/** "Progetto · Cliente" oppure "Autonomo". */
export function ContextLine({ item, className }: { item: WorkItem; className?: string }) {
  const L = useLookups();
  const p = L.project(item.project_id);
  const c = L.customer(item.customer_id);
  const parts = [p?.name, c?.name].filter(Boolean);
  return <span className={cx("text-body-sm text-muted", className)}>{parts.length ? parts.join(" · ") : "Autonomo"}</span>;
}

/** Piccola icona accanto al titolo dei lavori ricorrenti. */
export function RepeatMark({ item, className }: { item: WorkItem; className?: string }) {
  if (!item.recurrence) return null;
  const text = `Ricorrente: ${describeItemRecurrence(item)}`;
  return (
    <span title={text} aria-label={text} className={cx("ml-1 inline-flex shrink-0 align-[-1px] text-muted", className)}>
      <Repeat size={12} />
    </span>
  );
}

export function ItemTitle({ item, sub = true }: { item: WorkItem; sub?: boolean }) {
  return (
    <div className="min-w-0">
      <div className="flex items-baseline gap-2">
        <span className="mono shrink-0">{itemCode(item.id)}</span>
        <Link to={`/lavori/${item.id}`} className="truncate font-medium text-fg hover:text-primary">
          {item.title}
        </Link>
        <RepeatMark item={item} />
      </div>
      {sub && <ContextLine item={item} className="block truncate" />}
    </div>
  );
}

export function DueDate({ item, short }: { item: WorkItem; short?: boolean }) {
  if (!item.due_date) return <span className="text-muted">Nessuna data</span>;
  const late = isOverdue(item);
  const today = todayISO();
  const day =
    item.due_date === today
      ? "oggi"
      : item.due_date === addDays(today, 1)
        ? "domani"
        : short
          ? fmtDate(item.due_date).replace(/ \d{4}$/, "")
          : fmtDate(item.due_date);
  return (
    <span className={cx("whitespace-nowrap tabular-nums", late && "font-medium text-danger")}>
      {day}
      {item.due_time && `${day === "oggi" || day === "domani" ? " alle" : ","} ${fmtHM(item.due_time)}`}
      {late && " (scaduto)"}
    </span>
  );
}
