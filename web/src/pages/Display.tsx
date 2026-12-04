// Schermo in ufficio: pagina senza interazione da tenere accesa su un televisore.
//
// Mostra a rotazione la settimana del team, i lavori di oggi/scaduti/bloccati e le prossime scadenze.
// Le dimensioni sono in `em` e la dimensione del testo dipende dalla finestra, quindi la stessa pagina
// si legge da lontano sia a 1920×1080 sia a 3840×2160. Se una vista non entra in uno schermo viene
// divisa in più schermate, che ruotano con le altre (niente scorrimento).

import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import type { Task, User, WorkItem } from "../lib/api";
import { addDays, diffDays, fmtHM, fmtShort, fmtWeekdayShort, isoWeek, isWeekend, parseDate, startOfWeek, toISO } from "../lib/dates";
import { useDisplayScreen, useItems, useLookups, useSettings, useTasks } from "../lib/hooks";
import { STATUS_LABEL, involves, initials } from "../lib/labels";
import { leaveDisplay, useSyncStatus } from "../lib/local/sync";
import { useNavigate } from "react-router";
import { parseDisplayConfig, type DisplayConfig, type TodayColumn } from "../lib/displayConfig";
import { dueKey, isOverdue } from "../lib/workload";

// ------------------------------------------------------------------ impostazioni

// Pagine, durate, persone, tema e tutto il resto arrivano dalla configurazione centrale
// (Impostazioni → Schermi in ufficio, lib/displayConfig.ts).

/** Dati più vecchi di così: avviso ben visibile. */
const STALE_MS = 5 * 60_000;
/** Ogni quanto si controlla se sulla VPS c'è una versione nuova. */
const VERSION_CHECK_MS = 5 * 60_000;

/** Anteprima dalle impostazioni: `/schermo?config=<JSON>` mostra una configurazione non ancora salvata. */
function previewConfig(): unknown {
  const raw = new URLSearchParams(location.search).get("config");
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ colori (contrasto alto, tema scuro o chiaro)

const DARK = {
  light: false,
  bg: "#0b1120",
  panel: "#111a2e",
  panel2: "#16223b",
  line: "#22304d",
  fg: "#f1f5f9",
  muted: "#94a3b8",
  accent: "#60a5fa",
  today: "rgba(96,165,250,0.10)",
  past: "rgba(0,0,0,0.18)",
  danger: "#f87171",
  warning: "#fbbf24",
  success: "#4ade80",
};
const LIGHT: typeof DARK = {
  light: true,
  bg: "#eef2f7",
  panel: "#ffffff",
  panel2: "#f1f5f9",
  line: "#d5dde8",
  fg: "#0f172a",
  muted: "#526079",
  accent: "#2563eb",
  today: "rgba(37,99,235,0.08)",
  past: "rgba(15,23,42,0.04)",
  danger: "#dc2626",
  warning: "#b45309",
  success: "#16a34a",
};
/** Tavolozza attuale: la sceglie `Display` a ogni disegno secondo la configurazione. */
let C = DARK;

/** Stile di una barra: sfondo, bordo sinistro e testo. */
function barStyle(i: WorkItem | null, overdue: boolean): CSSProperties {
  if (!i)
    return C.light
      ? { background: "#e2e8f0", borderLeft: "0.3em solid #64748b", color: C.fg }
      : { background: "#1e293b", borderLeft: "0.3em solid #64748b", color: C.fg };
  if (overdue) return { background: "#991b1b", borderLeft: `0.3em solid #fca5a5`, color: "#fff" };
  switch (i.status) {
    case "in_progress":
      return { background: "#1d4ed8", borderLeft: `0.3em solid #93c5fd`, color: "#fff" };
    case "waiting":
      return { background: "#78350f", borderLeft: `0.3em solid ${C.warning}`, color: "#fff" };
    case "blocked":
      return { background: "#7f1d1d", borderLeft: `0.3em solid ${C.danger}`, color: "#fff" };
    default:
      return C.light
        ? { background: "#dbeafe", borderLeft: `0.3em solid ${C.accent}`, color: "#1e3a8a" }
        : { background: "#1e3a5f", borderLeft: `0.3em solid ${C.accent}`, color: C.fg };
  }
}

const statusDot = (s: WorkItem["status"]): string | undefined =>
  ({ planned: C.accent, in_progress: "#3b82f6", waiting: C.warning, blocked: C.danger })[s as "planned"];

// ------------------------------------------------------------------ hook

/** Ora attuale, aggiornata ogni 15 secondi: fa avanzare «oggi», gli scaduti e l'orologio senza nuovi dati. */
function useNow() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

/** Dimensione della finestra: da qui la dimensione del testo e quante righe entrano. */
function useViewport() {
  const [v, setV] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));
  useEffect(() => {
    const on = () => setV({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return v;
}

/** Schermo sempre acceso, versione nuova caricata da sola, ricarica notturna. */
function useKiosk(now: Date, reload: string) {
  // «Ricarica tutti gli schermi» dalle impostazioni: il numero cambia e lo schermo si ricarica.
  const [firstReload] = useState(reload);
  useEffect(() => {
    if (reload !== firstReload) location.reload();
  }, [reload, firstReload]);

  // Wake Lock: il PC non spegne lo schermo (va richiesto di nuovo quando la pagina torna visibile).
  useEffect(() => {
    type Sentinel = { release: () => Promise<void> };
    const wl = (navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<Sentinel> } }).wakeLock;
    if (!wl) return;
    let lock: Sentinel | null = null;
    const take = () => {
      if (document.visibilityState === "visible")
        wl.request("screen")
          .then((l) => (lock = l))
          .catch(() => {});
    };
    take();
    document.addEventListener("visibilitychange", take);
    return () => {
      document.removeEventListener("visibilitychange", take);
      void lock?.release().catch(() => {});
    };
  }, []);

  // Versione nuova sulla VPS: si confronta il file index-*.js servito con quello caricato.
  useEffect(() => {
    if (import.meta.env.DEV) return;
    const current = document.querySelector<HTMLScriptElement>('script[src*="/assets/index-"]')?.getAttribute("src");
    if (!current) return;
    const check = async () => {
      try {
        const res = await fetch(`/?versione=${Date.now()}`, { cache: "no-store" });
        if (!res.ok) return;
        const served = (await res.text()).match(/\/assets\/index-[^"']+\.js/)?.[0];
        if (served && served !== current) location.reload();
      } catch {
        /* offline: si riprova più tardi */
      }
    };
    const t = setInterval(() => void check(), VERSION_CHECK_MS);
    return () => clearInterval(t);
  }, []);

  // Ricarica una volta a notte (alle 4) per ripartire pulita dopo giorni di funzionamento.
  const [loadedAt] = useState(() => Date.now());
  useEffect(() => {
    if (now.getHours() === 4 && Date.now() - loadedAt > 2 * 3_600_000 && navigator.onLine) location.reload();
  }, [now, loadedAt]);
}

// ------------------------------------------------------------------ pagina

interface Screen {
  key: string;
  title: string;
  subtitle?: string;
  body: ReactNode;
  /** Durata in rotazione (secondi), dalla pagina a cui appartiene. */
  seconds?: number;
}

export function Display() {
  const now = useNow();
  const vp = useViewport();
  const sync = useSyncStatus();
  const navigate = useNavigate();
  const [exitBar, setExitBar] = useState(false);
  // La barra per uscire sparisce da sola: lo schermo torna pulito.
  useEffect(() => {
    if (!exitBar) return;
    const t = setTimeout(() => setExitBar(false), 10_000);
    return () => clearTimeout(t);
  }, [exitBar]);
  const L = useLookups();
  const settings = useSettings().data;
  const items = useItems("active").data;
  const tasks = useTasks().data ?? [];
  const screen = useDisplayScreen().data ?? null;
  const preview = useMemo(previewConfig, []);
  // Configurazione propria dello schermo se c'è, altrimenti quella predefinita del workspace.
  const shared = useMemo(() => parseDisplayConfig(settings?.display_config), [settings?.display_config]);
  const cfg = useMemo(() => {
    const own = preview ?? screen?.config;
    const c = own ? parseDisplayConfig(own) : shared;
    // L'avviso predefinito vale anche per gli schermi personalizzati che non ne hanno uno proprio.
    return c.message ? c : { ...c, message: shared.message };
  }, [preview, screen?.config, shared]);
  C = cfg.look.theme === "light" ? LIGHT : DARK;
  // Ricarica: «tutti gli schermi» (configurazione predefinita) oppure solo questo schermo.
  useKiosk(now, `${shared.reload}:${screen?.reload ?? 0}`);

  // Testo base: ~20px a 1920×1080, ~40px a 3840×2160, mai troppo piccolo; la configurazione lo scala.
  const font = Math.max(10, Math.min(vp.w * 0.0105, vp.h * 0.0188) * (cfg.look.scale / 100));
  // Spazio utile in em sotto intestazione e piè di pagina.
  const bodyEm = vp.h / font - 7.2 - (cfg.message ? 2.4 : 0);
  const today = toISO(now);

  const screens: Screen[] = useMemo(() => {
    if (!items) return [];
    const ctx: Ctx = { items, tasks, L, today, now, bodyEm, widthEm: vp.w / font, cfg };
    return cfg.pages
      .filter((p) => p.on)
      .flatMap((p) =>
        (p.key === "settimana" ? weekScreens(ctx) : p.key === "oggi" ? todayScreens(ctx) : upcomingScreens(ctx)).map((sc) => ({
          ...sc,
          seconds: p.seconds,
        })),
      );
    // `now` cambia ogni 15 s: basta `today` più l'ora, ricalcolata comunque a ogni render della rotazione.
  }, [items, tasks, L, today, now, bodyEm, vp.w, font, cfg]);

  // Rotazione: ogni schermata resta per la durata della sua pagina.
  const [idx, setIdx] = useState(0);
  const cur = screens.length ? screens[idx % screens.length] : null;
  const seconds = cur?.seconds ?? 30;
  useEffect(() => {
    const t = setTimeout(() => setIdx((i) => i + 1), seconds * 1000);
    return () => clearTimeout(t);
  }, [idx, seconds]);

  // Mai la barra di scorrimento o il cursore su uno schermo che nessuno tocca.
  useEffect(() => {
    const prev = document.body.style.cssText;
    document.body.style.cssText = `overflow:hidden;cursor:none;background:${(cfg.look.theme === "light" ? LIGHT : DARK).bg}`;
    document.title = "EasyFlow · schermo";
    return () => {
      document.body.style.cssText = prev;
      document.title = "EasyFlow";
    };
  }, [cfg.look.theme]);

  const age = sync.syncedAt ? Date.now() - new Date(sync.syncedAt).getTime() : Infinity;
  const stale = age > STALE_MS;

  return (
    <div
      className="flex h-screen w-screen flex-col overflow-hidden select-none"
      style={{ fontSize: font, lineHeight: 1.3, background: C.bg, color: C.fg, padding: "0.9em 1.2em 0.6em" }}
      onDoubleClick={() => setExitBar(true)}
    >
      {/* Intestazione */}
      <header className="flex items-center gap-[1.2em]" style={{ height: "3.6em" }}>
        <div
          className="flex shrink-0 items-center justify-center rounded-[0.35em] font-bold"
          style={{ width: "2.4em", height: "2.4em", background: "#2563eb", fontSize: "1em" }}
        >
          TF
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold" style={{ fontSize: "1.9em", lineHeight: 1.1, letterSpacing: "-0.02em" }}>
            {cur?.title ?? "EasyFlow"}
          </div>
          <div className="truncate" style={{ color: C.muted, fontSize: "1em", marginTop: "0.2em" }}>
            {[settings?.team_name, cur?.subtitle].filter(Boolean).join(" · ")}
          </div>
        </div>
        <div className="text-right" style={{ display: cfg.look.clock ? undefined : "none" }}>
          <div className="font-semibold tabular-nums" style={{ fontSize: "2.4em", lineHeight: 1 }}>
            {now.toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" })}
          </div>
          <div className="first-letter:uppercase" style={{ color: C.muted, fontSize: "1em", marginTop: "0.25em" }}>
            {now.toLocaleDateString("it-IT", { weekday: "long", day: "numeric", month: "long" })}
          </div>
        </div>
      </header>

      {cfg.message && (
        <div
          className="mt-[0.5em] truncate rounded-[0.3em] px-[0.8em] font-semibold"
          style={{
            background: C.light ? "#fef3c7" : "#3a2604",
            color: C.light ? "#92400e" : "#fcd34d",
            fontSize: "1.3em",
            lineHeight: "1.6em",
          }}
        >
          {cfg.message}
        </div>
      )}

      {stale && (
        <div
          className="mt-[0.4em] rounded-[0.3em] px-[0.8em] py-[0.3em] font-semibold"
          style={{ background: "#7f1d1d", color: "#fff", fontSize: "1.1em" }}
        >
          {sync.syncedAt
            ? `Dati non aggiornati dalle ${new Date(sync.syncedAt).toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" })}: controllare la rete del PC dello schermo.`
            : "In attesa dei dati dal server…"}
        </div>
      )}

      {/* Contenuto */}
      <main className="relative mt-[0.8em] min-h-0 flex-1">
        {!items ? (
          <Centered>Caricamento…</Centered>
        ) : cur ? (
          <div key={cur.key} className="h-full" style={{ animation: "ef-wall-in 0.5s ease-out" }}>
            {cur.body}
          </div>
        ) : (
          <Centered>Nessuna pagina da mostrare.</Centered>
        )}
      </main>

      {/* Piè di pagina: schermate e avanzamento della rotazione */}
      <footer className="flex items-center gap-[1em]" style={{ height: "1.6em", color: C.muted, fontSize: "0.85em" }}>
        <div className="flex gap-[0.4em]">
          {screens.map((s, i) => (
            <span
              key={s.key}
              className="rounded-full"
              style={{ width: "0.6em", height: "0.6em", background: i === idx % screens.length ? C.accent : C.line }}
            />
          ))}
        </div>
        <div className="relative h-[0.25em] flex-1 overflow-hidden rounded-full" style={{ background: C.line }}>
          {screens.length > 1 && (
            <div
              key={idx}
              className="absolute inset-y-0 left-0 rounded-full"
              style={{ background: C.accent, animation: `ef-wall-progress ${seconds}s linear forwards` }}
            />
          )}
        </div>
        <span className="flex items-center gap-[0.4em]">
          <span className="rounded-full" style={{ width: "0.55em", height: "0.55em", background: stale ? C.danger : C.success }} />
          {sync.syncedAt
            ? `aggiornato ${new Date(sync.syncedAt).toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" })}`
            : "non sincronizzato"}
        </span>
      </footer>
      {exitBar && (
        <div
          className="fixed inset-x-0 bottom-0 flex flex-wrap items-center justify-center gap-[0.8em] p-[0.8em]"
          style={{
            background: C.light ? "rgba(255,255,255,0.97)" : "rgba(11,17,32,0.95)",
            borderTop: `1px solid ${C.line}`,
            cursor: "default",
            fontSize: "1em",
          }}
        >
          <span style={{ color: C.muted }}>
            {sync.display ? "Questo dispositivo è collegato come schermo in ufficio." : "Anteprima della pagina schermo."}
          </span>
          {sync.display ? (
            <button
              onClick={async () => {
                await leaveDisplay();
                navigate("/");
              }}
              className="rounded-[0.3em] font-semibold"
              style={{ padding: "0.4em 1em", background: "#b91c1c", color: "#fff", cursor: "pointer" }}
            >
              Scollega questo dispositivo
            </button>
          ) : (
            <button
              onClick={() => navigate("/")}
              className="rounded-[0.3em] font-semibold"
              style={{ padding: "0.4em 1em", background: "#2563eb", color: "#fff", cursor: "pointer" }}
            >
              Torna a EasyFlow
            </button>
          )}
          <button onClick={() => setExitBar(false)} style={{ padding: "0.4em 1em", color: C.muted, cursor: "pointer" }}>
            Annulla
          </button>
        </div>
      )}
      <style>{`
        @keyframes ef-wall-progress { from { width: 0 } to { width: 100% } }
        @keyframes ef-wall-in { from { opacity: 0 } to { opacity: 1 } }
      `}</style>
    </div>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-full items-center justify-center" style={{ color: C.muted, fontSize: "1.6em" }}>
      {children}
    </div>
  );
}

/** Schermata mostrata quando lo schermo non ha (più) un accesso valido. */
export function DisplayNotConnected({ revoked }: { revoked?: boolean }) {
  const navigate = useNavigate();
  const vp = useViewport();
  const font = Math.max(14, Math.min(vp.w * 0.0105, vp.h * 0.0188));
  return (
    <div
      className="flex h-screen w-screen items-center justify-center text-center"
      style={{ background: DARK.bg, color: DARK.fg, fontSize: font, lineHeight: 1.3 }}
    >
      <div style={{ maxWidth: "36em" }}>
        <div className="font-semibold" style={{ fontSize: "2em" }}>
          {revoked ? "Questo schermo è stato scollegato" : "Questo schermo non è collegato a EasyFlow"}
        </div>
        <p style={{ color: DARK.muted, fontSize: "1.2em", marginTop: "0.8em", lineHeight: 1.5 }}>
          Un amministratore può creare il collegamento in EasyFlow da Impostazioni → Schermi in ufficio e aprirlo su questo PC.
        </p>
        <button
          onClick={() => navigate("/")}
          className="rounded-[0.3em] font-semibold"
          style={{ marginTop: "1.6em", padding: "0.5em 1.1em", background: "#2563eb", color: "#fff", fontSize: "1em", cursor: "pointer" }}
        >
          Accedi con il tuo utente
        </button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ dati comuni

interface Ctx {
  items: WorkItem[];
  tasks: Task[];
  L: ReturnType<typeof useLookups>;
  today: string;
  now: Date;
  /** Altezza utile in em. */
  bodyEm: number;
  /** Larghezza della finestra in em. */
  widthEm: number;
  cfg: DisplayConfig;
}

function ownerName(L: Ctx["L"], id: number | null) {
  return L.user(id)?.name ?? "Non assegnato";
}

function context(L: Ctx["L"], i: WorkItem) {
  return [L.project(i.project_id)?.name, L.customer(i.customer_id)?.name].filter(Boolean).join(" · ");
}

/** "3 giorni fa", "ieri", "alle 15:00" (oggi con l'ora già passata). */
function overdueText(i: WorkItem, today: string) {
  const d = diffDays(today, i.due_date!);
  if (d <= 0) return i.due_time ? `alle ${fmtHM(i.due_time)}` : "oggi";
  if (d === 1) return "da ieri";
  return `da ${d} giorni`;
}

function chunk<T>(list: T[], size: number): T[][] {
  const n = Math.max(1, size);
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n));
  return out.length ? out : [[]];
}

function pageTitle(title: string, i: number, n: number) {
  return n > 1 ? `${title} (${i + 1}/${n})` : title;
}

function Initials({ user, size = 1.9 }: { user?: User | null; size?: number }) {
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center rounded-full font-semibold"
      style={{ width: `${size}em`, height: `${size}em`, background: user ? "#1e40af" : C.line, color: "#dbeafe", fontSize: "0.9em" }}
    >
      {user ? initials(user.name) : "?"}
    </span>
  );
}

// ------------------------------------------------------------------ 1. settimana per persona

const LANE = 2.25; // altezza di una barra + spazio, in em
const ROW_PAD = 0.7;
const NAME_COL = 12; // em

interface WeekBar {
  key: string;
  from: number; // indice del giorno
  to: number;
  item: WorkItem | null;
  overdue: boolean;
  title: string;
  meta: string;
}

interface PersonRow {
  key: string;
  user: User | null;
  label: string;
  sub: string;
  lanes: WeekBar[][];
}

function weekScreens(ctx: Ctx): Screen[] {
  const { items, tasks, L, today } = ctx;
  const mon = startOfWeek(today);
  const sun = addDays(mon, 6);
  const scheduled = items.filter((i) => i.status !== "inbox" && (i.start_date || i.due_date));

  /** Inizio e fine sul calendario (gli scaduti arrivano fino a oggi). */
  const span = (i: WorkItem) => {
    const s = i.start_date ?? i.due_date!;
    const e = i.due_date ?? i.start_date!;
    const late = isOverdue(i, today);
    return { s, e: late ? today : e, late };
  };
  const inWeek = scheduled.filter((i) => {
    const { s, e } = span(i);
    return s <= sun && e >= mon;
  });
  const wc = ctx.cfg.week;
  const weekTasks = wc.tasks ? tasks.filter((t) => !t.done && t.start_date && t.assignee_id) : [];
  const taskEnd = (t: Task) => addDays(t.start_date!, Math.max(0, (t.duration_days ?? 1) - 1));
  const itemById = new Map(items.map((i) => [i.id, i]));

  // Sabato e domenica solo se qualcosa inizia o scade nel fine settimana.
  const weekendUsed = inWeek.some((i) => [i.start_date, i.due_date].some((d) => d && d >= mon && d <= sun && isWeekend(d)));
  const nDays = wc.days === "7" ? 7 : wc.days === "5" ? 5 : weekendUsed ? 7 : 5;
  const lastDay = addDays(mon, nDays - 1);
  const days = Array.from({ length: nDays }, (_, k) => addDays(mon, k));
  const idxOf = (d: string) => Math.min(nDays - 1, Math.max(0, diffDays(d, mon)));

  const timeMeta = (i: WorkItem) => {
    const parts: string[] = [];
    if (i.start_date && i.start_time && i.start_date >= mon && i.start_date <= lastDay) parts.push(fmtHM(i.start_time));
    if (i.due_date && i.due_time && i.due_date >= mon && i.due_date <= lastDay) parts.push(`entro ${fmtHM(i.due_time)}`);
    return parts.join(" · ");
  };

  const barOf = (i: WorkItem, who: number | null): WeekBar | null => {
    const { s, e, late } = span(i);
    if (s > lastDay) return null;
    const meta = [
      late ? `scaduto ${overdueText(i, today)}` : timeMeta(i),
      i.status === "blocked" || i.status === "waiting" ? STATUS_LABEL[i.status] : "",
      who !== null && i.owner_id !== who ? `resp. ${L.user(i.owner_id)?.name.split(" ")[0] ?? "nessuno"}` : "",
    ]
      .filter(Boolean)
      .join(" · ");
    return { key: `i${i.id}-${who}`, from: idxOf(s), to: idxOf(e), item: i, overdue: late, title: i.title, meta };
  };

  /** Barre impilate su più righe senza sovrapposizioni. */
  const pack = (bars: WeekBar[]) => {
    const lanes: WeekBar[][] = [];
    const sorted = [...bars].sort((a, b) => a.from - b.from || b.to - b.from - (a.to - a.from));
    for (const b of sorted) {
      const lane = lanes.find((l) => l[l.length - 1].to < b.from);
      if (lane) lane.push(b);
      else lanes.push([b]);
    }
    return lanes;
  };

  const people = wc.people.length ? L.activeUsers.filter((u) => wc.people.includes(u.id)) : L.activeUsers;
  const rows: PersonRow[] = people.map((u) => {
    const mine = inWeek.filter((i) => involves(i, u.id));
    const bars = mine.map((i) => barOf(i, u.id)).filter((b): b is WeekBar => !!b);
    // Attività del Gantt assegnate a questa persona su lavori di altri.
    for (const t of weekTasks) {
      const it = itemById.get(t.work_item_id);
      if (t.assignee_id !== u.id || !it || involves(it, u.id)) continue;
      const end = taskEnd(t);
      if (t.start_date! > lastDay || end < mon) continue;
      bars.push({
        key: `t${t.id}`,
        from: idxOf(t.start_date!),
        to: idxOf(end),
        item: null,
        overdue: false,
        title: `↳ ${t.title}`,
        meta: `attività di «${it.title}»`,
      });
    }
    const late = mine.filter((i) => isOverdue(i, today)).length;
    return {
      key: `u${u.id}`,
      user: u,
      label: u.name,
      sub: [mine.length ? `${mine.length} lavori` : "libero", late ? `${late} scaduti` : ""].filter(Boolean).join(" · "),
      lanes: pack(bars),
    };
  });
  const free = wc.unassigned ? inWeek.filter((i) => !i.owner_id) : [];
  if (free.length) {
    rows.push({
      key: "none",
      user: null,
      label: "Non assegnati",
      sub: `${free.length} lavori`,
      lanes: pack(free.map((i) => barOf(i, null)).filter((b): b is WeekBar => !!b)),
    });
  }

  // Suddivisione in schermate: una persona non viene mai spezzata; se da sola non entra, si tagliano le righe in più.
  const avail = ctx.bodyEm - 2.6; // meno l'intestazione dei giorni
  const maxLanes = Math.max(1, Math.floor((avail - ROW_PAD) / LANE));
  const heightOf = (r: PersonRow) => Math.max(1, Math.min(r.lanes.length, maxLanes)) * LANE + ROW_PAD;
  const pages: PersonRow[][] = [];
  let cur: PersonRow[] = [];
  let used = 0;
  for (const r of rows) {
    const h = heightOf(r);
    if (cur.length && used + h > avail) {
      pages.push(cur);
      cur = [];
      used = 0;
    }
    cur.push(r);
    used += h;
  }
  if (cur.length || !pages.length) pages.push(cur);

  const subtitle = `${fmtShort(mon)} – ${fmtShort(lastDay)} · settimana ${isoWeek(mon)}`;
  return pages.map((p, k) => ({
    key: `settimana-${k}`,
    title: pageTitle("Settimana del team", k, pages.length),
    subtitle,
    body: <WeekGrid days={days} rows={p} maxLanes={maxLanes} today={today} now={ctx.now} hours={[wc.dayStart, wc.dayEnd]} />,
  }));
}

function WeekGrid({
  days,
  rows,
  maxLanes,
  today,
  now,
  hours,
}: {
  days: string[];
  rows: PersonRow[];
  maxLanes: number;
  today: string;
  now: Date;
  hours: [number, number];
}) {
  const n = days.length;
  const todayIdx = days.indexOf(today);
  // Linea di «adesso» dentro la colonna di oggi, sulla giornata lavorativa scelta nelle impostazioni.
  const hour = now.getHours() + now.getMinutes() / 60;
  const dayFrac = Math.min(1, Math.max(0, (hour - hours[0]) / (hours[1] - hours[0])));
  const cols = `${NAME_COL}em repeat(${n}, minmax(0, 1fr))`;

  return (
    <div className="flex h-full flex-col overflow-hidden rounded-[0.4em]" style={{ background: C.panel, border: `1px solid ${C.line}` }}>
      <div className="grid shrink-0" style={{ gridTemplateColumns: cols, height: "2.6em", borderBottom: `1px solid ${C.line}` }}>
        <div />
        {days.map((d) => {
          const isToday = d === today;
          return (
            <div
              key={d}
              className="flex items-center justify-center gap-[0.4em] font-semibold"
              style={{
                borderLeft: `1px solid ${C.line}`,
                background: isToday ? (C.light ? "#2563eb" : "#1d4ed8") : undefined,
                color: isToday ? "#fff" : d < today ? C.muted : C.fg,
                fontSize: "1.1em",
              }}
            >
              <span className="capitalize">{fmtWeekdayShort(d)}</span>
              <span style={{ fontWeight: 400 }}>{parseDate(d).getDate()}</span>
            </div>
          );
        })}
      </div>
      <div className="relative min-h-0 flex-1">
        {/* Colonne dei giorni sullo sfondo */}
        <div className="pointer-events-none absolute inset-0 grid" style={{ gridTemplateColumns: cols }}>
          <div />
          {days.map((d) => (
            <div
              key={d}
              className="relative"
              style={{ borderLeft: `1px solid ${C.line}`, background: d === today ? C.today : d < today ? C.past : undefined }}
            >
              {d === today && todayIdx >= 0 && (
                <div
                  className="absolute inset-y-0"
                  style={{ left: `${dayFrac * 100}%`, width: "0.15em", background: C.danger, opacity: 0.85 }}
                />
              )}
            </div>
          ))}
        </div>
        {rows.map((r) => {
          const shown = r.lanes.slice(0, maxLanes);
          const hidden = r.lanes.slice(maxLanes).reduce((s, l) => s + l.length, 0);
          const h = Math.max(1, shown.length) * LANE + ROW_PAD;
          return (
            <div
              key={r.key}
              className="relative grid"
              style={{ gridTemplateColumns: cols, height: `${h}em`, borderBottom: `1px solid ${C.line}` }}
            >
              <div className="flex min-w-0 items-center gap-[0.6em] px-[0.7em]">
                <Initials user={r.user} />
                <div className="min-w-0">
                  <div className="truncate font-semibold" style={{ fontSize: "1.1em" }}>
                    {r.label}
                  </div>
                  <div className="truncate" style={{ color: C.muted, fontSize: "0.85em" }}>
                    {r.sub}
                    {hidden > 0 && ` · +${hidden} non mostrati`}
                  </div>
                </div>
              </div>
              <div className="relative" style={{ gridColumn: `2 / span ${n}` }}>
                {shown.length === 0 && (
                  <div className="flex h-full items-center pl-[0.8em]" style={{ color: C.muted, fontSize: "0.95em" }}>
                    Nessun lavoro in settimana
                  </div>
                )}
                {shown.map((lane, li) =>
                  lane.map((b) => (
                    <div
                      key={b.key}
                      className="absolute flex items-center overflow-hidden rounded-[0.3em] px-[0.5em]"
                      style={{
                        ...barStyle(b.item, b.overdue),
                        left: `calc(${(b.from / n) * 100}% + 0.2em)`,
                        width: `calc(${((b.to - b.from + 1) / n) * 100}% - 0.4em)`,
                        top: `${ROW_PAD / 2 + li * LANE}em`,
                        height: `${LANE - 0.3}em`,
                      }}
                    >
                      <span className="min-w-0 truncate">
                        <span className="font-semibold">{b.title}</span>
                        {b.meta && <span style={{ opacity: 0.8, fontSize: "0.85em" }}> · {b.meta}</span>}
                      </span>
                    </div>
                  )),
                )}
              </div>
            </div>
          );
        })}
      </div>
      <Legend />
    </div>
  );
}

function Legend() {
  const sw = (style: CSSProperties, label: string) => (
    <span className="flex items-center gap-[0.4em]">
      <span className="inline-block rounded-[0.15em]" style={{ ...style, width: "1.4em", height: "0.8em" }} />
      {label}
    </span>
  );
  const fake = (status: WorkItem["status"]) => barStyle({ status } as WorkItem, false);
  return (
    <div
      className="flex shrink-0 flex-wrap items-center gap-[1.4em] px-[0.8em]"
      style={{ height: "2em", color: C.muted, fontSize: "0.85em", borderTop: `1px solid ${C.line}` }}
    >
      {sw(fake("planned"), "Pianificato")}
      {sw(fake("in_progress"), "In corso")}
      {sw(fake("waiting"), "In attesa")}
      {sw(fake("blocked"), "Bloccato")}
      {sw(barStyle({ status: "planned" } as WorkItem, true), "Scaduto")}
      {sw(barStyle(null, false), "Attività su lavori di altri")}
      <span className="flex items-center gap-[0.4em]">
        <span className="inline-block" style={{ width: "0.15em", height: "1em", background: C.danger }} /> Adesso
      </span>
    </div>
  );
}

// ------------------------------------------------------------------ 2. oggi, scaduti, bloccati

const LIST_ROW = 4.4; // em: titolo su due righe + riga con persona e progetto

function todayScreens(ctx: Ctx): Screen[] {
  const { items, L, today } = ctx;
  const working = items.filter((i) => i.status !== "inbox");
  const dueToday = working.filter((i) => i.due_date === today && !isOverdue(i, today)).sort((a, b) => dueKey(a).localeCompare(dueKey(b)));
  const overdue = working.filter((i) => isOverdue(i, today)).sort((a, b) => dueKey(a).localeCompare(dueKey(b)));
  const stuck = working
    .filter((i) => i.status === "blocked" || i.status === "waiting")
    .sort((a, b) => (a.status === b.status ? dueKey(a).localeCompare(dueKey(b)) : a.status === "blocked" ? -1 : 1));
  // In corso oggi: iniziati e non ancora in scadenza oggi (per dare un'idea di cosa si sta facendo).
  const ongoing = working
    .filter(
      (i) => i.status === "in_progress" && (i.start_date ?? i.due_date ?? "9999") <= today && !isOverdue(i, today) && i.due_date !== today,
    )
    .sort((a, b) => dueKey(a).localeCompare(dueKey(b)));

  const capacity = Math.max(1, Math.floor((ctx.bodyEm - 3.2) / LIST_ROW));
  const all: Record<TodayColumn, { title: string; tone: string; list: WorkItem[]; empty: string; lead: (i: WorkItem) => ReactNode }> = {
    due: {
      title: "Scadono oggi",
      tone: C.accent,
      list: dueToday,
      empty: "Nessuna scadenza oggi",
      lead: (i) => (i.due_time ? fmtHM(i.due_time) : "in giornata"),
    },
    progress: {
      title: "In corso",
      tone: "#3b82f6",
      list: ongoing,
      empty: "Nessun lavoro in corso",
      lead: (i) => (i.due_date ? `entro ${fmtShort(i.due_date)}` : "senza scadenza"),
    },
    overdue: { title: "Scaduti", tone: C.danger, list: overdue, empty: "Nessun lavoro scaduto", lead: (i) => overdueText(i, today) },
    stuck: {
      title: "Bloccati e in attesa",
      tone: C.warning,
      list: stuck,
      empty: "Nessun lavoro fermo",
      lead: (i) => STATUS_LABEL[i.status],
    },
  };
  const columns = ctx.cfg.today.columns.map((c) => all[c]);

  return [
    {
      key: "oggi",
      title: "Oggi",
      subtitle: `${dueToday.length} in scadenza · ${overdue.length} scaduti · ${stuck.length} bloccati o in attesa`,
      body: (
        <div className="grid h-full gap-[0.9em]" style={{ gridTemplateColumns: `repeat(${columns.length}, minmax(0, 1fr))` }}>
          {columns.map((c) => {
            const shown = c.list.slice(0, capacity);
            const more = c.list.length - shown.length;
            return (
              <section
                key={c.title}
                className="flex min-h-0 flex-col overflow-hidden rounded-[0.4em]"
                style={{ background: C.panel, border: `1px solid ${C.line}` }}
              >
                <div
                  className="flex shrink-0 items-center justify-between px-[0.9em]"
                  style={{ height: "2.8em", borderBottom: `0.15em solid ${c.tone}` }}
                >
                  <span className="font-semibold" style={{ fontSize: "1.25em" }}>
                    {c.title}
                  </span>
                  <span
                    className="rounded-full px-[0.6em] font-bold tabular-nums"
                    style={{ background: c.list.length ? c.tone : C.line, color: c.list.length ? C.bg : C.muted, fontSize: "1.1em" }}
                  >
                    {c.list.length}
                  </span>
                </div>
                {shown.length === 0 ? (
                  <div className="flex flex-1 items-center justify-center" style={{ color: C.muted, fontSize: "1.1em" }}>
                    {c.empty}
                  </div>
                ) : (
                  <ul className="min-h-0 flex-1">
                    {shown.map((i) => (
                      <ItemLine key={i.id} item={i} lead={c.lead(i)} leadColor={c.tone} L={L} />
                    ))}
                    {more > 0 && (
                      <li className="px-[0.9em] pt-[0.5em]" style={{ color: C.muted, fontSize: "1em" }}>
                        … e altri {more}
                      </li>
                    )}
                  </ul>
                )}
              </section>
            );
          })}
        </div>
      ),
    },
  ];
}

function ItemLine({ item: i, lead, leadColor, L }: { item: WorkItem; lead: ReactNode; leadColor: string; L: Ctx["L"] }) {
  const owner = L.user(i.owner_id);
  const ctxText = context(L, i);
  const others = (i.collaborators ?? []).length;
  return (
    <li className="flex items-center gap-[0.7em] px-[0.9em]" style={{ height: `${LIST_ROW}em`, borderBottom: `1px solid ${C.line}` }}>
      <Initials user={owner} size={2.1} />
      <div className="min-w-0 flex-1">
        <div className="line-clamp-2 font-semibold" style={{ fontSize: "1.1em", lineHeight: 1.2 }}>
          {i.title}
        </div>
        <div className="truncate" style={{ color: C.muted, fontSize: "0.88em", marginTop: "0.15em" }}>
          <span style={{ color: leadColor, fontWeight: 600 }}>{lead}</span>
          {" · "}
          {ownerName(L, i.owner_id)}
          {others > 0 && ` +${others}`}
          {ctxText && ` · ${ctxText}`}
        </div>
      </div>
    </li>
  );
}

// ------------------------------------------------------------------ 3. prossime scadenze

type Entry = { kind: "day"; day: string; cont: boolean } | { kind: "item"; item: WorkItem };
const DAY_H = 2.4;
const ITEM_H = 2.5;

function upcomingScreens(ctx: Ctx): Screen[] {
  const { items, L, today } = ctx;
  const from = addDays(today, 1);
  const days = ctx.cfg.upcoming.days;
  const to = addDays(today, days);
  const list = items
    .filter((i) => i.status !== "inbox" && i.due_date && i.due_date >= from && i.due_date <= to)
    .sort((a, b) => dueKey(a).localeCompare(dueKey(b)));

  const cols = ctx.widthEm >= 85 ? 3 : 2;
  const colH = ctx.bodyEm;
  // Riempie le colonne una dopo l'altra; un giorno che continua nella colonna successiva ripete l'intestazione.
  const columns: Entry[][] = [];
  let col: Entry[] = [];
  let used = 0;
  let lastDay = "";
  const push = (e: Entry, h: number) => {
    col.push(e);
    used += h;
  };
  for (const i of list) {
    const newDay = i.due_date !== lastDay;
    const need = (newDay ? DAY_H : 0) + ITEM_H;
    if (col.length && used + need > colH) {
      columns.push(col);
      col = [];
      used = 0;
      push({ kind: "day", day: i.due_date!, cont: !newDay }, DAY_H);
    } else if (newDay) {
      push({ kind: "day", day: i.due_date!, cont: false }, DAY_H);
    }
    lastDay = i.due_date!;
    push({ kind: "item", item: i }, ITEM_H);
  }
  if (col.length) columns.push(col);

  const pages = chunk(columns, cols);
  const subtitle = `${fmtShort(from)} – ${fmtShort(to)} · ${list.length} scadenze`;
  return pages.map((p, k) => ({
    key: `scadenze-${k}`,
    title: pageTitle("Prossime scadenze", k, pages.length),
    subtitle,
    body:
      list.length === 0 ? (
        <Centered>Nessuna scadenza nei prossimi {days} giorni.</Centered>
      ) : (
        <div className="grid h-full gap-[1.2em]" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
          {p.map((c, ci) => (
            <div key={ci} className="min-w-0">
              {c.map((e) =>
                e.kind === "day" ? (
                  <DayHeader key={`d${e.day}`} day={e.day} today={today} cont={e.cont} />
                ) : (
                  <UpcomingLine key={e.item.id} item={e.item} L={L} />
                ),
              )}
            </div>
          ))}
        </div>
      ),
  }));
}

function DayHeader({ day, today, cont }: { day: string; today: string; cont: boolean }) {
  const d = diffDays(day, today);
  const label = parseDate(day).toLocaleDateString("it-IT", { weekday: "long", day: "numeric", month: "long" });
  return (
    <div
      className="flex items-end gap-[0.6em]"
      style={{ height: `${DAY_H}em`, paddingBottom: "0.3em", borderBottom: `0.12em solid ${C.accent}` }}
    >
      <span className="font-semibold first-letter:uppercase" style={{ fontSize: "1.2em" }}>
        {label}
      </span>
      <span style={{ color: C.muted, fontSize: "0.9em" }}>
        {d === 1 ? "domani" : `tra ${d} giorni`}
        {cont && " · segue"}
      </span>
    </div>
  );
}

function UpcomingLine({ item: i, L }: { item: WorkItem; L: Ctx["L"] }) {
  return (
    <div className="flex items-center gap-[0.6em]" style={{ height: `${ITEM_H}em`, borderBottom: `1px solid ${C.line}` }}>
      <span className="shrink-0 text-right font-semibold tabular-nums" style={{ width: "3.2em", color: i.due_time ? C.fg : C.muted }}>
        {i.due_time ? fmtHM(i.due_time) : "—"}
      </span>
      <span className="shrink-0 rounded-full" style={{ width: "0.6em", height: "0.6em", background: statusDot(i.status) ?? C.muted }} />
      <span className="min-w-0 flex-1 truncate" style={{ fontSize: "1.05em" }}>
        <span className="font-semibold">{i.title}</span>
      </span>
      <span className="shrink-0 truncate" style={{ color: C.muted, maxWidth: "9em", fontSize: "0.9em" }}>
        {ownerName(L, i.owner_id).split(" ")[0]}
      </span>
    </div>
  );
}
