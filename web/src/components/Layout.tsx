import { useCallback, useEffect, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { getStatus, logout, onRejected } from "../lib/local/sync";
import { Logo } from "./Logo";
import { SyncIndicator } from "./SyncIndicator";
import { TimerPill } from "./TimerPill";
import { NoticeBell } from "./Notices";
import { UpdateBanner } from "./UpdateBanner";
import {
  Archive,
  Building2,
  CalendarRange,
  Clock,
  FolderKanban,
  Inbox,
  LayoutDashboard,
  ListTodo,
  Keyboard,
  LogOut,
  Menu,
  Moon,
  Plus,
  Search,
  Settings,
  Sun,
  Users,
  X,
} from "lucide-react";
import { useItems, useLookups, useMe, useSettings } from "../lib/hooks";
import { useMyDayToday } from "../lib/myDay";
import { ROLE_LABEL } from "../lib/labels";
import { useDialogs } from "./dialogs";
import { Avatar, Button, cx } from "./ui";
import { ask, ConfirmHost } from "./confirm";
import { toast, Toaster } from "./toast";
import { SearchPalette, ShortcutHelp, Shortcuts } from "./command";
import { setTheme, useTheme } from "../lib/theme";

const NAV = [
  { to: "/", label: "Dashboard", icon: LayoutDashboard, end: true },
  { to: "/oggi", label: "La mia giornata", icon: Sun },
  { to: "/backlog", label: "Backlog", icon: Inbox },
  { to: "/lavori", label: "Tutti i lavori", icon: ListTodo },
  { to: "/progetti", label: "Progetti", icon: FolderKanban },
  { to: "/clienti", label: "Clienti", icon: Building2 },
  { to: "/timeline", label: "Timeline / Gantt", icon: CalendarRange, also: ["/gantt"] },
  { to: "/team", label: "Team", icon: Users },
  { to: "/timesheet", label: "Timesheet", icon: Clock },
  { to: "/archivio", label: "Archivio", icon: Archive },
  { to: "/impostazioni", label: "Impostazioni", icon: Settings },
];

const SECTIONS: [string, string, string][] = [
  ["/oggi", "La mia giornata", "I lavori scelti per oggi"],
  ["/backlog", "Backlog", "Lavori da smistare e non pianificati"],
  ["/lavori", "Tutti i lavori", "Archivio condiviso del lavoro"],
  ["/progetti", "Progetti", "Contenitori facoltativi per lavori collegati"],
  ["/clienti", "Clienti", "Anagrafica dei clienti"],
  ["/timeline", "Timeline / Gantt", "Timeline di portafoglio"],
  ["/gantt", "Timeline / Gantt", "Gantt dettagliato"],
  ["/team/carico", "Team", "Carico settimanale"],
  ["/team", "Team", "Chi sta facendo cosa"],
  ["/timesheet", "Timesheet", "Ore della settimana"],
  ["/archivio", "Archivio", "Memoria storica del lavoro"],
  ["/impostazioni", "Impostazioni", "Amministrazione del workspace"],
];

function Breadcrumb() {
  const { pathname, search } = useLocation();
  const L = useLookups();
  if (pathname === "/") return <Crumb a="Dashboard" b="Panoramica operativa" />;
  const item = pathname.match(/^\/lavori\/(\d+)/);
  if (item) return <Crumb a="Tutti i lavori" to="/lavori" b={`EF-${item[1]}`} />;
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
        className="relative hidden w-72 items-center rounded-md border border-line bg-bg py-1.5 pr-12 pl-8 text-left text-body-sm text-muted hover:border-line-strong lg:flex"
      >
        <Search size={16} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2" />
        Cerca lavori, host, progetti, clienti
        <kbd className="absolute top-1/2 right-2 -translate-y-1/2 rounded border border-line bg-surface px-1 font-mono text-[11px]">
          Ctrl K
        </kbd>
      </button>
      <button onClick={onClick} className="rounded-md p-2 text-subtle-fg hover:bg-subtle lg:hidden" aria-label="Cerca">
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
      <button onClick={() => setOpen((o) => !o)} className="rounded-full ring-primary/30 hover:ring-4" aria-label="Menu utente">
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

export function Layout() {
  const { pathname } = useLocation();
  const active = useItems("active").data ?? [];
  const backlog = active.filter((i) => i.status === "inbox").length;
  const myDay = useMyDayToday();
  const myDayOpen = active.filter((i) => myDay.has(i.id)).length;
  const team = useSettings().data?.team_name;
  const { openWorkItem } = useDialogs();
  const [menu, setMenu] = useState(false);
  const [search, setSearch] = useState(false);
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
      {NAV.map(({ to, label, icon: Icon, end, also }) => {
        const extra = also?.some((p) => pathname.startsWith(p));
        return (
          <NavLink
            key={to}
            to={to}
            end={end}
            className={({ isActive }) =>
              cx(
                "flex items-center justify-between gap-2 rounded-md px-3 py-2.5 text-body-md font-medium transition-colors md:py-2",
                isActive || extra ? "bg-primary-container text-on-primary-container" : "text-muted hover:bg-subtle hover:text-fg",
              )
            }
          >
            <span className="flex items-center gap-2.5">
              <Icon size={18} strokeWidth={1.9} />
              {label}
            </span>
            {to === "/oggi" && myDayOpen > 0 && (
              <span className="rounded-full bg-warning-bg px-2 py-0.5 text-label-sm text-warning-text tabular-nums">{myDayOpen}</span>
            )}
            {to === "/backlog" && backlog > 0 && (
              <span className="rounded-full bg-subtle px-2 py-0.5 text-label-sm text-subtle-fg tabular-nums">{backlog}</span>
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
              className="rounded-md p-2 text-subtle-fg hover:bg-subtle md:hidden"
              aria-label="Apri menu"
            >
              <Menu size={20} />
            </button>
            <Breadcrumb />
          </div>
          <div className="flex shrink-0 items-center gap-1.5 md:gap-3">
            <TimerPill />
            <SyncIndicator />
            <SearchButton onClick={openSearch} />
            <NoticeBell />
            <Button variant="primary" onClick={() => openWorkItem()} aria-label="Aggiungi lavoro" title="Aggiungi lavoro (N)">
              <Plus size={16} /> <span className="hidden sm:inline">Aggiungi lavoro</span>
            </Button>
            <UserMenu />
          </div>
        </header>
        <UpdateBanner />
        <main className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto max-w-[1440px] p-4 pb-24 md:p-6">
            <Outlet />
          </div>
        </main>
      </div>
      <Shortcuts onSearch={openSearch} />
      {search && <SearchPalette onClose={() => setSearch(false)} />}
      <ConfirmHost />
      <Toaster />
    </div>
  );
}
