import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Bookmark, ChevronRight, ListChecks, Plus, X } from "lucide-react";
import { CompleteCheck } from "../components/CompleteCheck";
import { QuickAdd } from "../components/QuickAdd";
import {
  Avatar,
  Button,
  Card,
  CategoryBadge,
  Empty,
  FilterSelect,
  Loading,
  PageHeader,
  Person,
  PriorityBadge,
  StatusBadge,
  Tabs,
  cx,
} from "../components/ui";
import { ContextLine, DueDate, RepeatMark } from "../components/WorkRefs";
import { toast } from "../components/toast";
import { askText } from "../components/confirm";
import { api, type Priority, type Status, type WorkItem } from "../lib/api";
import { fmtHours, todayISO } from "../lib/dates";
import { useAction, useItems, useLookups, useCategories, useMe } from "../lib/hooks";
import { ACTIVE_STATUSES, PRIORITIES, PRIORITY_LABEL, PRIORITY_RANK, STATUSES, STATUS_LABEL, itemCode, involves } from "../lib/labels";
import { KANBAN_DONE_DAYS, KANBAN_GROUPS, kanbanColumns, parseKanbanGroup, type KanbanColumn, type KanbanGroup } from "../lib/kanban";
import { nextAfterClose } from "../lib/recurrence";
import { dueKey, isOverdue } from "../lib/workload";

/** Viste salvate dall'utente su questo dispositivo: nome e filtri (query string). */
const VIEWS_KEY = "ef_views";
type SavedView = { name: string; qs: string };
function loadViews(): SavedView[] {
  try {
    return JSON.parse(localStorage.getItem(VIEWS_KEY) ?? "[]");
  } catch {
    return [];
  }
}
function storeViews(v: SavedView[]) {
  try {
    localStorage.setItem(VIEWS_KEY, JSON.stringify(v));
  } catch {
    /* archiviazione non disponibile */
  }
}

export function AllWork() {
  const cats = useCategories();
  const L = useLookups();
  const me = useMe().data!;
  const [sp, setSp] = useSearchParams();
  const [views, setViews] = useState<SavedView[]>(loadViews);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const view = sp.get("vista") === "kanban" ? "kanban" : "tabella";
  const group = parseKanbanGroup(sp.get("raggruppa"));
  const status = sp.get("stato") ?? "active";
  const cat = sp.get("categoria") ?? "all";
  const owner = sp.get("responsabile") ?? "all";
  const project = sp.get("progetto") ?? "all";
  const q = sp.get("q") ?? "";
  const overdueOnly = sp.get("scaduti") === "1";
  const stuckOnly = sp.get("fermi") === "1";
  const urgentOnly = sp.get("priorita") === "urgent";
  const [sort, setSort] = useState<"due" | "priority" | "id">("due");

  const needAll = view === "kanban" || !["active", ...ACTIVE_STATUSES].includes(status);
  const itemsQ = useItems(needAll ? "all" : "active");
  const update = useAction(({ id, patch }: { id: number; patch: Partial<WorkItem> }) => api.patch(`/work-items/${id}`, patch));

  const set = (k: string, v: string) => {
    const n = new URLSearchParams(sp);
    if (!v || v === "all" || (k === "stato" && v === "active")) n.delete(k);
    else n.set(k, v);
    setSp(n, { replace: true });
  };

  const today = todayISO();
  const needle = q.trim().toLowerCase();
  const filtered = (itemsQ.data ?? [])
    .filter((i) => {
      if (view === "kanban") return true;
      if (status === "active") return ACTIVE_STATUSES.includes(i.status);
      return status === "all" || i.status === status;
    })
    .filter((i) => cat === "all" || i.category === cat)
    .filter((i) => owner === "all" || (owner === "none" ? !i.owner_id : involves(i, Number(owner))))
    .filter((i) => project === "all" || (project === "none" ? !i.project_id : i.project_id === Number(project)))
    .filter((i) => !overdueOnly || isOverdue(i, today))
    .filter((i) => !stuckOnly || i.status === "blocked" || i.status === "waiting")
    .filter((i) => !urgentOnly || i.priority === "urgent")
    .filter(
      (i) =>
        !needle ||
        i.title.toLowerCase().includes(needle) ||
        itemCode(i.id).toLowerCase().includes(needle) ||
        i.description.toLowerCase().includes(needle) ||
        i.tags.some((t) => t.includes(needle)) ||
        (i.host ?? "").toLowerCase().includes(needle) ||
        (i.external_ref ?? "").toLowerCase().includes(needle) ||
        (L.project(i.project_id)?.name.toLowerCase().includes(needle) ?? false) ||
        (L.customer(i.customer_id)?.name.toLowerCase().includes(needle) ?? false),
    )
    .sort((a, b) => {
      if (sort === "priority") return PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
      if (sort === "id") return b.id - a.id;
      return dueKey(a).localeCompare(dueKey(b));
    });

  const filtersOn =
    status !== "active" || cat !== "all" || owner !== "all" || project !== "all" || q || overdueOnly || stuckOnly || urgentOnly;

  // Selezione multipla: si tengono solo i lavori ancora visibili.
  useEffect(() => {
    setSelected((cur) => {
      const visible = new Set(filtered.map((i) => i.id));
      const next = new Set([...cur].filter((id) => visible.has(id)));
      return next.size === cur.size ? cur : next;
    });
  });
  const allSelected = filtered.length > 0 && filtered.every((i) => selected.has(i.id));
  const toggle = (id: number) =>
    setSelected((cur) => {
      const n = new Set(cur);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const bulk = useAction(async (body: Partial<WorkItem>) => {
    for (const id of selected) await api.patch(`/work-items/${id}`, body);
    return selected.size;
  });
  const applyBulk = (body: Partial<WorkItem>, what: string) =>
    bulk.mutate(body, {
      onSuccess: (n) => {
        const recurring =
          body.status === "done" || body.status === "cancelled"
            ? (itemsQ.data ?? []).filter((w) => selected.has(w.id) && w.recurrence && w.status !== "done" && w.status !== "cancelled")
                .length
            : 0;
        toast(
          `${n} ${n === 1 ? "lavoro aggiornato" : "lavori aggiornati"}: ${what}` +
            (recurring
              ? ` · ${recurring === 1 ? "1 ricorrente: il prossimo viene creato" : `${recurring} ricorrenti: i prossimi vengono creati`} da solo`
              : ""),
        );
        setSelected(new Set());
      },
      onError: (e) => toast(e instanceof Error ? e.message : String(e), { tone: "error" }),
    });

  // Viste rapide: filtri usati spesso, a un clic.
  const current = sp.toString();
  const quick: { label: string; qs: string }[] = [
    { label: "I miei", qs: `responsabile=${me.id}` },
    { label: "Urgenti", qs: "priorita=urgent" },
    { label: "Scaduti", qs: "scaduti=1" },
    { label: "Bloccati o in attesa", qs: "fermi=1" },
    { label: "Senza responsabile", qs: "responsabile=none" },
  ];
  const saveView = async () => {
    const name = await askText({
      title: "Salva questa vista",
      message: "I filtri attuali diventano un pulsante in alto, su questo dispositivo.",
      placeholder: "es. Rete – urgenti",
      confirmLabel: "Salva",
    });
    if (!name) return;
    const next = [...views.filter((v) => v.name !== name), { name, qs: current }];
    setViews(next);
    storeViews(next);
    toast(`Vista «${name}» salvata su questo dispositivo`);
  };
  const removeView = (name: string) => {
    const next = views.filter((v) => v.name !== name);
    setViews(next);
    storeViews(next);
  };

  return (
    <>
      <PageHeader
        title="Tutti i lavori"
        count={`${filtered.length} lavori`}
        actions={
          <Tabs
            value={view}
            onChange={(v) => set("vista", v === "kanban" ? "kanban" : "")}
            options={[
              { value: "tabella", label: "Tabella" },
              { value: "kanban", label: "Kanban" },
            ]}
          />
        }
      />

      <div className="mb-3 flex flex-wrap items-center gap-1.5" aria-label="Viste rapide">
        {[...quick, ...views.map((v) => ({ label: v.name, qs: v.qs, saved: true }))].map((v) => {
          const active = current === v.qs || current === `${v.qs}&vista=kanban`;
          return (
            <span
              key={v.label}
              className={cx(
                "inline-flex items-center rounded-full border text-body-sm font-medium",
                active
                  ? "border-primary bg-primary-container text-on-primary-container"
                  : "border-line bg-surface text-subtle-fg hover:border-line-strong",
              )}
            >
              <button
                className="px-3 py-1"
                onClick={() =>
                  setSp(
                    new URLSearchParams(
                      active ? (view === "kanban" ? "vista=kanban" : "") : v.qs + (view === "kanban" ? "&vista=kanban" : ""),
                    ),
                    { replace: true },
                  )
                }
              >
                {"saved" in v && <Bookmark size={12} className="mr-1 inline" />}
                {v.label}
              </button>
              {"saved" in v && (
                <button
                  onClick={() => removeView(v.label)}
                  className="-ml-1 rounded-full p-1 pr-2 text-muted hover:text-danger"
                  aria-label={`Elimina la vista ${v.label}`}
                >
                  <X size={12} />
                </button>
              )}
            </span>
          );
        })}
        {filtersOn && !quick.some((v) => v.qs === current) && !views.some((v) => v.qs === current) && (
          <Button variant="ghost" size="sm" onClick={() => void saveView()}>
            <Bookmark size={14} /> Salva questa vista
          </Button>
        )}
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        {view === "tabella" && (
          <FilterSelect
            label="Stato"
            value={status}
            onChange={(v) => set("stato", v)}
            options={[
              { value: "active", label: "Attivi" },
              { value: "all", label: "Tutti" },
              ...STATUSES.map((s) => ({ value: s, label: STATUS_LABEL[s] })),
            ]}
          />
        )}
        <FilterSelect
          label="Categoria"
          value={cat}
          onChange={(v) => set("categoria", v)}
          options={[{ value: "all", label: "Tutte" }, ...cats.filterOptions]}
        />
        <FilterSelect
          label="Persona"
          value={owner}
          onChange={(v) => set("responsabile", v)}
          options={[
            { value: "all", label: "Tutti" },
            { value: "none", label: "Non assegnato" },
            ...L.users.map((u) => ({ value: String(u.id), label: u.name })),
          ]}
        />
        <FilterSelect
          label="Progetto"
          value={project}
          onChange={(v) => set("progetto", v)}
          options={[
            { value: "all", label: "Tutti" },
            { value: "none", label: "Nessun progetto" },
            ...L.projects.map((p) => ({ value: String(p.id), label: p.name })),
          ]}
        />
        {view === "kanban" && (
          <FilterSelect
            label="Raggruppa per"
            value={group}
            onChange={(v) => set("raggruppa", v === "stato" ? "" : v)}
            options={KANBAN_GROUPS}
          />
        )}
        {view === "tabella" && (
          <FilterSelect
            label="Ordina per"
            value={sort}
            onChange={setSort}
            options={[
              { value: "due", label: "Scadenza" },
              { value: "priority", label: "Priorità" },
              { value: "id", label: "Più recenti" },
            ]}
          />
        )}
        <input
          className="input-sm w-56 py-1.5"
          placeholder="Filtra per testo…"
          aria-label="Filtra per testo"
          value={q}
          onChange={(e) => set("q", e.target.value)}
        />
        {filtersOn && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() =>
              setSp(
                view === "kanban"
                  ? {
                      vista: "kanban",
                      ...(group !== "stato" ? { raggruppa: group } : {}),
                    }
                  : {},
                { replace: true },
              )
            }
          >
            Azzera filtri
          </Button>
        )}
      </div>

      {itemsQ.isLoading ? (
        <Loading />
      ) : view === "kanban" ? (
        <Kanban
          items={filtered}
          group={group}
          onMove={(it, patch) => {
            const s = patch.status;
            update.mutate(
              { id: it.id, patch },
              {
                onSuccess: () => {
                  if (it.recurrence && (s === "done" || s === "cancelled") && it.status !== "done" && it.status !== "cancelled")
                    toast(`${itemCode(it.id)} chiuso${nextAfterClose(it)}`);
                },
              },
            );
          }}
        />
      ) : (
        <Card>
          {filtered.length === 0 ? (
            <Empty>Nessun lavoro corrisponde ai filtri.</Empty>
          ) : (
            <>
              {selected.size > 0 && (
                <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 border-b border-line bg-primary-container px-4 py-2 text-body-sm text-on-primary-container">
                  <span className="font-semibold">{selected.size} selezionati</span>
                  <select
                    className="input-sm"
                    value=""
                    disabled={bulk.isPending}
                    onChange={(e) =>
                      e.target.value && applyBulk({ status: e.target.value as Status }, STATUS_LABEL[e.target.value as Status])
                    }
                    aria-label="Cambia stato dei selezionati"
                  >
                    <option value="">Stato…</option>
                    {STATUSES.map((st) => (
                      <option key={st} value={st}>
                        {STATUS_LABEL[st]}
                      </option>
                    ))}
                  </select>
                  <select
                    className="input-sm"
                    value=""
                    disabled={bulk.isPending}
                    onChange={(e) =>
                      e.target.value &&
                      applyBulk(
                        { priority: e.target.value as Priority },
                        `priorità ${PRIORITY_LABEL[e.target.value as Priority].toLowerCase()}`,
                      )
                    }
                    aria-label="Cambia priorità dei selezionati"
                  >
                    <option value="">Priorità…</option>
                    {PRIORITIES.map((p) => (
                      <option key={p} value={p}>
                        {PRIORITY_LABEL[p]}
                      </option>
                    ))}
                  </select>
                  <select
                    className="input-sm"
                    value=""
                    disabled={bulk.isPending}
                    onChange={(e) => {
                      const v = e.target.value;
                      if (!v) return;
                      const id = v === "none" ? null : Number(v);
                      applyBulk({ owner_id: id }, id ? `responsabile ${L.user(id)?.name}` : "senza responsabile");
                    }}
                    aria-label="Assegna i selezionati"
                  >
                    <option value="">Responsabile…</option>
                    <option value="none">Nessuno</option>
                    {L.activeUsers.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name}
                      </option>
                    ))}
                  </select>
                  <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setSelected(new Set())}>
                    Deseleziona
                  </Button>
                </div>
              )}
              <div className="overflow-x-auto">
                <table className="w-full text-body-md">
                  <thead className="border-b border-line bg-bg">
                    <tr>
                      <th className="th w-8 pr-0">
                        <input
                          type="checkbox"
                          className="h-4 w-4 accent-primary"
                          checked={allSelected}
                          onChange={() => setSelected(allSelected ? new Set() : new Set(filtered.map((i) => i.id)))}
                          aria-label="Seleziona tutti"
                        />
                      </th>
                      <th className="th">Lavoro</th>
                      <th className="th hidden md:table-cell">Stato</th>
                      <th className="th hidden lg:table-cell">Priorità</th>
                      <th className="th hidden md:table-cell">Responsabile</th>
                      <th className="th">Scadenza</th>
                      <th className="th hidden text-right 2xl:table-cell">Stima / Effettive</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {filtered.map((i) => (
                      <tr key={i.id} className={cx("hover:bg-bg", selected.has(i.id) && "bg-primary-container/30")}>
                        <td className="td w-8 pr-0 align-top">
                          <input
                            type="checkbox"
                            className="mt-0.5 h-4 w-4 accent-primary"
                            checked={selected.has(i.id)}
                            onChange={() => toggle(i.id)}
                            aria-label={`Seleziona ${itemCode(i.id)}`}
                          />
                        </td>
                        <td className="td min-w-[240px]">
                          <div className="flex items-baseline gap-2">
                            <span className="mono shrink-0">{itemCode(i.id)}</span>
                            <Link to={`/lavori/${i.id}`} className="line-clamp-2 font-medium hover:text-primary">
                              {i.title}
                              <RepeatMark item={i} />
                            </Link>
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 pl-16 text-body-sm">
                            <CategoryBadge c={i.category} />
                            <span className="md:hidden">
                              <StatusBadge s={i.status} />
                            </span>
                            {i.host && <span className="font-mono text-label-sm text-subtle-fg">{i.host}</span>}
                            <ContextLine item={i} className="min-w-0 truncate" />
                          </div>
                        </td>
                        <td className="td hidden md:table-cell">
                          <StatusBadge s={i.status} />
                        </td>
                        <td className="td hidden lg:table-cell">
                          <PriorityBadge p={i.priority} />
                        </td>
                        <td className="td hidden md:table-cell">
                          <Person user={L.user(i.owner_id)} others={(i.collaborators ?? []).map((c) => L.user(c))} />
                        </td>
                        <td className="td text-body-sm whitespace-nowrap">
                          <DueDate item={i} />
                        </td>
                        <td
                          className={cx(
                            "td hidden text-right text-body-sm whitespace-nowrap tabular-nums 2xl:table-cell",
                            i.estimate_hours !== null && i.actual_hours > i.estimate_hours && "text-danger",
                          )}
                        >
                          {fmtHours(i.estimate_hours)} / {fmtHours(i.actual_hours)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </Card>
      )}
    </>
  );
}

function Kanban({
  items,
  group,
  onMove,
}: {
  items: WorkItem[];
  group: KanbanGroup;
  onMove: (item: WorkItem, patch: NonNullable<KanbanColumn["patch"]>) => void;
}) {
  const L = useLookups();
  const [over, setOver] = useState<string | null>(null);
  const [openDone, setOpenDone] = useState<Set<string>>(new Set());
  const columns = kanbanColumns(items, group, L.users, todayISO());
  return (
    <div className="grid grid-flow-col auto-cols-[minmax(240px,1fr)] gap-3 overflow-x-auto pb-2">
      {columns.map((c) => {
        const showDone = openDone.has(c.key);
        return (
          <div
            key={c.key}
            onDragOver={(e) => {
              if (!c.patch) return;
              e.preventDefault();
              setOver(c.key);
            }}
            onDragLeave={() => setOver(null)}
            onDrop={(e) => {
              if (!c.patch) return;
              e.preventDefault();
              setOver(null);
              const id = Number(e.dataTransfer.getData("text/plain"));
              const it = items.find((i) => i.id === id);
              const patch = c.patch;
              if (it && (Object.keys(patch) as (keyof typeof patch)[]).some((k) => it[k] !== patch[k])) onMove(it, patch);
            }}
            className={cx(
              "group/col flex min-h-[60vh] flex-col rounded-xl border bg-subtle/60 p-2 transition-colors",
              over === c.key ? "border-primary bg-primary-container/40" : "border-transparent",
            )}
          >
            <div className="mb-2 flex items-center justify-between gap-2 px-1">
              {c.status ? (
                <StatusBadge s={c.status} />
              ) : c.priority ? (
                <PriorityBadge p={c.priority} />
              ) : (
                <span className="truncate text-label-sm font-semibold text-subtle-fg">{c.title}</span>
              )}
              <span className="text-label-sm text-muted">{c.items.length}</span>
            </div>
            {c.patch && c.status !== "done" && <ColumnAdd column={c} />}
            <div className="flex flex-col gap-2">
              {c.items.map((i) => (
                <KanbanCard key={i.id} item={i} />
              ))}
              {c.status === "done" && <p className="px-1 text-label-sm text-muted">Ultimi {KANBAN_DONE_DAYS} giorni</p>}
              {c.done.length > 0 && (
                <button
                  type="button"
                  aria-expanded={showDone}
                  onClick={() =>
                    setOpenDone((cur) => {
                      const n = new Set(cur);
                      if (n.has(c.key)) n.delete(c.key);
                      else n.add(c.key);
                      return n;
                    })
                  }
                  className="flex items-center gap-1 rounded-md px-1 py-1 text-left text-label-sm font-medium text-muted hover:text-fg"
                >
                  <ChevronRight size={14} className={cx("transition-transform", showDone && "rotate-90")} />
                  Completati <span className="font-normal">({c.done.length})</span>
                </button>
              )}
              {showDone && c.done.map((i) => <KanbanCard key={i.id} item={i} />)}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** «Aggiungi lavoro» in cima a una colonna: il nuovo lavoro nasce con lo stato, la priorità o il responsabile della colonna. */
function ColumnAdd({ column: c }: { column: KanbanColumn }) {
  const cats = useCategories();
  const [open, setOpen] = useState(false);
  if (!open)
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="mb-2 flex items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-2 text-body-sm font-medium text-fg hover:bg-subtle"
      >
        <Plus size={15} className="text-primary" /> Aggiungi lavoro
      </button>
    );
  return (
    <QuickAdd
      compact
      autoFocus
      className="card mb-2 rounded-lg px-1 py-0.5"
      status={c.patch?.status ?? "planned"}
      category={cats.fallback}
      fields={c.patch ?? undefined}
      onCancel={() => setOpen(false)}
      placeholder="Titolo e Invio (Esc per chiudere)"
    />
  );
}

function KanbanCard({ item: i }: { item: WorkItem }) {
  const L = useLookups();
  const [dragging, setDragging] = useState(false);
  const closed = i.status === "done" || i.status === "cancelled";
  return (
    <Link
      to={`/lavori/${i.id}`}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData("text/plain", String(i.id));
        setDragging(true);
      }}
      onDragEnd={() => setDragging(false)}
      className={cx(
        "card flex cursor-grab flex-col gap-2 rounded-xl p-3 shadow-xs transition-[box-shadow,opacity,border-color] hover:border-line-strong hover:shadow-md active:cursor-grabbing",
        dragging && "opacity-40",
      )}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <CategoryBadge c={i.category} />
        {i.tags.slice(0, 2).map((t) => (
          <span key={t} className="max-w-28 truncate rounded bg-subtle px-1.5 py-0.5 text-label-sm text-subtle-fg">
            #{t}
          </span>
        ))}
        <span className="mono ml-auto">{itemCode(i.id)}</span>
      </div>
      <div className="flex items-start gap-2">
        <span className="mt-px">
          <CompleteCheck item={i} size={18} />
        </span>
        <span className={cx("min-w-0 text-body-md leading-snug font-medium break-words", closed && "text-muted line-through")}>
          {i.title}
          <RepeatMark item={i} />
        </span>
      </div>
      <ContextLine item={i} className="truncate text-label-sm" />
      <div className="flex min-h-6 items-center gap-3 text-label-sm text-muted">
        {i.priority !== "normal" && <PriorityBadge p={i.priority} />}
        {i.due_date && !closed && <DueDate item={i} short />}
        {i.tasks_total > 0 && (
          <span
            className={cx("inline-flex items-center gap-1", i.tasks_done === i.tasks_total && "text-success")}
            title="Attività completate"
          >
            <ListChecks size={14} /> {i.tasks_done}/{i.tasks_total}
          </span>
        )}
        <span className="ml-auto">
          <Avatar user={L.user(i.owner_id)} size={22} />
        </span>
      </div>
    </Link>
  );
}
