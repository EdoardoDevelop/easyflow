import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Avatar, Button, Card, CategoryBadge, Empty, FilterSelect, Loading, PageHeader, Person, PriorityBadge, StatusBadge, Tabs, cx } from "../components/ui";
import { ContextLine, DueDate } from "../components/WorkRefs";
import { api, type Status, type WorkItem } from "../lib/api";
import { addDays, fmtHours, todayISO } from "../lib/dates";
import { useAction, useItems, useLookups, useCategories } from "../lib/hooks";
import { ACTIVE_STATUSES, PRIORITY_RANK, STATUSES, STATUS_LABEL, tfId, involves } from "../lib/labels";
import { dueKey, isOverdue } from "../lib/workload";

const KANBAN: Status[] = ["inbox", "planned", "in_progress", "waiting", "blocked", "done"];

export function AllWork() {
  const cats = useCategories();
  const L = useLookups();
  const [sp, setSp] = useSearchParams();
  const view = sp.get("vista") === "kanban" ? "kanban" : "tabella";
  const status = sp.get("stato") ?? "active";
  const cat = sp.get("categoria") ?? "all";
  const owner = sp.get("responsabile") ?? "all";
  const project = sp.get("progetto") ?? "all";
  const q = sp.get("q") ?? "";
  const overdueOnly = sp.get("scaduti") === "1";
  const [sort, setSort] = useState<"due" | "priority" | "id">("due");

  const needAll = view === "kanban" || !["active", ...ACTIVE_STATUSES].includes(status);
  const itemsQ = useItems(needAll ? "all" : "active");
  const update = useAction(({ id, status }: { id: number; status: Status }) => api.patch(`/work-items/${id}`, { status }));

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
    .filter(
      (i) =>
        !needle ||
        i.title.toLowerCase().includes(needle) ||
        tfId(i.id).toLowerCase().includes(needle) ||
        i.description.toLowerCase().includes(needle) ||
        i.tags.some((t) => t.includes(needle)) ||
        (L.project(i.project_id)?.name.toLowerCase().includes(needle) ?? false) ||
        (L.customer(i.customer_id)?.name.toLowerCase().includes(needle) ?? false),
    )
    .sort((a, b) => {
      if (sort === "priority") return PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
      if (sort === "id") return b.id - a.id;
      return dueKey(a).localeCompare(dueKey(b));
    });

  const filtersOn = status !== "active" || cat !== "all" || owner !== "all" || project !== "all" || q || overdueOnly;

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
          value={q}
          onChange={(e) => set("q", e.target.value)}
        />
        {overdueOnly && (
          <span className="rounded-md bg-danger-bg px-2 py-1 text-body-sm font-medium text-danger-text">Solo scaduti</span>
        )}
        {filtersOn && (
          <Button variant="ghost" size="sm" onClick={() => setSp(view === "kanban" ? { vista: "kanban" } : {}, { replace: true })}>
            Azzera filtri
          </Button>
        )}
      </div>

      {itemsQ.isLoading ? (
        <Loading />
      ) : view === "kanban" ? (
        <Kanban items={filtered} onMove={(id, s) => update.mutate({ id, status: s })} />
      ) : (
        <Card>
          {filtered.length === 0 ? (
            <Empty>Nessun lavoro corrisponde ai filtri.</Empty>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-body-md">
                <thead className="border-b border-line bg-bg">
                  <tr>
                    <th className="th">Titolo</th>
                    <th className="th">Categoria</th>
                    <th className="th">Stato</th>
                    <th className="th">Priorità</th>
                    <th className="th">Responsabile</th>
                    <th className="th">Progetto / Cliente</th>
                    <th className="th">Scadenza</th>
                    <th className="th text-right">Stima / Effettive</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {filtered.map((i) => (
                    <tr key={i.id} className="hover:bg-bg">
                      <td className="td max-w-[380px]">
                        <div className="flex items-baseline gap-2">
                          <span className="mono shrink-0">{tfId(i.id)}</span>
                          <Link to={`/lavori/${i.id}`} className="truncate font-medium hover:text-primary">
                            {i.title}
                          </Link>
                        </div>
                      </td>
                      <td className="td">
                        <CategoryBadge c={i.category} />
                      </td>
                      <td className="td">
                        <StatusBadge s={i.status} />
                      </td>
                      <td className="td">
                        <PriorityBadge p={i.priority} />
                      </td>
                      <td className="td">
                        <Person user={L.user(i.owner_id)} others={(i.collaborators ?? []).map((c) => L.user(c))} />
                      </td>
                      <td className="td max-w-[240px]">
                        <ContextLine item={i} className="block truncate" />
                      </td>
                      <td className="td text-body-sm">
                        <DueDate item={i} />
                      </td>
                      <td
                        className={cx(
                          "td text-right text-body-sm whitespace-nowrap tabular-nums",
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
          )}
        </Card>
      )}
    </>
  );
}

function Kanban({ items, onMove }: { items: WorkItem[]; onMove: (id: number, s: Status) => void }) {
  const L = useLookups();
  const [over, setOver] = useState<Status | null>(null);
  const recent = addDays(todayISO(), -14);
  return (
    <div className="grid grid-flow-col auto-cols-[minmax(240px,1fr)] gap-3 overflow-x-auto pb-2">
      {KANBAN.map((s) => {
        const col = items
          .filter((i) => i.status === s)
          .filter((i) => s !== "done" || (i.completed_at ?? "") >= recent)
          .sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]);
        return (
          <div
            key={s}
            onDragOver={(e) => {
              e.preventDefault();
              setOver(s);
            }}
            onDragLeave={() => setOver(null)}
            onDrop={(e) => {
              e.preventDefault();
              setOver(null);
              const id = Number(e.dataTransfer.getData("text/plain"));
              const it = items.find((i) => i.id === id);
              if (it && it.status !== s) onMove(id, s);
            }}
            className={cx("flex min-h-[60vh] flex-col rounded-lg border bg-subtle/60 p-2", over === s ? "border-primary bg-primary-container/40" : "border-transparent")}
          >
            <div className="mb-2 flex items-center justify-between px-1">
              <StatusBadge s={s} />
              <span className="text-label-sm text-muted">{col.length}</span>
            </div>
            <div className="flex flex-col gap-2">
              {col.map((i) => (
                <Link
                  key={i.id}
                  to={`/lavori/${i.id}`}
                  draggable
                  onDragStart={(e) => e.dataTransfer.setData("text/plain", String(i.id))}
                  className="card block cursor-grab p-3 shadow-xs transition-shadow hover:shadow-md active:cursor-grabbing"
                >
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <span className="mono">{tfId(i.id)}</span>
                    <PriorityBadge p={i.priority} />
                  </div>
                  <div className="mb-2 text-body-md leading-snug font-medium">{i.title}</div>
                  <div className="flex items-center justify-between gap-2">
                    <CategoryBadge c={i.category} />
                    <span className="flex items-center gap-2 text-label-sm">
                      {i.due_date && <DueDate item={i} short />}
                      <Avatar user={L.user(i.owner_id)} size={22} />
                    </span>
                  </div>
                </Link>
              ))}
              {s === "done" && <p className="px-1 text-label-sm text-muted">Ultimi 14 giorni</p>}
            </div>
          </div>
        );
      })}
    </div>
  );
}
