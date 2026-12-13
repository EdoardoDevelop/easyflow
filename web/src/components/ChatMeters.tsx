// Indicatori dell'assistente con Claude Code, come in EasyIsland: l'anello del contesto sotto il campo, i limiti del
// piano (5 ore, settimana) sopra, e «N passi · Xk letti» sotto ogni risposta. Clic su anello o limiti: i dettagli.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { HIGH, ORDER, WINDOW_LABEL, contextPct, kTokens, type PlanLimits, type TurnUsage } from "../lib/ai/usage";
import { cx } from "./ui";

/** Riquadro che si apre sopra il campo (il contenitore `relative` è il campo), a sinistra o a destra; si chiude con un clic fuori o Esc. */
function Pop({ label, button, children, side }: { label: string; button: ReactNode; children: ReactNode; side: "left" | "right" }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const out = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", out);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", out);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  return (
    <div ref={box}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label={label}
        aria-expanded={open}
        title={label}
        className="flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-label-sm text-muted tabular-nums hover:bg-subtle hover:text-fg"
      >
        {button}
      </button>
      {open && (
        <div
          role="dialog"
          style={side === "left" ? { left: "0.5rem" } : { right: "0.5rem" }}
          aria-label={label}
          className="absolute bottom-full z-30 mb-2 w-72 max-w-[calc(100%-1rem)] rounded-lg border border-line bg-surface p-3 text-body-sm text-fg shadow-lg"
        >
          {children}
        </div>
      )}
    </div>
  );
}

function Bar({ pct }: { pct: number }) {
  return (
    <div className="h-1.5 overflow-hidden rounded-full bg-subtle" role="presentation">
      <div className={cx("h-full rounded-full", pct >= HIGH ? "bg-warning" : "bg-primary")} style={{ width: `${Math.max(2, pct)}%` }} />
    </div>
  );
}

const pctText = (n: number) => `${Math.round(n)}%`;

function Ring({ pct }: { pct: number }) {
  const r = 6;
  const c = 2 * Math.PI * r;
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden className="-rotate-90">
      <circle cx="8" cy="8" r={r} fill="none" stroke="currentColor" strokeOpacity={0.2} strokeWidth="2.5" />
      <circle
        cx="8"
        cy="8"
        r={r}
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeDasharray={`${(Math.max(pct, 2) / 100) * c} ${c}`}
      />
    </svg>
  );
}

/** Anello con la percentuale del contesto usato; ambra dall'80 %. */
export function ContextRing({ u, onNew }: { u: TurnUsage; onNew?: () => void }) {
  const pct = contextPct(u);
  const high = pct !== null && pct >= HIGH;
  return (
    <Pop
      label="Contesto della conversazione"
      side="left"
      button={
        <span className={cx("flex items-center gap-1", high && "text-warning-text")}>
          <Ring pct={pct ?? 0} />
          {pct !== null ? pctText(pct) : kTokens(u.context)}
        </span>
      }
    >
      <p className="font-medium">Contesto</p>
      {pct !== null ? (
        <>
          <div className="mt-2">
            <Bar pct={pct} />
          </div>
          <p className="mt-1.5 text-muted">
            Usati {kTokens(u.context)} di {kTokens(u.window)} ({pctText(pct)}), restano {kTokens(Math.max(0, u.window - u.context))}.
          </p>
        </>
      ) : (
        <p className="mt-1 text-muted">La conversazione occupa {kTokens(u.context)} token.</p>
      )}
      <p className="mt-3 font-medium">Ultima risposta</p>
      <p className="mt-1 text-muted">
        {u.steps} {u.steps === 1 ? "passo" : "passi"}: ogni passo rilegge la conversazione. Token letti {kTokens(u.read)}, scritti{" "}
        {kTokens(u.out)}.
      </p>
      {high && (
        <p className="mt-3 rounded-md bg-warning-bg px-2 py-1.5 text-warning-text">
          La conversazione è quasi piena: ogni risposta costa di più e Claude Code dovrà riassumerla. Se cambi argomento, aprine una nuova.
          {onNew && (
            <button type="button" onClick={onNew} className="mt-1 block font-medium underline">
              Nuova conversazione
            </button>
          )}
        </p>
      )}
    </Pop>
  );
}

function resetText(sec: number): string {
  const d = new Date(sec * 1000);
  const ms = d.getTime() - Date.now();
  if (ms <= 0) return "rinnovato";
  const mins = Math.ceil(ms / 60_000);
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  const left = h >= 24 ? `${Math.floor(h / 24)} g ${h % 24} h` : h > 0 ? `${h} h ${m} min` : `${m} min`;
  const when = d.toLocaleString("it-IT", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  return `si rinnova tra ${left} (${when})`;
}

const sorted = (l: PlanLimits) => Object.entries(l.windows).sort(([a], [b]) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99));

/** «5h 26% · 7g 44%», ambra dall'80 %; clic: barre e rinnovi. */
export function PlanUsage({ limits }: { limits: PlanLimits }) {
  const main = sorted(limits).filter(([k]) => k === "five_hour" || k === "seven_day");
  const shown = main.length ? main : sorted(limits).slice(0, 2);
  const high = sorted(limits).some(([, w]) => w.pct >= HIGH);
  const at = new Date(limits.at);
  return (
    <Pop
      label="Consumi del piano di Claude"
      side="right"
      button={
        <span className={cx(high && "text-warning-text")}>
          {shown.map(([k, w]) => `${WINDOW_LABEL[k]?.short ?? k} ${pctText(w.pct)}`).join(" · ")}
        </span>
      }
    >
      <p className="font-medium">Consumi del piano di Claude</p>
      <div className="mt-2 space-y-3">
        {sorted(limits).map(([k, w]) => (
          <div key={k}>
            <div className="mb-1 flex justify-between gap-2">
              <span>{WINDOW_LABEL[k]?.long ?? k.replace(/_/g, " ")}</span>
              <span className={cx("tabular-nums", w.pct >= HIGH && "text-warning-text")}>{pctText(w.pct)}</span>
            </div>
            <Bar pct={w.pct} />
            <p className="mt-1 text-label-sm text-muted">{resetText(w.resets)}</p>
          </div>
        ))}
      </div>
      <p className="mt-3 text-label-sm text-muted">
        Dall'ultima risposta di Claude Code
        {isNaN(at.getTime())
          ? ""
          : `, ${at.toLocaleString("it-IT", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`}
        .
      </p>
    </Pop>
  );
}

/** «3 passi · 120k letti» sotto una risposta di Claude Code. */
export function UsageLine({ u }: { u: TurnUsage }) {
  return (
    <p
      className="text-label-sm text-muted tabular-nums"
      title={`${u.steps} ${u.steps === 1 ? "passo" : "passi"}: ogni passo rilegge la conversazione\nToken letti ${kTokens(u.read)}, scritti ${kTokens(u.out)}`}
    >
      {u.steps} {u.steps === 1 ? "passo" : "passi"} · {kTokens(u.read)} letti
    </p>
  );
}
