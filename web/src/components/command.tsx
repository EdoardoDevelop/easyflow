// Ricerca immediata (Ctrl+K o «/») e scorciatoie da tastiera per chi usa EasyFlow tutto il giorno.
// La ricerca legge la copia locale, quindi risponde subito anche offline.

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { Bookmark, Building2, FolderKanban, ListTodo, Search, CornerDownLeft } from "lucide-react";
import { useItems, useLookups, useMe, useSavedViews } from "../lib/hooks";
import { STATUS_LABEL, itemCode } from "../lib/labels";
import type { WorkItem } from "../lib/api";
import { useDialogs } from "./dialogs";
import { Modal, cx } from "./ui";

// ------------------------------------------------------------------ ricerca

interface Hit {
  key: string;
  to: string;
  icon: typeof Search;
  title: string;
  meta: string;
  mono?: string;
}

/** Testo normalizzato per il confronto: minuscole, senza accenti. */
const norm = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();

/** Tutte le parole cercate devono comparire nel testo. */
function matches(text: string, words: string[]) {
  const t = norm(text);
  return words.every((w) => t.includes(w));
}

/** Testo in cui si cerca un lavoro: id, titolo, tag, host, riferimento esterno, descrizione. */
function itemText(i: WorkItem) {
  return [itemCode(i.id), `ef${i.id}`, i.title, i.tags.join(" "), i.host ?? "", i.external_ref ?? "", i.description].join(" ");
}

export function SearchPalette({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const L = useLookups();
  const items = useItems("all").data ?? [];
  const views = useSavedViews().data ?? [];
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => inputRef.current?.focus(), []);

  const hits: Hit[] = useMemo(() => {
    const words = norm(q.trim()).split(/\s+/).filter(Boolean);
    const viewHits = views
      .filter((v) => !words.length || matches(v.name, words))
      .map((v) => ({ key: `v${v.name}`, to: `/lavori?${v.qs}`, icon: Bookmark, title: v.name, meta: "Vista salvata · Tutti i lavori" }));
    if (!words.length) {
      // Senza testo: le proprie viste e i lavori aggiornati di recente, per riaprirli al volo.
      return [
        ...viewHits,
        ...[...items]
          .filter((i) => i.status !== "done" && i.status !== "cancelled")
          .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
          .slice(0, 6)
          .map((i) => itemHit(i, L)),
      ];
    }
    const id = q.trim().match(/^(?:ef-?)?(\d+)$/i);
    const exact = id ? items.filter((i) => i.id === Number(id[1])) : [];
    const found = items
      .filter((i) => !exact.includes(i) && matches(itemText(i), words))
      // Prima gli attivi, poi i più recenti.
      .sort(
        (a, b) =>
          Number(a.status === "done" || a.status === "cancelled") - Number(b.status === "done" || b.status === "cancelled") ||
          b.updated_at.localeCompare(a.updated_at),
      );
    return [
      ...viewHits,
      ...[...exact, ...found].slice(0, 8).map((i) => itemHit(i, L)),
      ...L.projects
        .filter((p) => matches(`${p.name} ${L.customer(p.customer_id)?.name ?? ""}`, words))
        .slice(0, 4)
        .map((p) => ({
          key: `p${p.id}`,
          to: `/progetti/${p.id}`,
          icon: FolderKanban,
          title: p.name,
          meta: L.customer(p.customer_id)?.name ?? "Progetto",
        })),
      ...L.customers
        .filter((c) => matches(`${c.name} ${c.contact} ${c.email}`, words))
        .slice(0, 4)
        .map((c) => ({ key: `c${c.id}`, to: `/clienti?cliente=${c.id}`, icon: Building2, title: c.name, meta: c.contact || "Cliente" })),
    ];
  }, [q, items, views, L]);

  useEffect(() => setSel(0), [q]);
  const go = (h?: Hit) => {
    if (h) navigate(h.to);
    else if (q.trim()) navigate(`/lavori?stato=all&q=${encodeURIComponent(q.trim())}`);
    onClose();
  };

  return (
    <Modal title="Cerca" onClose={onClose} width="max-w-2xl">
      <div className="-mx-5 -mt-4">
        <div className="flex items-center gap-2 border-b border-line px-5 py-3">
          <Search size={18} className="shrink-0 text-muted" />
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setSel((s) => Math.min(s + 1, hits.length - 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setSel((s) => Math.max(s - 1, 0));
              } else if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) {
                e.preventDefault();
                go(hits[sel]);
              }
            }}
            placeholder="EF-142, titolo, host, tag, progetto o cliente…"
            className="min-w-0 flex-1 bg-transparent py-1 text-title-md outline-none"
            aria-label="Testo da cercare"
          />
        </div>
        <ul className="max-h-[55vh] overflow-y-auto py-1" role="listbox">
          {!q.trim() && hits.length > 0 && (
            <li className="px-5 pt-2 pb-1 text-label-sm font-medium text-muted">
              {views.length ? "Le tue viste e i lavori aggiornati di recente" : "Aggiornati di recente"}
            </li>
          )}
          {hits.map((h, i) => (
            <li key={h.key} role="option" aria-selected={i === sel}>
              <button
                onMouseEnter={() => setSel(i)}
                onClick={() => go(h)}
                className={cx("flex w-full items-center gap-3 px-5 py-2 text-left", i === sel && "bg-primary-container/60")}
              >
                <h.icon size={16} className="shrink-0 text-muted" />
                {h.mono && <span className="mono w-14 shrink-0">{h.mono}</span>}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body-md font-medium">{h.title}</span>
                  <span className="block truncate text-label-sm text-muted">{h.meta}</span>
                </span>
                {i === sel && <CornerDownLeft size={14} className="shrink-0 text-muted" />}
              </button>
            </li>
          ))}
          {q.trim() && hits.length === 0 && (
            <li className="px-5 py-6 text-center text-body-md text-muted">Nessun risultato per «{q.trim()}».</li>
          )}
        </ul>
        {q.trim() && (
          <button
            onClick={() => go()}
            className="w-full border-t border-line px-5 py-2.5 text-left text-body-sm text-primary hover:bg-subtle"
          >
            Mostra tutti i lavori che contengono «{q.trim()}» (anche archiviati)
          </button>
        )}
      </div>
    </Modal>
  );
}

function itemHit(i: WorkItem, L: ReturnType<typeof useLookups>): Hit {
  return {
    key: `i${i.id}`,
    to: `/lavori/${i.id}`,
    icon: ListTodo,
    mono: itemCode(i.id),
    title: i.title,
    meta: [STATUS_LABEL[i.status], L.user(i.owner_id)?.name, i.host, L.project(i.project_id)?.name ?? L.customer(i.customer_id)?.name]
      .filter(Boolean)
      .join(" · "),
  };
}

// ------------------------------------------------------------------ scorciatoie

export const SHORTCUTS: [string, string][] = [
  ["Ctrl K  oppure  /", "Cerca lavori, progetti e clienti"],
  ["N", "Nuovo lavoro"],
  ["R", "Registra ore"],
  ["G poi D", "Dashboard"],
  ["G poi M", "I miei lavori"],
  ["G poi F", "Da fare"],
  ["G poi L", "Tutti i lavori"],
  ["G poi K", "Ticket di Zammad"],
  ["G poi T", "Timeline"],
  ["G poi S", "Timesheet"],
  ["Ctrl Invio", "Salva il modulo aperto"],
  ["Esc", "Chiude finestre e ricerca"],
  ["?", "Questo elenco"],
];

const GOTO: Record<string, string> = { a: "/assistente", d: "/", f: "/da-fare", b: "/da-fare", l: "/lavori", t: "/timeline", s: "/timesheet", k: "/ticket" };

/** È in corso la scrittura in un campo, o è aperta una finestra: le scorciatoie a una lettera non valgono. */
function busy(e: KeyboardEvent) {
  const el = e.target as HTMLElement | null;
  if (el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName))) return true;
  return !!document.querySelector('[role="dialog"]');
}

export function Shortcuts({ onSearch }: { onSearch: () => void }) {
  const navigate = useNavigate();
  const { openWorkItem, openLogTime } = useDialogs();
  const me = useMe().data;
  const [help, setHelp] = useState(false);
  useEffect(() => {
    let g = 0;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        onSearch();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey || busy(e)) return;
      const k = e.key.toLowerCase();
      const target = k === "m" && me ? `/lavori?responsabile=${me.id}` : GOTO[k];
      if (g && Date.now() - g < 1200 && target) {
        e.preventDefault();
        g = 0;
        navigate(target);
        return;
      }
      g = 0;
      if (k === "/") {
        e.preventDefault();
        onSearch();
      } else if (k === "n") {
        e.preventDefault();
        openWorkItem();
      } else if (k === "r") {
        e.preventDefault();
        openLogTime();
      } else if (k === "g") {
        g = Date.now();
      } else if (e.key === "?") {
        e.preventDefault();
        setHelp(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate, openWorkItem, openLogTime, onSearch, me]);
  return help ? <ShortcutHelp onClose={() => setHelp(false)} /> : null;
}

export function ShortcutHelp({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="Scorciatoie da tastiera" onClose={onClose} width="max-w-md">
      <dl className="divide-y divide-line">
        {SHORTCUTS.map(([k, what]) => (
          <div key={k} className="flex items-center justify-between gap-4 py-2 text-body-md">
            <dt className="text-subtle-fg">{what}</dt>
            <dd className="flex gap-1">{keys(k)}</dd>
          </div>
        ))}
      </dl>
    </Modal>
  );
}

function keys(s: string): ReactNode {
  return s.split(/\s+/).map((k, i) =>
    ["poi", "oppure"].includes(k) ? (
      <span key={i} className="self-center text-label-sm text-muted">
        {k}
      </span>
    ) : (
      <kbd key={i} className="rounded border border-line bg-bg px-1.5 py-0.5 font-mono text-label-sm text-subtle-fg">
        {k}
      </kbd>
    ),
  );
}
