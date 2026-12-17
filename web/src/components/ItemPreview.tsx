// Vista ad albero nelle tabelle dei lavori: la freccia apre sotto la riga i dettagli del lavoro, soprattutto le
// attività (spuntabili e aggiungibili sul posto), senza lasciare la tabella. Le righe aperte restano tornando indietro.

import { useState } from "react";
import { Link } from "react-router";
import { ArrowRight, ChevronRight, ChevronsDownUp, ChevronsUpDown } from "lucide-react";
import { api, type WorkItem } from "../lib/api";
import { fmtAgo, fmtDate, fmtHours } from "../lib/dates";
import { useAction, useItem, useLookups } from "../lib/hooks";
import { useSticky } from "../lib/sticky";
import { cx } from "./ui";

/** Le righe aperte di una tabella (per id del lavoro), ricordate per questa scheda. */
export function useExpanded(table: string) {
  const [ids, setIds] = useSticky<number[]>(`espansi-${table}`, []);
  return {
    has: (id: number) => ids.includes(id),
    toggle: (id: number) => setIds((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id])),
    /** Apre tutti quelli indicati, o chiude tutto se sono già aperti. */
    toggleAll: (list: number[]) => setIds((c) => (list.length > 0 && list.every((id) => c.includes(id)) ? [] : list)),
    allOpen: (list: number[]) => list.length > 0 && list.every((id) => ids.includes(id)),
  };
}

export type Expanded = ReturnType<typeof useExpanded>;

/** La freccia della riga, con il conto delle attività fatte su quelle totali. */
export function ExpandButton({ item, exp }: { item: WorkItem; exp: Expanded }) {
  const open = exp.has(item.id);
  return (
    <button
      type="button"
      onClick={() => exp.toggle(item.id)}
      aria-expanded={open}
      aria-label={`${open ? "Chiudi" : "Apri"} i dettagli di ${item.title}`}
      title={open ? "Chiudi i dettagli" : "Dettagli e attività"}
      className="inline-flex items-center gap-0.5 rounded px-0.5 py-0.5 text-muted hover:bg-subtle hover:text-fg"
    >
      <ChevronRight size={16} className={cx("shrink-0 transition-transform", open && "rotate-90")} />
      {item.tasks_total > 0 && (
        <span className="text-label-sm tabular-nums">
          {item.tasks_done}/{item.tasks_total}
        </span>
      )}
    </button>
  );
}

/** Intestazione della colonna: apre o chiude tutte le righe visibili. */
export function ExpandAllButton({ ids, exp }: { ids: number[]; exp: Expanded }) {
  const all = exp.allOpen(ids);
  const Icon = all ? ChevronsDownUp : ChevronsUpDown;
  return (
    <button
      type="button"
      onClick={() => exp.toggleAll(ids)}
      className="rounded p-0.5 text-muted hover:bg-subtle hover:text-fg"
      title={all ? "Chiudi tutti i dettagli" : "Apri i dettagli di tutti"}
      aria-label={all ? "Chiudi tutti i dettagli" : "Apri i dettagli di tutti"}
    >
      <Icon size={16} />
    </button>
  );
}

/** I dettagli di un lavoro sotto la sua riga: attività a sinistra, descrizione, date, ore e ultimo commento a destra. */
export function ItemPreview({ id }: { id: number }) {
  const q = useItem(id);
  const L = useLookups();
  const [title, setTitle] = useState("");
  const add = useAction((t: string) => api.post(`/work-items/${id}/tasks`, { title: t, assignee_id: q.data?.owner_id ?? null }));
  const upd = useAction(({ task, done }: { task: number; done: boolean }) => api.patch(`/tasks/${task}`, { done }));
  if (q.isLoading || !q.data)
    return <div className="px-4 py-3 text-body-sm text-muted">{q.error ? "Dettagli non disponibili" : "Caricamento…"}</div>;
  const w = q.data;
  const tasks = [...w.tasks].sort((a, b) => a.position - b.position);
  const done = tasks.filter((t) => t.done).length;
  const last = [...w.comments].sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
  return (
    <div className="grid gap-4 border-l-2 border-primary/50 bg-bg/60 px-4 py-3 md:ml-4 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <section aria-label="Attività" className="min-w-0">
        <h3 className="mb-1.5 text-label-sm font-semibold tracking-wide text-muted uppercase">
          Attività{" "}
          {tasks.length > 0 && (
            <span className="tabular-nums">
              ({done}/{tasks.length})
            </span>
          )}
        </h3>
        {tasks.length > 0 ? (
          <ul className="space-y-1">
            {tasks.map((t) => (
              <li key={t.id} className="flex items-start gap-2 text-body-sm">
                <input
                  type="checkbox"
                  className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
                  checked={t.done}
                  onChange={(e) => upd.mutate({ task: t.id, done: e.target.checked })}
                  aria-label={`${t.done ? "Riapri" : "Segna come fatta"}: ${t.title}`}
                />
                <span className={cx("min-w-0 flex-1", t.done && "text-muted line-through")}>
                  {t.is_milestone && <span className="mr-1 text-warning">◆</span>}
                  {t.title}
                </span>
                {!t.done && t.progress > 0 && <span className="shrink-0 text-label-sm text-muted tabular-nums">{t.progress}%</span>}
                {t.start_date && <span className="hidden shrink-0 text-label-sm text-muted sm:inline">{fmtDate(t.start_date)}</span>}
                {t.assignee_id && <span className="shrink-0 truncate text-label-sm text-muted">{L.user(t.assignee_id)?.name}</span>}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-body-sm text-muted">Nessuna attività.</p>
        )}
        <input
          className="input-sm mt-2 w-full max-w-md"
          placeholder="Aggiungi un'attività e premi Invio"
          aria-label="Nuova attività"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && title.trim()) {
              add.mutate(title.trim());
              setTitle("");
            }
          }}
        />
      </section>
      <section aria-label="Dettagli" className="min-w-0 space-y-2 text-body-sm">
        {w.description.trim() ? (
          <p className="line-clamp-5 whitespace-pre-line">{w.description}</p>
        ) : (
          <p className="text-muted">Nessuna descrizione.</p>
        )}
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
          {(w.start_date || w.due_date) && (
            <>
              <dt className="text-muted">Date</dt>
              <dd>
                {fmtDate(w.start_date)} → {fmtDate(w.due_date)}
              </dd>
            </>
          )}
          <dt className="text-muted">Ore</dt>
          <dd className={cx("tabular-nums", w.estimate_hours !== null && w.actual_hours > w.estimate_hours && "text-danger")}>
            {fmtHours(w.actual_hours, "0")} su {fmtHours(w.estimate_hours)} stimate
          </dd>
          {w.collaborators.length > 0 && (
            <>
              <dt className="text-muted">Con</dt>
              <dd className="truncate">{w.collaborators.map((u) => L.user(u)?.name ?? "?").join(", ")}</dd>
            </>
          )}
        </dl>
        {last && (
          <div className="rounded-md border border-line bg-surface px-2.5 py-1.5">
            <div className="text-label-sm text-muted">
              {last.author_name ?? "Qualcuno"} · {fmtAgo(last.created_at)}
              {w.comments.length > 1 && ` · ${w.comments.length} commenti`}
            </div>
            <p className="line-clamp-3 whitespace-pre-line">{last.body}</p>
          </div>
        )}
        <Link to={`/lavori/${w.id}`} className="inline-flex items-center gap-1 font-medium text-primary">
          Apri il lavoro <ArrowRight size={14} />
        </Link>
      </section>
    </div>
  );
}
