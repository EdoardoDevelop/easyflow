import { useState } from "react";
import { Link } from "react-router";
import { RepeatMark } from "../components/WorkRefs";
import { Inbox, Plus } from "lucide-react";
import { useDialogs } from "../components/dialogs";
import { Button, Card, CategoryBadge, Empty, FilterSelect, Loading, PageHeader, PriorityBadge } from "../components/ui";
import { api, type Category, type Priority, type WorkItem } from "../lib/api";
import { fmtDate } from "../lib/dates";
import { useAction, useItems, useLookups, useCategories } from "../lib/hooks";
import { PRIORITIES, PRIORITY_LABEL, tfId } from "../lib/labels";

export function Backlog() {
  const cats = useCategories();
  const L = useLookups();
  const items = useItems("active");
  const { openWorkItem } = useDialogs();
  const [title, setTitle] = useState("");
  const [cat, setCat] = useState<Category | "all">("all");
  const [prio, setPrio] = useState<Priority | "all">("all");
  const [unassigned, setUnassigned] = useState(false);

  const add = useAction((t: string) => api.post<WorkItem>("/work-items", { title: t, status: "inbox", category: cat === "all" ? cats.fallback : cat }));
  const assign = useAction(({ id, owner }: { id: number; owner: number }) => api.patch(`/work-items/${id}`, { owner_id: owner }));

  const backlog = (items.data ?? [])
    .filter((i) => i.status === "inbox")
    .filter((i) => cat === "all" || i.category === cat)
    .filter((i) => prio === "all" || i.priority === prio)
    .filter((i) => !unassigned || !i.owner_id);

  return (
    <>
      <PageHeader
        title="Backlog"
        count={`${backlog.length} lavori`}
        description="Raccogli le richieste anche solo con un titolo. Responsabile, progetto, date e stima sono facoltativi finché il lavoro non viene pianificato."
      />

      <form
        className="card mb-4 flex items-center gap-2 p-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (title.trim()) add.mutate(title.trim(), { onSuccess: () => setTitle("") });
        }}
      >
        <Plus size={18} className="ml-2 text-muted" />
        <input
          className="min-w-0 flex-1 bg-transparent px-1 py-1.5 text-body-md outline-none"
          placeholder="Scrivi una nuova richiesta e premi Invio…"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        <Button variant="primary" disabled={!title.trim() || add.isPending}>
          Salva nel backlog
        </Button>
      </form>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <FilterSelect
          label="Categoria"
          value={cat}
          onChange={setCat}
          options={[{ value: "all", label: "Tutte" }, ...cats.filterOptions]}
        />
        <FilterSelect
          label="Priorità"
          value={prio}
          onChange={setPrio}
          options={[{ value: "all", label: "Tutte" }, ...PRIORITIES.map((p) => ({ value: p, label: PRIORITY_LABEL[p] }))]}
        />
        <label className="inline-flex items-center gap-2 rounded-md border border-line bg-surface px-2.5 py-1 text-body-sm">
          <input type="checkbox" checked={unassigned} onChange={(e) => setUnassigned(e.target.checked)} /> Solo senza responsabile
        </label>
        {(cat !== "all" || prio !== "all" || unassigned) && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setCat("all");
              setPrio("all");
              setUnassigned(false);
            }}
          >
            Azzera filtri
          </Button>
        )}
      </div>

      <Card>
        {items.isLoading ? (
          <Loading />
        ) : backlog.length === 0 ? (
          <Empty icon={<Inbox className="text-line-strong" size={32} />}>Il backlog è vuoto.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-body-md">
              <thead className="border-b border-line bg-bg">
                <tr>
                  <th className="th">Titolo</th>
                  <th className="th">Categoria</th>
                  <th className="th">Priorità</th>
                  <th className="th">Cliente / Progetto</th>
                  <th className="th">Responsabile</th>
                  <th className="th">Creato</th>
                  <th className="th text-right">Azioni</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {backlog.map((i) => (
                  <tr key={i.id} className="hover:bg-bg">
                    <td className="td">
                      <span className="mono mr-2">{tfId(i.id)}</span>
                      <Link to={`/lavori/${i.id}`} className="font-medium hover:text-primary">
                        {i.title}<RepeatMark item={i} />
                      </Link>
                    </td>
                    <td className="td">
                      <CategoryBadge c={i.category} />
                    </td>
                    <td className="td">
                      <PriorityBadge p={i.priority} />
                    </td>
                    <td className="td text-body-sm text-muted">
                      {L.project(i.project_id)?.name ?? L.customer(i.customer_id)?.name ?? "— Nessun progetto"}
                    </td>
                    <td className="td">
                      <select
                        className="input-sm"
                        value={i.owner_id ?? ""}
                        onChange={(e) => e.target.value && assign.mutate({ id: i.id, owner: Number(e.target.value) })}
                      >
                        <option value="">Non assegnato</option>
                        {L.activeUsers.map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.name}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="td whitespace-nowrap text-body-sm text-muted">{fmtDate(i.created_at)}</td>
                    <td className="td text-right">
                      <Button size="sm" variant="primary" onClick={() => openWorkItem({ ...i, status: "planned" })}>
                        Pianifica
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}
