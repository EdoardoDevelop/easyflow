import { Repeat } from "lucide-react";
import { fmtDate, todayISO } from "../lib/dates";
import { describeRecurrence, nextOccurrence, normalizeRecurrence, WEEKDAY_NAMES, type Recurrence } from "../lib/recurrence";
import { cx } from "./ui";

/** Stato del campo «Ripeti» nel modulo (più semplice della regola salvata). */
export type RecurrenceDraft = {
  kind: "none" | "daily" | "workdays" | "weekly" | "monthly" | "yearly";
  interval: number;
  weekdays: number[];
  until: string;
};

const UNIT: Record<string, [string, string]> = {
  daily: ["giorno", "giorni"],
  weekly: ["settimana", "settimane"],
  monthly: ["mese", "mesi"],
  yearly: ["anno", "anni"],
};

export function draftFromRecurrence(r: Recurrence | null | undefined): RecurrenceDraft {
  if (!r) return { kind: "none", interval: 1, weekdays: [], until: "" };
  const workdays = r.freq === "weekly" && r.interval === 1 && r.weekdays.join() === "1,2,3,4,5";
  return { kind: workdays ? "workdays" : r.freq, interval: r.interval, weekdays: r.weekdays, until: r.until ?? "" };
}

/**
 * Regola da inviare al server. Il giorno del mese si ricalcola dalla data del lavoro, tranne quando
 * frequenza e data non sono cambiate (così una scadenza rinviata una volta non sposta la serie).
 */
export function recurrenceFromDraft(d: RecurrenceDraft, original: Recurrence | null | undefined, keepDay: boolean): object | null {
  if (d.kind === "none") return null;
  const until = d.until || null;
  if (d.kind === "workdays") return { freq: "weekly", interval: 1, weekdays: [1, 2, 3, 4, 5], day: null, until };
  const day = keepDay && original?.freq === d.kind ? original.day : null;
  return { freq: d.kind, interval: d.interval, weekdays: d.kind === "weekly" ? d.weekdays : [], day, until };
}

export function RecurrenceField({
  value,
  onChange,
  anchor,
  rule,
}: {
  value: RecurrenceDraft;
  onChange: (v: RecurrenceDraft) => void;
  /** Data di riferimento del lavoro (scadenza, altrimenti inizio). */
  anchor: string | null;
  /** Regola che verrà inviata, per l'anteprima. */
  rule: object | null;
}) {
  const set = (p: Partial<RecurrenceDraft>) => onChange({ ...value, ...p });
  let preview: { text: string; next: string | null } | null = null;
  let problem: string | null = null;
  if (value.kind !== "none") {
    try {
      const r = normalizeRecurrence(rule, anchor)!;
      const from = anchor!;
      preview = { text: describeRecurrence(r, Number(from.slice(5, 7))), next: nextOccurrence(from, r, todayISO()) };
    } catch (e) {
      problem = e instanceof Error ? e.message : String(e);
    }
  }
  const unit = UNIT[value.kind];
  // Senza giorni scelti vale quello della data del lavoro (come sul server): lo si mostra già selezionato.
  const anchorDay = anchor ? ((new Date(`${anchor}T12:00:00`).getDay() + 6) % 7) + 1 : null;
  const days = value.weekdays.length ? value.weekdays : anchorDay ? [anchorDay] : [];

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <select
          className="input w-full! sm:w-56!"
          aria-label="Ripeti"
          value={value.kind}
          onChange={(e) => {
            const kind = e.target.value as RecurrenceDraft["kind"];
            set({ kind, interval: kind === value.kind ? value.interval : 1 });
          }}
        >
          <option value="none">Non si ripete</option>
          <option value="daily">Ogni giorno</option>
          <option value="workdays">Giorni feriali (lun–ven)</option>
          <option value="weekly">Ogni settimana</option>
          <option value="monthly">Ogni mese</option>
          <option value="yearly">Ogni anno</option>
        </select>
        {unit && (
          <label className="flex items-center gap-1.5 whitespace-nowrap text-body-sm text-muted">
            ogni
            <input
              type="number"
              min={1}
              max={99}
              className="input w-16! px-2"
              aria-label="Intervallo di ripetizione"
              value={value.interval}
              onChange={(e) => set({ interval: Math.max(1, Math.min(99, Math.round(Number(e.target.value) || 1))) })}
            />
            {value.interval === 1 ? unit[0] : unit[1]}
          </label>
        )}
        {value.kind !== "none" && (
          <label className="flex items-center gap-1.5 whitespace-nowrap text-body-sm text-muted">
            fino al
            <input
              type="date"
              className="input w-auto!"
              aria-label="Fine della ripetizione"
              value={value.until}
              min={anchor ?? undefined}
              onChange={(e) => set({ until: e.target.value })}
            />
          </label>
        )}
      </div>
      {value.kind === "weekly" && (
        <div className="flex flex-wrap gap-1" role="group" aria-label="Giorni della settimana">
          {WEEKDAY_NAMES.map((name, i) => {
            const d = i + 1;
            const on = days.includes(d);
            return (
              <button
                key={d}
                type="button"
                aria-pressed={on}
                aria-label={name}
                title={name}
                className={cx(
                  "h-8 w-9 rounded-md border text-body-sm font-medium",
                  on ? "border-primary-solid bg-primary-solid text-white" : "border-line bg-surface text-muted hover:text-fg",
                )}
                onClick={() => set({ weekdays: on ? days.filter((x) => x !== d) : [...days, d].sort() })}
              >
                {name.slice(0, 2)}
              </button>
            );
          })}
        </div>
      )}
      {preview && (
        <p className="flex items-start gap-1.5 text-body-sm text-muted">
          <Repeat size={14} className="mt-0.5 shrink-0" />
          <span>
            {preview.text}
            {value.until && ` fino al ${fmtDate(value.until)}`}.{" "}
            {preview.next
              ? `Quando lo completi, il prossimo viene creato per il ${fmtDate(preview.next)}.`
              : "Dopo questo non ce ne saranno altri (la serie finisce)."}
          </span>
        </p>
      )}
      {problem && <p className="text-body-sm text-danger">{problem}</p>}
    </div>
  );
}
