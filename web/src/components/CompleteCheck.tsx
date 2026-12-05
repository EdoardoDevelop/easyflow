// Cerchio da spuntare per chiudere un lavoro, con «Annulla» nel messaggio di conferma.
// Al passaggio del mouse compare il segno di spunta: si capisce cosa succede prima di cliccare.

import { useState } from "react";
import { Check } from "lucide-react";
import { api, type WorkItem } from "../lib/api";
import { itemCode } from "../lib/labels";
import { nextAfterClose } from "../lib/recurrence";
import { toast } from "./toast";
import { cx } from "./ui";

export function CompleteCheck({ item, size = 20 }: { item: WorkItem; size?: number }) {
  const [busy, setBusy] = useState(false);
  const done = item.status === "done";
  const toggle = async () => {
    if (busy) return;
    setBusy(true);
    const before = item.status;
    const next = done ? "planned" : "done";
    try {
      await api.patch(`/work-items/${item.id}`, { status: next });
      if (next === "done")
        toast(`${itemCode(item.id)} completato${item.recurrence ? nextAfterClose(item) : ""}`, {
          action: {
            label: "Annulla",
            onClick: () => void api.patch(`/work-items/${item.id}`, { status: before }),
          },
        });
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { tone: "error" });
    } finally {
      setBusy(false);
    }
  };
  const label = done ? `Riapri ${item.title}` : `Segna come completato: ${item.title}`;
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={done}
      aria-label={label}
      title={done ? "Riapri" : "Segna come completato"}
      disabled={busy}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        void toggle();
      }}
      style={{ width: size, height: size }}
      className={cx(
        "group/check inline-flex shrink-0 items-center justify-center rounded-full border-[1.5px] transition-colors disabled:opacity-50",
        done ? "border-success bg-success text-white" : "border-line-strong text-transparent hover:border-success hover:text-success",
      )}
    >
      <Check size={Math.round(size * 0.65)} strokeWidth={3} />
    </button>
  );
}
