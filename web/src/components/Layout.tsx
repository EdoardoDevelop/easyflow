import { useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { getStatus, logout } from "../lib/local/sync";
import { SyncIndicator } from "./SyncIndicator";
import {
  Archive,
  Building2,
  CalendarRange,
  Clock,
  FolderKanban,
  Inbox,
  Layers,
  LayoutDashboard,
  ListTodo,
  LogOut,
  Plus,
  Search,
  Settings,
  Users,
} from "lucide-react";
import { useItems, useLookups, useMe, useSettings } from "../lib/hooks";
import { ROLE_LABEL } from "../lib/labels";
import { useDialogs } from "./dialogs";
import { Avatar, Button, cx } from "./ui";

const NAV = [
  { to: "/", label: "Dashboard", icon: LayoutDashboard, end: true },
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
  const { pathname } = useLocation();
  const L = useLookups();
  if (pathname === "/") return <Crumb a="Dashboard" b="Panoramica operativa" />;
  const item = pathname.match(/^\/lavori\/(\d+)/);
  if (item) return <Crumb a="Tutti i lavori" to="/lavori" b={`TF-${item[1]}`} />;
  const proj = pathname.match(/^\/progetti\/(\d+)/);
  if (proj) return <Crumb a="Progetti" to="/progetti" b={L.project(Number(proj[1]))?.name ?? "…"} />;
  const s = SECTIONS.find(([p]) => pathname.startsWith(p));
  return s ? <Crumb a={s[1]} b={s[2]} /> : null;
}

function Crumb({ a, b, to }: { a: string; b: string; to?: string }) {
  return (
    <div className="flex min-w-0 items-center gap-2 text-body-md">
      {to ? (
        <Link to={to} className="font-medium text-fg hover:text-primary">
          {a}
        </Link>
      ) : (
        <span className="font-medium text-fg">{a}</span>
      )}
      <span className="text-line-strong">/</span>
      <span className="truncate text-muted">{b}</span>
    </div>
  );
}

function SearchBox() {
  const navigate = useNavigate();
  const ref = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState("");
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        ref.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const t = q.trim();
        const id = t.match(/^(?:tf-?)?(\d+)$/i);
        navigate(id ? `/lavori/${id[1]}` : `/lavori?stato=all&q=${encodeURIComponent(t)}`);
        setQ("");
        ref.current?.blur();
      }}
      className="relative hidden md:block"
    >
      <Search size={16} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted" />
      <input
        ref={ref}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Cerca lavori, progetti, clienti"
        className="w-72 rounded-md border border-line bg-bg py-1.5 pr-12 pl-8 text-body-sm outline-none focus:border-primary focus:bg-surface"
      />
      <kbd className="absolute top-1/2 right-2 -translate-y-1/2 rounded border border-line bg-surface px-1 font-mono text-[11px] text-muted">
        Ctrl K
      </kbd>
    </form>
  );
}

function UserMenu() {
  const me = useMe().data;
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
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
            <button
              onClick={async () => {
                const pending = getStatus().pending;
                if (
                  pending > 0 &&
                  !confirm(
                    `Ci sono ${pending} modifiche non ancora inviate al server. Uscendo andranno perse. Uscire comunque?`,
                  )
                )
                  return;
                setOpen(false);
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
    </div>
  );
}

export function Layout() {
  const { pathname } = useLocation();
  const backlog = (useItems("active").data ?? []).filter((i) => i.status === "inbox").length;
  const team = useSettings().data?.team_name;
  const { openWorkItem } = useDialogs();

  return (
    <div className="flex h-full">
      <aside className="flex w-sidebar shrink-0 flex-col border-r border-line bg-surface">
        <div className="flex h-topbar items-center gap-2 border-b border-line px-4">
          <div className="flex h-7 w-7 items-center justify-center rounded-md bg-primary text-white">
            <Layers size={17} />
          </div>
          <span className="text-title-md font-semibold">TeamFlow</span>
          {team && <span className="ml-auto rounded-sm bg-subtle px-1.5 py-0.5 text-label-sm font-medium text-subtle-fg">{team}</span>}
        </div>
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
                    "flex items-center justify-between gap-2 rounded-md px-3 py-2 text-body-md font-medium transition-colors",
                    isActive || extra
                      ? "bg-primary-container text-on-primary-container"
                      : "text-muted hover:bg-subtle hover:text-fg",
                  )
                }
              >
                <span className="flex items-center gap-2.5">
                  <Icon size={18} strokeWidth={1.9} />
                  {label}
                </span>
                {to === "/backlog" && backlog > 0 && (
                  <span className="rounded-full bg-subtle px-2 py-0.5 text-label-sm text-subtle-fg tabular-nums">{backlog}</span>
                )}
              </NavLink>
            );
          })}
        </nav>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-topbar shrink-0 items-center justify-between gap-4 border-b border-line bg-surface px-6">
          <Breadcrumb />
          <div className="flex items-center gap-3">
            <SyncIndicator />
            <SearchBox />
            <Button variant="primary" onClick={() => openWorkItem()}>
              <Plus size={16} /> Aggiungi lavoro
            </Button>
            <UserMenu />
          </div>
        </header>
        <main className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto max-w-[1440px] p-6">
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
}
