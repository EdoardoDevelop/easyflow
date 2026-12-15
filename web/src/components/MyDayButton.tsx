// Pulsante con il sole: aggiunge o toglie un lavoro dalla propria «La mia giornata».

import { Sun } from "lucide-react";
import type { WorkItem } from "../lib/api";
import { addToMyDay, removeFromMyDay, useMyDayToday } from "../lib/myDay";
import { cx } from "./ui";

export function MyDayButton({
  item,
  withLabel,
  className,
}: {
  item: Pick<WorkItem, "id" | "title">;
  /** Mostra anche il testo («Nella mia giornata» / «La mia giornata»). */
  withLabel?: boolean;
  className?: string;
}) {
  const on = useMyDayToday().has(item.id);
  const label = on ? "Togli dalla mia giornata" : "Aggiungi alla mia giornata";
  return (
    <button
      type="button"
      aria-pressed={on}
      title={label}
      aria-label={withLabel ? undefined : label}
      onClick={(e) => {
        // Spesso sta dentro una riga cliccabile: non apre il lavoro.
        e.preventDefault();
        e.stopPropagation();
        void (on ? removeFromMyDay(item) : addToMyDay(item));
      }}
      className={cx(
        "inline-flex shrink-0 items-center gap-1.5 rounded-md text-body-sm font-medium transition-colors",
        withLabel ? "border px-2.5 py-1.5" : "p-1.5 sm:px-2",
        on ? "border-warning/40 bg-warning-bg text-warning-text" : "border-line text-muted hover:bg-subtle hover:text-fg",
        className,
      )}
    >
      <Sun size={16} className={cx(on && "fill-current")} />
      {withLabel ? (
        on ? (
          "Nella mia giornata"
        ) : (
          "La mia giornata"
        )
      ) : (
        // Senza scritta il sole da solo non si capisce: «Oggi» accanto, tranne sul telefono (la scheda «Giornata» in basso ha lo stesso sole).
        <span className="hidden sm:inline">Oggi</span>
      )}
    </button>
  );
}
