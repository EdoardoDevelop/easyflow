import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate, useNavigationType } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { getStatus, logout, onRejected } from "../lib/local/sync";
import { pushUnsubscribe } from "../lib/notify";
import { Logo } from "./Logo";
import { SyncIndicator } from "./SyncIndicator";
import { VpnButton } from "./Vpn";
import { TimerPill } from "./TimerPill";
import { NoticeBell } from "./Notices";
import { UpdateBanner } from "./UpdateBanner";
import {
  Building2,
  CalendarRange,
  CircleHelp,
  Clock,
  Inbox,
  Bot,
  LifeBuoy,
  ListTodo,
  Keyboard,
  LogOut,
  Menu,
  Moon,
  Plus,
  Search,
  Settings,
  Sun,
  X,
} from "lucide-react";
import { useItems, useLookups, useMe, useSettings } from "../lib/hooks";
import { myDayOpenCount, useMyDayToday } from "../lib/myDay";
import { todayISO } from "../lib/dates";
import { useAi } from "../lib/ai/prefs";
import { useAiConfigured } from "../lib/ai/configured";
import { isDesktop } from "../lib/config";
import { ROLE_LABEL } from "../lib/labels";
import { useDialogs } from "./dialogs";
import { Avatar, Button, cx } from "./ui";
import { ask, ConfirmHost } from "./confirm";
import { toast, Toaster } from "./toast";
import { SearchPalette, ShortcutHelp, Shortcuts } from "./command";
import { setTheme, useTheme } from "../lib/theme";

/** `keys`: scorciatoia da tastiera per arrivarci (G poi la lettera), mostrata al passaggio del mouse. */
const NAV: { to: string; label: string; icon: typeof Sun; end?: boolean; also?: string[]; keys?: string }[] = [
  { to: "/assistente", label: "Assistente", icon: Bot, keys: "G A" },
  // «Oggi»: la propria giornata e, sotto, la panoramica del team (era Dashboard + La mia giornata).
  { to: "/", label: "Oggi", icon: Sun, end: true, also: ["/oggi", "/dashboard"], keys: "G D" },
  { to: "/da-fare", label: "Da fare", icon: Inbox, keys: "G F" },
  { to: "/lavori", label: "Lavori", icon: ListTodo, also: ["/archivio"], keys: "G L" },
  { to: "/clienti", label: "Clienti", icon: Building2 },
  { to: "/ticket", label: "Ticket", icon: LifeBuoy, keys: "G K" },
  // Progetti, Timeline/Gantt e Team: schede in cima a ognuna (SectionTabs).
  { to: "/progetti", label: "Pianificazione", icon: CalendarRange, also: ["/timeline", "/gantt", "/team"], keys: "G T" },
  { to: "/timesheet", label: "Timesheet", icon: Clock, keys: "G S" },
  { to: "/impostazioni", label: "Impostazioni", icon: Settings },
];

/** Schede delle sezioni che raccolgono più pagine: compaiono in cima a ognuna. */
const SECTION_TABS: { to: string; label: string; also?: string[] }[][] = [
  [
    { to: "/lavori", label: "Attivi" },
    { to: "/archivio", label: "Archivio" },
  ],
  [
    { to: "/progetti", label: "Progetti" },
    { to: "/timeline", label: "Timeline / Gantt", also: ["/gantt"] },
    { to: "/team", label: "Team" },
  ],
];

function SectionTabs() {
  const { pathname } = useLocation();
  // Non nelle pagine di dettaglio (un lavoro, un progetto): lì c'è il percorso in alto.
  if (/^\/(lavori|progetti)\/(\d|nuovo)/.test(pathname)) return null;
  const on = (t: { to: string; also?: string[] }) => [t.to, ...(t.also ?? [])].some((p) => pathname === p || pathname.startsWith(p + "/"));
  const group = SECTION_TABS.find((g) => g.some(on));
  if (!group) return null;
  return (
    <div className="-mt-1 mb-4 flex gap-1 overflow-x-auto border-b border-line md:mb-5" role="tablist">
      {group.map((t) => (
        <Link
          key={t.to}
          to={t.to}
          role="tab"
          aria-selected={on(t)}
          className={cx(
            "-mb-px shrink-0 border-b-2 px-3 py-2.5 text-body-md font-medium whitespace-nowrap transition-colors",
            on(t) ? "border-primary text-fg" : "border-transparent text-muted hover:text-fg",
          )}
        >
          {t.label}
        </Link>
      ))}
    </div>
  );
}

const SECTIONS: [string, string, string][] = [
  ["/da-fare", "Da fare", "Cose da fare per i clienti, non ancora pianificate"],
  ["/lavori", "Lavori", "Tutto il lavoro del team"],
  ["/progetti", "Pianificazione", "Progetti"],
  ["/clienti", "Clienti", "Anagrafica dei clienti"],
  ["/ticket", "Ticket", "I ticket di Zammad"],
  ["/timeline", "Pianificazione", "Timeline di portafoglio"],
  ["/gantt", "Pianificazione", "Gantt dettagliato"],
  ["/team/carico", "Pianificazione", "Carico settimanale"],
  ["/team", "Pianificazione", "Chi sta facendo cosa"],
  ["/timesheet", "Timesheet", "Ore della settimana"],
  ["/archivio", "Lavori", "Archivio"],
  ["/impostazioni", "Impostazioni", "Preferenze e team"],
];

function Breadcrumb() {
  const { pathname, search } = useLocation();
  const L = useLookups();
  const me = useMe().data;
  const aiState = useAi(me?.id ?? 0).data;
  const aiHome = useAiConfigured(me?.id ?? 0) === true && !!aiState?.prefs.home;
  if (pathname === "/assistente" || (pathname === "/" && aiHome)) return <Crumb a="Assistente" b="Chat" />;
  if (pathname === "/" || pathname === "/dashboard" || pathname === "/oggi") return <Crumb a="Oggi" b="La tua giornata e il team" />;
  if (pathname === "/lavori/nuovo") return <Crumb a="Lavori" to="/lavori" b="Nuovo lavoro" />;
  const item = pathname.match(/^\/lavori\/(\d+)/);
  if (item) return <Crumb a="Lavori" to="/lavori" b={`EF-${item[1]}`} />;
  const proj = pathname.match(/^\/progetti\/(\d+)/);
  if (proj) return <Crumb a="Progetti" to="/progetti" b={L.project(Number(proj[1]))?.name ?? "…"} />;
  if (pathname.startsWith("/clienti") && search.includes("vista=dafare")) return <Crumb a="Clienti" b="Da fare per cliente" />;
  const s = SECTIONS.find(([p]) => pathname.startsWith(p));
  return s ? <Crumb a={s[1]} b={s[2]} /> : null;
}

function Crumb({ a, b, to }: { a: string; b: string; to?: string }) {
  return (
    <div className="flex min-w-0 items-center gap-2 text-body-md">
      {to ? (
        <Link to={to} className="truncate font-medium text-fg hover:text-primary">
          {a}
        </Link>
      ) : (
        <span className="truncate font-medium text-fg">{a}</span>
      )}
      <span className="hidden text-line-strong sm:inline">/</span>
      <span className="hidden truncate text-muted sm:inline">{b}</span>
    </div>
  );
}

/** Casella di ricerca nella barra in alto: apre la ricerca immediata (anche con Ctrl+K o «/»). */
function SearchButton({ onClick }: { onClick: () => void }) {
  return (
    <>
      <button
        onClick={onClick}
        className="relative hidden w-64 items-center truncate rounded-md border border-line bg-bg py-1.5 pr-14 pl-8 text-left text-body-sm whitespace-nowrap text-muted hover:border-line-strong lg:flex"
      >
        <Search size={16} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2" />
        Cerca lavori, clienti, host…
        <kbd className="absolute top-1/2 right-2 -translate-y-1/2 rounded border border-line bg-surface px-1 font-mono text-[11px]">
          Ctrl K
        </kbd>
      </button>
      <button
        onClick={onClick}
        className="rounded-md p-2.5 text-subtle-fg hover:bg-subtle active:bg-subtle md:p-2 lg:hidden"
        aria-label="Cerca"
      >
        <Search size={20} />
      </button>
    </>
  );
}

function UserMenu() {
  const me = useMe().data;
  const qc = useQueryClient();
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const [help, setHelp] = useState(false);
  if (!me) return null;
  return (
    <div className="relative">
      {/* Sul telefono l'area da toccare è di 44px intorno al cerchio. */}
      <button
        onClick={() => setOpen((o) => !o)}
        className="-m-1.5 rounded-full p-1.5 md:m-0 md:p-0 md:ring-primary/30 md:hover:ring-4"
        aria-label="Menu utente"
      >
        <Avatar user={me} size={32} />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div className="absolute right-0 z-40 mt-2 w-64 rounded-lg border border-line bg-surface p-1 shadow-lg">
            <div className="border-b border-line px-3 py-2">
              <div className="font-medium">{me.name}</div>
              <div className="text-body-sm text-muted">
                {me.email} · {ROLE_LABEL[me.role]}
              </div>
            </div>
            <Link
              to="/impostazioni#profilo"
              onClick={() => setOpen(false)}
              className="flex items-center gap-2 rounded px-3 py-2 text-body-md hover:bg-subtle"
            >
              <Settings size={16} /> Profilo e password
            </Link>
            <div className="flex items-center gap-2 px-3 py-2 text-body-md">
              {theme === "dark" ? <Moon size={16} /> : <Sun size={16} />}
              <span className="flex-1">Tema</span>
              <select
                className="input-sm"
                value={theme === "system" ? "system" : theme}
                onChange={(e) => setTheme(e.target.value as "light" | "dark" | "system")}
                aria-label="Tema"
              >
                <option value="system">Come il sistema</option>
                <option value="light">Chiaro</option>
                <option value="dark">Scuro</option>
              </select>
            </div>
            <button
              onClick={() => {
                setOpen(false);
                setHelp(true);
              }}
              className="hidden w-full items-center gap-2 rounded px-3 py-2 text-left text-body-md hover:bg-subtle md:flex"
            >
              <Keyboard size={16} /> Scorciatoie da tastiera <kbd className="ml-auto font-mono text-label-sm text-muted">?</kbd>
            </button>
            <button
              onClick={async () => {
                const pending = getStatus().pending;
                setOpen(false);
                if (
                  pending > 0 &&
                  !(await ask({
                    title: "Uscire con modifiche non inviate?",
                    message: `Ci sono ${pending} modifiche non ancora arrivate al server: uscendo da questo dispositivo andranno perse.`,
                    confirmLabel: "Esci e scarta",
                    danger: true,
                  }))
                )
                  return;
                // Questo browser non deve più ricevere gli avvisi di chi esce.
                if (me) await pushUnsubscribe(me.id);
                await logout();
                qc.clear();
              }}
              className="flex w-full items-center gap-2 rounded px-3 py-2 text-left text-body-md text-danger hover:bg-danger-bg"
            >
              <LogOut size={16} /> Esci
            </button>
          </div>
        </>
      )}
      {help && <ShortcutHelp onClose={() => setHelp(false)} />}
    </div>
  );
}

/**
 * Telefono: barra in basso a portata di pollice con le pagine più usate e, in mezzo, il pulsante per aggiungere un
 * lavoro. L'ultimo è l'assistente; il resto del menu si apre dal pulsante in alto a sinistra.
 */
function BottomBar({
  myDayOpen,
  backlog,
  onAdd,
  assistant,
}: {
  myDayOpen: number;
  backlog: number;
  onAdd: () => void;
  /** Indirizzo dell'assistente; null se non è configurato (al suo posto il Timesheet). */
  assistant: string | null;
}) {
  const tab = (to: string, label: string, Icon: typeof Sun, badge?: number, end?: boolean) => (
    <NavLink
      to={to}
      end={end}
      className={({ isActive }) =>
        cx(
          "relative flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-medium",
          isActive ? "text-primary" : "text-muted",
        )
      }
    >
      <Icon size={22} strokeWidth={1.9} />
      {label}
      {!!badge && (
        <span className="absolute top-1.5 left-1/2 ml-2 min-w-4 rounded-full bg-warning-bg px-1 text-center text-[10px] leading-4 text-warning-text tabular-nums">
          {badge}
        </span>
      )}
    </NavLink>
  );
  return (
    <nav
      className="fixed inset-x-0 bottom-0 z-30 flex items-stretch border-t border-line bg-surface/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
      aria-label="Navigazione rapida"
    >
      {tab(assistant === "/" ? "/oggi" : "/", "Oggi", Sun, myDayOpen, true)}
      {tab("/lavori", "Lavori", ListTodo)}
      <div className="flex flex-1 items-center justify-center">
        <button
          onClick={onAdd}
          className="-mt-5 flex h-14 w-14 items-center justify-center rounded-full bg-primary-solid text-white shadow-lg ring-4 ring-bg active:scale-95"
          aria-label="Aggiungi lavoro"
        >
          <Plus size={26} strokeWidth={2.4} />
        </button>
      </div>
      {tab("/da-fare", "Da fare", Inbox, backlog)}
      {assistant ? tab(assistant, "Assistente", Bot, undefined, assistant === "/") : tab("/timesheet", "Ore", Clock)}
    </nav>
  );
}

export function Layout() {
  const { pathname } = useLocation();
  const active = useItems("active").data ?? [];
  // Come la pagina «Da fare»: le cose dentro un progetto si contano nel progetto.
  const backlog = active.filter((i) => i.status === "inbox" && !i.project_id).length;
  const myDay = useMyDayToday();
  const myDayOpen = myDayOpenCount(active, myDay, useMe().data?.id ?? 0, todayISO());
  const settings = useSettings().data;
  const team = settings?.team_name;
  // «Ticket» solo quando l'amministratore ha collegato Zammad.
  const zammad = !!settings?.zammad_url?.trim();
  // Con l'assistente come pagina iniziale, «/» è l'assistente e «Oggi» si sposta su /oggi.
  const meId = useMe().data?.id ?? 0;
  const aiState = useAi(meId).data;
  // Assistente non configurato (spento, o senza motore utilizzabile qui): niente voce nel menu né scheda in basso.
  const aiOn = useAiConfigured(meId) === true;
  const aiHome = aiOn && !!aiState?.prefs.home;
  const meUser = useMe().data;
  // App desktop: il ponte per Claude Code e Antigravity segue persona, modalità e fonti.
  useEffect(() => {
    if (!isDesktop) return;
    void import("../lib/ai/bridge").then((b) => b.updateBridge(meUser ?? null, aiState ?? null));
  }, [meUser, aiState]);
  const navItems = NAV.filter((n) => (zammad || n.to !== "/ticket") && (aiOn || n.to !== "/assistente")).map((n) =>
    !aiHome ? n : n.to === "/" ? { ...n, to: "/oggi", end: false } : n.to === "/assistente" ? { ...n, to: "/", end: true } : n,
  );
  const { openWorkItem } = useDialogs();
  const [menu, setMenu] = useState(false);
  const [search, setSearch] = useState(false);
  const [help, setHelp] = useState(false);
  const openSearch = useCallback(() => setSearch(true), []);
  // Il menu a scomparsa (telefono) si chiude cambiando pagina.
  useEffect(() => setMenu(false), [pathname]);
  const navigate = useNavigate();
  // Una modifica fatta (anche offline) e poi rifiutata dal server si segnala subito.
  useEffect(() => {
    const off = onRejected((r) =>
      toast(`Modifica non accettata dal server: ${r.message}`, {
        tone: "error",
        ttl: 12000,
        action: { label: "Dettagli", onClick: () => navigate("/impostazioni#connessione") },
      }),
    );
    return () => void off();
  }, [navigate]);

  const nav = (
    <nav className="flex flex-col gap-0.5 overflow-y-auto p-3" aria-label="Navigazione principale">
      {navItems.map(({ to, label, icon: Icon, end, also, keys }) => {
        const extra = also?.some((p) => pathname.startsWith(p));
        return (
          <NavLink
            key={to}
            to={to}
            end={end}
            title={keys ? `${label} · da tastiera: ${keys.replace(" ", " poi ")}` : undefined}
            className={({ isActive }) =>
              cx(
                "group/nav flex items-center justify-between gap-2 rounded-md px-3 py-2.5 text-body-md font-medium transition-colors md:py-2",
                isActive || extra ? "bg-primary-container text-on-primary-container" : "text-muted hover:bg-subtle hover:text-fg",
              )
            }
          >
            <span className="flex items-center gap-2.5">
              <Icon size={18} strokeWidth={1.9} />
              {label}
            </span>
            {label === "Oggi" && myDayOpen > 0 && (
              <span className="rounded-full bg-warning-bg px-2 py-0.5 text-label-sm text-warning-text tabular-nums">{myDayOpen}</span>
            )}
            {to === "/da-fare" && backlog > 0 && (
              <span className="rounded-full bg-subtle px-2 py-0.5 text-label-sm text-subtle-fg tabular-nums">{backlog}</span>
            )}
            {keys && !(to === "/da-fare" && backlog > 0) && (
              <kbd className="hidden font-mono text-[10px] tracking-wider text-muted opacity-0 transition-opacity group-hover/nav:opacity-100 md:inline">
                {keys}
              </kbd>
            )}
          </NavLink>
        );
      })}
    </nav>
  );
  const brand = (
    <div className="flex h-topbar items-center gap-2 border-b border-line px-4">
      <Logo size={28} className="shrink-0" />
      <span className="text-title-md font-semibold">EasyFlow</span>
      {team && <span className="ml-auto rounded-sm bg-subtle px-1.5 py-0.5 text-label-sm font-medium text-subtle-fg">{team}</span>}
    </div>
  );

  return (
    <div className="flex h-full">
      {/* Barra laterale fissa da tablet in su */}
      <aside className="hidden w-sidebar shrink-0 flex-col border-r border-line bg-surface md:flex">
        {brand}
        {nav}
      </aside>

      {/* Telefono: menu a scomparsa */}
      {menu && (
        <div className="fixed inset-0 z-40 md:hidden" role="dialog" aria-modal="true" aria-label="Menu">
          <div className="absolute inset-0 bg-black/50" onClick={() => setMenu(false)} />
          <aside className="absolute inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col bg-surface shadow-xl">
            <div className="relative">
              {brand}
              <button
                onClick={() => setMenu(false)}
                className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-2 text-muted hover:bg-subtle"
                aria-label="Chiudi menu"
              >
                <X size={18} />
              </button>
            </div>
            {nav}
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-topbar shrink-0 items-center justify-between gap-2 border-b border-line bg-surface pr-3 pl-1 md:gap-4 md:px-6">
          <div className="flex min-w-0 items-center gap-1">
            <button
              onClick={() => setMenu(true)}
              className="rounded-md p-2.5 text-subtle-fg hover:bg-subtle active:bg-subtle md:hidden"
              aria-label="Apri menu"
            >
              <Menu size={20} />
            </button>
            <Breadcrumb />
          </div>
          <div className="flex shrink-0 items-center gap-1.5 md:gap-3">
            <TimerPill />
            <SyncIndicator />
            <VpnButton />
            <SearchButton onClick={openSearch} />
            <NoticeBell />
            <button
              onClick={() => setHelp(true)}
              className="hidden rounded-md p-2 text-subtle-fg hover:bg-subtle md:block"
              aria-label="Scorciatoie da tastiera"
              title="Scorciatoie da tastiera (?)"
            >
              <CircleHelp size={20} />
            </button>
            {/* Sul telefono «Aggiungi» è il pulsante in mezzo alla barra in basso. */}
            <span className="hidden md:block">
              <Button variant="primary" onClick={() => openWorkItem()} title="Aggiungi lavoro (tasto N)">
                <Plus size={16} /> Aggiungi lavoro
                <kbd className="ml-0.5 hidden rounded bg-white/20 px-1.5 font-mono text-[11px] leading-5 lg:inline">N</kbd>
              </Button>
            </span>
            <UserMenu />
          </div>
        </header>
        <UpdateBanner />
        <MainScroll>
          <div className="mx-auto max-w-[1440px] p-4 pb-24 md:p-6">
            <SectionTabs />
            <Outlet />
          </div>
        </MainScroll>
      </div>
      <BottomBar
        myDayOpen={myDayOpen}
        backlog={backlog}
        onAdd={() => openWorkItem()}
        assistant={aiOn ? (aiHome ? "/" : "/assistente") : null}
      />
      <Shortcuts onSearch={openSearch} />
      {search && <SearchPalette onClose={() => setSearch(false)} />}
      {help && <ShortcutHelp onClose={() => setHelp(false)} />}
      <ConfirmHost />
      <Toaster />
    </div>
  );
}

/**
 * L'area che scorre: tornando indietro (anche dopo aver aperto un lavoro) riprende da dove si era, aprendo una pagina
 * nuova riparte dall'alto. La posizione resta per ogni voce della cronologia di questa scheda.
 */
function MainScroll({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  const location = useLocation();
  const nav = useNavigationType();
  const lastPath = useRef(location.pathname);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const key = `ef-scroll:${location.key}`;
    let frame = 0;
    if (nav === "POP") {
      const y = Number(sessionStorage.getItem(key) ?? 0);
      // I dati arrivano subito dalla copia locale, ma la tabella può comparire qualche istante dopo: si riprova finché ci sta.
      let tries = 0;
      const go = () => {
        el.scrollTop = y;
        if (Math.abs(el.scrollTop - y) > 2 && tries++ < 60) frame = requestAnimationFrame(go);
      };
      go();
    } else if (nav === "PUSH" && lastPath.current !== location.pathname) el.scrollTop = 0;
    lastPath.current = location.pathname;
    const save = () => {
      try {
        sessionStorage.setItem(key, String(Math.round(el.scrollTop)));
      } catch {
        /* pieno */
      }
    };
    el.addEventListener("scroll", save, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener("scroll", save);
    };
  }, [location.key]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <main ref={ref} className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto">
      {children}
    </main>
  );
}
