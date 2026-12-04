import { Link } from "react-router";
import { Square } from "lucide-react";
import { stopTimer, useElapsed, useTimer } from "../lib/timer";
import { itemCode } from "../lib/labels";
import { useDialogs } from "./dialogs";

/** Timer in corso nella barra in alto: porta al lavoro e si ferma con un clic (apre «Registra ore»). */
export function TimerPill() {
  const t = useTimer();
  const elapsed = useElapsed(t?.started_at);
  const { openLogTime } = useDialogs();
  if (!t) return null;
  return (
    <span className="flex items-center overflow-hidden rounded-full border border-danger/40 bg-danger-bg text-label-sm font-medium text-danger-text">
      <Link
        to={`/lavori/${t.work_item_id}`}
        className="flex items-center gap-1.5 py-1 pr-1 pl-2.5"
        title={`Timer su ${itemCode(t.work_item_id)} · ${t.title}`}
      >
        <span className="h-2 w-2 motion-safe:animate-pulse rounded-full bg-danger" />
        <span className="hidden sm:inline">{itemCode(t.work_item_id)}</span>
        <span className="tabular-nums">{elapsed}</span>
      </Link>
      <button
        onClick={() => {
          const r = stopTimer();
          if (r) openLogTime({ work_item_id: r.timer.work_item_id, hours: r.hours });
        }}
        className="border-l border-danger/30 px-2 py-1 hover:bg-danger/10"
        aria-label="Ferma il timer e registra le ore"
        title="Ferma e registra le ore"
      >
        <Square size={12} fill="currentColor" />
      </button>
    </span>
  );
}
