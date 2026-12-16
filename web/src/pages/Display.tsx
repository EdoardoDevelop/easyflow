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
import { ACTIVE_STATUSES, PRIORITY_RANK, STATUS_LABEL, involves, initials, personColor } from "../lib/labels";
import { leaveDisplay, useSyncStatus } from "../lib/local/sync";
import { useNavigate } from "react-router";
import { ALL_GROUP_LABEL, parseDisplayConfig, type DisplayConfig, type DisplayPageKey, type TodayColumn } from "../lib/displayConfig";
import { dueKey, isOverdue } from "../lib/workload";
import { webVersionChanged } from "../lib/appUpdate";
import { Logo } from "../components/Logo";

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
  bg: "#121212",
  panel: "#1a1a1a",
  panel2: "#222222",
  line: "#2e2e2e",
  fg: "#f4f4f5",
  muted: "#a1a1aa",
  accent: "#6b9cf5",
  today: "rgba(255,255,255,0.06)",
  past: "rgba(0,0,0,0.18)",
  danger: "#e08a84",
  warning: "#e2b76c",
  success: "#8cc7a0",
};
const LIGHT: typeof DARK = {
  light: true,
  bg: "#f2f2f1",
  panel: "#ffffff",
  panel2: "#f4f4f3",
  line: "#dcdbd8",
  fg: "#18181b",
  muted: "#5f5f66",
  accent: "#2563eb",
  today: "rgba(24,24,27,0.05)",
  past: "rgba(15,23,42,0.04)",
  danger: "#b8524c",
  warning: "#9a6a22",
  success: "#4b8a64",
};
/** Tavolozza attuale: la sceglie `Display` a ogni disegno secondo la configurazione. */
let C = DARK;

/** Stile di una barra: sfondo, bordo sinistro e testo. */
function barStyle(i: WorkItem | null, overdue: boolean): CSSProperties {
  if (!i)
    return C.light
      ? { background: "#e7e6e4", borderLeft: "0.3em solid #71717a", color: C.fg }
      : { background: "#262626", borderLeft: "0.3em solid #71717a", color: C.fg };
  if (overdue) return { background: "#9a4540", borderLeft: `0.3em solid #f0b4af`, color: "#fff" };
  switch (i.status) {
    case "in_progress":
      return { background: "#1d4ed8", borderLeft: `0.3em solid #93c5fd`, color: "#fff" };
    case "waiting":
      return { background: "#6e5223", borderLeft: `0.3em solid ${C.warning}`, color: "#fff" };
    case "blocked":
      return { background: "#7a3a36", borderLeft: `0.3em solid ${C.danger}`, color: "#fff" };
    default:
      return C.light
        ? { background: "#e8effb", borderLeft: `0.3em solid ${C.accent}`, color: "#1e3a8a" }
        : { background: "#1e2638", borderLeft: `0.3em solid ${C.accent}`, color: C.fg };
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
    // Offline o in sviluppo `webVersionChanged` risponde false: si riprova al giro successivo.
    const t = setInterval(() => void webVersionChanged().then((changed) => changed && location.reload()), VERSION_CHECK_MS);
    return () => clearInterval(t);
  }, []);

  // Ricarica una volta a notte (alle 4) per ripartire pulita dopo giorni di funzionamento.
  const [loadedAt] = useState(() => Date.now());
  useEffect(() => {
    if (now.getHours() === 4 && Date.now() - loadedAt > 2 * 3_600_000 && navigator.onLine) location.reload();
  }, [now, loadedAt]);
}

// ------------------------------------------------------------------ pagina

/** Chi disegna ogni pagina della rotazione (le funzioni sono più sotto). */
const PAGE_SCREENS: Record<DisplayPageKey, (ctx: Ctx) => Screen[]> = {
  panoramica: (c) => overviewScreens(c),
  settimana: (c) => weekScreens(c),
  oggi: (c) => todayScreens(c),
  scadenze: (c) => upcomingScreens(c),
  lavori: (c) => allScreens(c),
};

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
  // Nell'anteprima dalle impostazioni la barra per tornare indietro si vede subito.
  const [exitBar, setExitBar] = useState(() => previewConfig() !== null);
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
        PAGE_SCREENS[p.key](ctx).map((sc) => ({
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
        <Logo size="2.4em" className="shrink-0" />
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
            background: C.light ? "#faf0dc" : "#2f2716",
            color: C.light ? "#74501a" : "#ecd29f",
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
          style={{ background: "#7a3a36", color: "#fff", fontSize: "1.1em" }}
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
              style={{ padding: "0.4em 1em", background: "#9a4540", color: "#fff", cursor: "pointer" }}
            >
              Scollega questo dispositivo
            </button>
          ) : (
            <button
              onClick={() => (preview ? navigate(-1) : navigate("/"))}
              className="rounded-[0.3em] font-semibold"
              style={{ padding: "0.4em 1em", background: "#2563eb", color: "#fff", cursor: "pointer" }}
            >
              {preview ? "Torna alle impostazioni" : "Torna a EasyFlow"}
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
/** L'azienda del lavoro, se c'è: va davanti al titolo, in grigio. */
function CustomerPrefix({ L, item: i }: { L: Ctx["L"]; item: WorkItem }) {
  const name = L.customer(i.customer_id)?.name;
  return name ? <span style={{ color: C.muted, fontWeight: 500 }}>{name} · </span> : null;
}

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
      style={{
        width: `${size}em`,
        height: `${size}em`,
        background: user ? personColor(user).solid : C.line,
        color: "#fff",
        fontSize: "0.9em",
      }}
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
    const cust = L.customer(i.customer_id)?.name;
    return {
      key: `i${i.id}-${who}`,
      from: idxOf(s),
      to: idxOf(e),
      item: i,
      overdue: late,
      title: cust ? `${cust} · ${i.title}` : i.title,
      meta,
    };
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
      sub: [mine.length ? `${mine.length} lavori` : "libero", late ? (late === 1 ? "1 scaduto" : `${late} scaduti`) : ""]
        .filter(Boolean)
        .join(" · "),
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
      {/* Le righe si dividono tutta l'altezza (in proporzione ai lavori di ognuno): niente spazio vuoto sotto l'ultima persona. */}
      <div className="relative flex min-h-0 flex-1 flex-col">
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
              style={{ gridTemplateColumns: cols, flex: `${h} 0 ${h}em`, borderBottom: `1px solid ${C.line}` }}
            >
              <div
                className="flex min-w-0 items-center gap-[0.6em] px-[0.7em]"
                style={{ borderLeft: `0.3em solid ${r.user ? personColor(r.user).solid : "transparent"}` }}
              >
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
                {/* Le corsie al centro della riga, che può essere più alta del necessario. */}
                <div className="absolute inset-x-0 top-1/2 -translate-y-1/2" style={{ height: `${h}em` }}>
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
        <CustomerPrefix L={L} item={i} />
        <span className="font-semibold">{i.title}</span>
      </span>
      <span className="flex shrink-0 items-center gap-[0.35em] truncate" style={{ color: C.muted, maxWidth: "9em", fontSize: "0.9em" }}>
        <OwnerDot L={L} id={i.owner_id} />
        {L.user(i.owner_id)?.name.split(" ")[0] ?? "nessuno"}
      </span>
    </div>
  );
}

/** Pallino col colore della persona responsabile (niente se non assegnato). */
function OwnerDot({ L, id }: { L: Ctx["L"]; id: number | null }) {
  const u = L.user(id);
  if (!u) return null;
  return (
    <span className="inline-block shrink-0 rounded-full" style={{ width: "0.6em", height: "0.6em", background: personColor(u).solid }} />
  );
}

// ------------------------------------------------------------------ 4. tutti i lavori da fare

/** Lavori ancora da chiudere, compresi quelli «Da fare» senza date. */
const openItems = (items: WorkItem[]) => items.filter((i) => ACTIVE_STATUSES.includes(i.status));

/** Scaduti per primi, poi per scadenza (senza scadenza in fondo), poi per priorità. */
const byUrgency = (today: string) => (a: WorkItem, b: WorkItem) =>
  Number(isOverdue(b, today)) - Number(isOverdue(a, today)) ||
  dueKey(a).localeCompare(dueKey(b)) ||
  PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];

interface Group {
  key: string;
  label: string;
  user?: User | null;
  items: WorkItem[];
}

/** Gruppi di «Tutti i lavori da fare»: ogni lavoro compare una volta sola. */
function groupItems(ctx: Ctx, list: WorkItem[]): Group[] {
  const { L } = ctx;
  const by = ctx.cfg.all.group;
  if (by === "status")
    return ACTIVE_STATUSES.map((s) => ({ key: s, label: STATUS_LABEL[s], items: list.filter((i) => i.status === s) })).filter(
      (g) => g.items.length,
    );
  const map = new Map<number, WorkItem[]>();
  const none: WorkItem[] = [];
  for (const i of list) {
    const id = by === "person" ? i.owner_id : i.customer_id;
    if (!id) none.push(i);
    else map.set(id, [...(map.get(id) ?? []), i]);
  }
  const groups: Group[] =
    by === "person"
      ? [...map].map(([id, its]) => ({ key: `u${id}`, label: L.user(id)?.name ?? "Persona rimossa", user: L.user(id) ?? null, items: its }))
      : [...map].map(([id, its]) => ({ key: `c${id}`, label: L.customer(id)?.name ?? "Cliente rimosso", items: its }));
  // Persone in ordine alfabetico, clienti dal più carico.
  groups.sort((a, b) => (by === "person" ? a.label.localeCompare(b.label, "it") : b.items.length - a.items.length));
  if (none.length) groups.push({ key: "none", label: by === "person" ? "Non assegnati" : "Senza cliente", user: null, items: none });
  return groups;
}

type AllEntry = { kind: "group"; group: Group; cont: boolean } | { kind: "item"; item: WorkItem };
const GROUP_H = 2.7;
const ALL_ROW = 2.3;

function allScreens(ctx: Ctx): Screen[] {
  const { L, today } = ctx;
  const list = openItems(ctx.items).sort(byUrgency(today));
  const groups = groupItems(ctx, list);
  const by = ctx.cfg.all.group;

  const cols = ctx.widthEm >= 120 ? 4 : ctx.widthEm >= 80 ? 3 : 2;
  const colH = ctx.bodyEm;
  // Come le prossime scadenze: le colonne si riempiono una dopo l'altra, un gruppo che continua ripete il nome.
  const columns: AllEntry[][] = [];
  let col: AllEntry[] = [];
  let used = 0;
  const legendH = 2.2;
  const colH2 = colH - legendH;
  for (const g of groups) {
    // Un gruppo che entra intero in una colonna nuova non viene spezzato.
    const whole = GROUP_H + g.items.length * ALL_ROW;
    if (col.length && used + whole > colH2 && whole <= colH2) {
      columns.push(col);
      col = [];
      used = 0;
    }
    for (let k = 0; k < g.items.length; k++) {
      const first = k === 0;
      if (col.length && used + (first ? GROUP_H : 0) + ALL_ROW > colH2) {
        columns.push(col);
        col = [{ kind: "group", group: g, cont: !first }];
        used = GROUP_H;
      } else if (first) {
        col.push({ kind: "group", group: g, cont: false });
        used += GROUP_H;
      }
      col.push({ kind: "item", item: g.items[k] });
      used += ALL_ROW;
    }
  }
  if (col.length) columns.push(col);

  const pages = chunk(columns, cols);
  const late = list.filter((i) => isOverdue(i, today)).length;
  const subtitle = [
    `${list.length} lavori aperti`,
    late ? (late === 1 ? "1 scaduto" : `${late} scaduti`) : "",
    ALL_GROUP_LABEL[by].toLowerCase(),
  ]
    .filter(Boolean)
    .join(" · ");
  return pages.map((p, k) => ({
    key: `lavori-${k}`,
    title: pageTitle("Tutti i lavori da fare", k, pages.length),
    subtitle,
    body:
      list.length === 0 ? (
        <Centered>Nessun lavoro aperto.</Centered>
      ) : (
        <div className="flex h-full flex-col">
          <div className="grid min-h-0 flex-1 gap-[1.2em]" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
            {p.map((c, ci) => (
              <div key={ci} className="min-w-0">
                {c.map((e) =>
                  e.kind === "group" ? (
                    <GroupHeader key={`g${e.group.key}`} group={e.group} cont={e.cont} today={today} person={by === "person"} />
                  ) : (
                    <AllLine
                      key={e.item.id}
                      item={e.item}
                      L={L}
                      today={today}
                      showOwner={by !== "person"}
                      showCustomer={by !== "customer"}
                    />
                  ),
                )}
              </div>
            ))}
          </div>
          <AllLegend />
        </div>
      ),
  }));
}

function GroupHeader({ group: g, cont, today, person }: { group: Group; cont: boolean; today: string; person: boolean }) {
  const late = g.items.filter((i) => isOverdue(i, today)).length;
  return (
    <div
      className="flex items-end gap-[0.5em]"
      style={{
        height: `${GROUP_H}em`,
        paddingBottom: "0.3em",
        borderBottom: `${person ? 0.2 : 0.12}em solid ${person && g.user ? personColor(g.user).solid : C.accent}`,
      }}
    >
      {person && <Initials user={g.user} size={1.6} />}
      <span className="min-w-0 truncate font-semibold" style={{ fontSize: "1.2em" }}>
        {g.label}
      </span>
      <span className="shrink-0" style={{ color: C.muted, fontSize: "0.9em" }}>
        {g.items.length}
        {late > 0 && <span style={{ color: C.danger, fontWeight: 600 }}> · {late === 1 ? "1 scaduto" : `${late} scaduti`}</span>}
        {cont && " · segue"}
      </span>
    </div>
  );
}

/** Scadenza breve: «da 3 gg», «oggi», «ven 12», «12 gen», «—». */
function dueShort(i: WorkItem, today: string): { text: string; color: string } {
  if (!i.due_date) return { text: "—", color: C.muted };
  if (isOverdue(i, today)) {
    const d = diffDays(today, i.due_date);
    return { text: d <= 0 ? "scaduto" : d === 1 ? "da ieri" : `da ${d} gg`, color: C.danger };
  }
  const d = diffDays(i.due_date, today);
  if (d === 0) return { text: i.due_time ? `oggi ${fmtHM(i.due_time)}` : "oggi", color: C.fg };
  if (d === 1) return { text: "domani", color: C.fg };
  if (d < 7) return { text: `${fmtWeekdayShort(i.due_date)} ${parseDate(i.due_date).getDate()}`, color: C.fg };
  return { text: fmtShort(i.due_date), color: C.muted };
}

function AllLine({
  item: i,
  L,
  today,
  showOwner,
  showCustomer,
}: {
  item: WorkItem;
  L: Ctx["L"];
  today: string;
  showOwner: boolean;
  /** Raggruppati per cliente l'azienda è già nel titolo del gruppo. */
  showCustomer: boolean;
}) {
  const due = dueShort(i, today);
  const prio = i.priority === "urgent" ? C.danger : i.priority === "high" ? C.warning : null;
  return (
    <div className="flex items-center gap-[0.55em]" style={{ height: `${ALL_ROW}em`, borderBottom: `1px solid ${C.line}` }}>
      <StatusMark status={i.status} />
      <span className="min-w-0 flex-1 truncate" style={{ fontSize: "1.05em" }}>
        {prio && (
          <span className="font-bold" style={{ color: prio }}>
            !{" "}
          </span>
        )}
        {showCustomer && <CustomerPrefix L={L} item={i} />}
        <span className="font-semibold">{i.title}</span>
      </span>
      {showOwner && (
        <span className="flex shrink-0 items-center gap-[0.35em] truncate" style={{ color: C.muted, maxWidth: "7em", fontSize: "0.9em" }}>
          <OwnerDot L={L} id={i.owner_id} />
          {L.user(i.owner_id)?.name.split(" ")[0] ?? "nessuno"}
        </span>
      )}
      <span className="shrink-0 text-right tabular-nums" style={{ color: due.color, fontSize: "0.9em", minWidth: "3.6em" }}>
        {due.text}
      </span>
    </div>
  );
}

/** Stato a colpo d'occhio: anelli per ciò che non è ancora iniziato, pieni per il resto. */
function StatusMark({ status }: { status: WorkItem["status"] }) {
  const ring = status === "inbox" ? C.muted : status === "planned" ? C.accent : null;
  const fill = status === "in_progress" ? "#3b82f6" : status === "waiting" ? C.warning : status === "blocked" ? C.danger : null;
  return (
    <span
      className="inline-block shrink-0 rounded-full"
      style={{ width: "0.7em", height: "0.7em", background: fill ?? "transparent", border: ring ? `0.14em solid ${ring}` : undefined }}
    />
  );
}

function AllLegend() {
  const it = (s: WorkItem["status"]) => (
    <span key={s} className="flex items-center gap-[0.4em]">
      <StatusMark status={s} />
      {STATUS_LABEL[s]}
    </span>
  );
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-[1.4em]" style={{ height: "2.2em", color: C.muted, fontSize: "0.85em" }}>
      {ACTIVE_STATUSES.map(it)}
      <span className="flex items-center gap-[0.4em]">
        <span className="font-bold" style={{ color: C.danger }}>
          !
        </span>
        urgente
      </span>
      <span className="flex items-center gap-[0.4em]">
        <span className="font-bold" style={{ color: C.warning }}>
          !
        </span>
        priorità alta
      </span>
      <span>— senza scadenza</span>
    </div>
  );
}

// ------------------------------------------------------------------ 5. panoramica

function overviewScreens(ctx: Ctx): Screen[] {
  const { L, today } = ctx;
  const list = openItems(ctx.items);
  const late = (i: WorkItem) => isOverdue(i, today);
  const stuck = (i: WorkItem) => i.status === "blocked" || i.status === "waiting";
  const sun = addDays(startOfWeek(today), 6);
  const nLate = list.filter(late).length;

  const tiles: { label: string; value: number; tone?: string }[] = [
    { label: "Lavori aperti", value: list.length, tone: C.accent },
    { label: "Scaduti", value: nLate, tone: nLate ? C.danger : undefined },
    { label: "Scadono oggi", value: list.filter((i) => i.due_date === today && !late(i)).length },
    { label: "Entro domenica", value: list.filter((i) => i.due_date && i.due_date > today && i.due_date <= sun).length },
    { label: "Bloccati o in attesa", value: list.filter(stuck).length, tone: list.some(stuck) ? C.warning : undefined },
    { label: "Senza scadenza", value: list.filter((i) => !i.due_date).length },
    { label: "Non assegnati", value: list.filter((i) => !i.owner_id).length },
  ];

  // Per persona: scaduti, fermi, in corso, altri (ogni lavoro in una sola parte, secondo il responsabile).
  type Row = { key: string; label: string; user: User | null; parts: number[]; total: number };
  const partsOf = (its: WorkItem[]) => {
    const p = [0, 0, 0, 0];
    for (const i of its) p[late(i) ? 0 : stuck(i) ? 1 : i.status === "in_progress" ? 2 : 3]++;
    return p;
  };
  const owners = new Set(list.map((i) => i.owner_id).filter((x): x is number => !!x));
  const people = [...L.activeUsers];
  for (const id of owners) if (!people.some((u) => u.id === id)) people.push(L.user(id) ?? ({ id, name: "Persona rimossa" } as User));
  const rows: Row[] = people
    .map((u) => {
      const its = list.filter((i) => i.owner_id === u.id);
      return { key: `u${u.id}`, label: u.name, user: u, parts: partsOf(its), total: its.length };
    })
    .sort((a, b) => b.total - a.total || a.label.localeCompare(b.label, "it"));
  const free = list.filter((i) => !i.owner_id);
  if (free.length) rows.push({ key: "none", label: "Non assegnati", user: null, parts: partsOf(free), total: free.length });
  const max = Math.max(1, ...rows.map((r) => r.total));

  const statusRows = ACTIVE_STATUSES.map((s) => ({ label: STATUS_LABEL[s], value: list.filter((i) => i.status === s).length }));
  const custMap = new Map<number, number>();
  for (const i of list) if (i.customer_id) custMap.set(i.customer_id, (custMap.get(i.customer_id) ?? 0) + 1);
  const custRows = [...custMap]
    .map(([id, n]) => ({ label: L.customer(id)?.name ?? "Cliente rimosso", value: n }))
    .sort((a, b) => b.value - a.value || a.label.localeCompare(b.label, "it"));

  // Spazio: riquadri in alto, sotto persone a sinistra, stati e clienti a destra.
  const TILE_H = 6.4;
  const PANEL_HEAD = 3.4;
  const restH = ctx.bodyEm - TILE_H - 0.9;
  const personH = Math.min(3.4, Math.max(2.2, (restH - PANEL_HEAD - 2) / Math.max(1, rows.length)));
  const personCap = Math.max(1, Math.floor((restH - PANEL_HEAD - 2) / personH));
  const BAR_ROW = 2;
  const statusH = PANEL_HEAD + statusRows.length * BAR_ROW;
  const custCap = Math.max(0, Math.floor((restH - statusH - 0.9 - PANEL_HEAD) / BAR_ROW));
  const shownPeople = rows.slice(0, personCap);
  const hiddenPeople = rows.length - shownPeople.length;
  const shownCust = custRows.slice(0, custRows.length > custCap ? Math.max(0, custCap - 1) : custCap);
  const hiddenCust = custRows.length - shownCust.length;

  const SEG = [
    { label: "Scaduti", color: C.danger },
    { label: "Bloccati o in attesa", color: C.warning },
    { label: "In corso", color: "#3b82f6" },
    { label: "Altri aperti", color: C.light ? "#a1a1aa" : "#5b5b63" },
  ];

  return [
    {
      key: "panoramica",
      title: "Panoramica",
      subtitle: `${list.length} lavori aperti${nLate ? ` · ${nLate === 1 ? "1 scaduto" : `${nLate} scaduti`}` : ""}`,
      body: (
        <div className="flex h-full flex-col gap-[0.9em]">
          <div
            className="grid shrink-0 gap-[0.9em]"
            style={{ height: `${TILE_H}em`, gridTemplateColumns: `repeat(${tiles.length}, minmax(0, 1fr))` }}
          >
            {tiles.map((t) => (
              <div
                key={t.label}
                className="flex min-w-0 flex-col justify-center rounded-[0.4em] px-[0.9em]"
                style={{ background: C.panel, border: `1px solid ${C.line}`, borderTop: `0.25em solid ${t.tone ?? C.line}` }}
              >
                <div className="font-bold tabular-nums" style={{ fontSize: "2.8em", lineHeight: 1, letterSpacing: "-0.02em" }}>
                  {t.value}
                </div>
                <div className="truncate" style={{ color: C.muted, fontSize: "1em", marginTop: "0.35em" }}>
                  {t.label}
                </div>
              </div>
            ))}
          </div>

          <div className="grid min-h-0 flex-1 gap-[0.9em]" style={{ gridTemplateColumns: "minmax(0, 1.7fr) minmax(0, 1fr)" }}>
            <Panel title="Lavori aperti per persona">
              <div className="flex min-h-0 flex-1 flex-col px-[0.9em]">
                {shownPeople.map((r) => (
                  <div
                    key={r.key}
                    className="flex items-center gap-[0.7em]"
                    style={{ height: `${personH}em`, borderBottom: `1px solid ${C.line}` }}
                  >
                    <Initials user={r.user} size={1.8} />
                    <span className="shrink-0 truncate font-semibold" style={{ width: "9em", fontSize: "1.05em" }}>
                      {r.label}
                    </span>
                    <div className="flex min-w-0 flex-1 items-center">
                      <div className="flex gap-[2px]" style={{ width: `${(r.total / max) * 100}%`, height: "1.1em" }}>
                        {r.parts.map((n, k) =>
                          n ? (
                            <span
                              key={k}
                              className="first:rounded-l-[0.2em] last:rounded-r-[0.2em]"
                              style={{ flex: n, background: SEG[k].color }}
                            />
                          ) : null,
                        )}
                      </div>
                    </div>
                    <span className="shrink-0 text-right tabular-nums" style={{ width: "7.5em", fontSize: "0.95em" }}>
                      <span className="font-bold" style={{ fontSize: "1.15em" }}>
                        {r.total}
                      </span>
                      {r.parts[0] > 0 && <span style={{ color: C.danger, fontWeight: 600 }}> · {r.parts[0]} scad.</span>}
                    </span>
                  </div>
                ))}
                {hiddenPeople > 0 && (
                  <div className="pt-[0.4em]" style={{ color: C.muted }}>
                    … e altre {hiddenPeople} persone
                  </div>
                )}
              </div>
              <div
                className="flex shrink-0 flex-wrap items-center gap-[1.2em] px-[0.9em]"
                style={{ height: "2em", color: C.muted, fontSize: "0.85em", borderTop: `1px solid ${C.line}` }}
              >
                {SEG.map((s) => (
                  <span key={s.label} className="flex items-center gap-[0.4em]">
                    <span className="inline-block rounded-[0.15em]" style={{ width: "1.2em", height: "0.8em", background: s.color }} />
                    {s.label}
                  </span>
                ))}
              </div>
            </Panel>

            <div className="flex min-h-0 flex-col gap-[0.9em]">
              <Panel title="Per stato" grow={false}>
                <BarList rows={statusRows} h={BAR_ROW} />
              </Panel>
              <Panel title="Per cliente">
                {custRows.length === 0 ? (
                  <div className="flex flex-1 items-center justify-center" style={{ color: C.muted }}>
                    Nessun lavoro collegato a un cliente
                  </div>
                ) : (
                  <BarList
                    rows={
                      hiddenCust
                        ? [
                            ...shownCust,
                            {
                              label: `altri ${hiddenCust} clienti`,
                              value: custRows.slice(shownCust.length).reduce((s, r) => s + r.value, 0),
                              muted: true,
                            },
                          ]
                        : shownCust
                    }
                    h={BAR_ROW}
                  />
                )}
              </Panel>
            </div>
          </div>
        </div>
      ),
    },
  ];
}

function Panel({ title, children, grow = true }: { title: string; children: ReactNode; grow?: boolean }) {
  return (
    <section
      className={`flex min-h-0 flex-col overflow-hidden rounded-[0.4em] ${grow ? "flex-1" : "shrink-0"}`}
      style={{ background: C.panel, border: `1px solid ${C.line}` }}
    >
      <div className="flex shrink-0 items-center px-[0.9em]" style={{ height: "2.6em", borderBottom: `1px solid ${C.line}` }}>
        <span className="font-semibold" style={{ fontSize: "1.2em" }}>
          {title}
        </span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col pb-[0.4em]">{children}</div>
    </section>
  );
}

/** Barre orizzontali con il numero accanto: una sola tinta, la lunghezza dice la quantità. */
function BarList({ rows, h }: { rows: { label: string; value: number; muted?: boolean }[]; h: number }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <div className="px-[0.9em]">
      {rows.map((r) => (
        <div key={r.label} className="flex items-center gap-[0.7em]" style={{ height: `${h}em` }}>
          <span className="shrink-0 truncate" style={{ width: "11em", color: r.muted ? C.muted : C.fg }}>
            {r.label}
          </span>
          <div className="flex min-w-0 flex-1 items-center">
            <span
              className="rounded-[0.2em]"
              style={{
                width: `${(r.value / max) * 100}%`,
                minWidth: r.value ? "0.3em" : 0,
                height: "0.9em",
                background: r.muted ? C.line : C.accent,
              }}
            />
          </div>
          <span className="shrink-0 text-right font-semibold tabular-nums" style={{ width: "2.2em" }}>
            {r.value}
          </span>
        </div>
      ))}
    </div>
  );
}
