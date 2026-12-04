import { useMemo, useState } from "react";
import { Link } from "react-router";
import { AlertTriangle, ChevronLeft, ChevronRight } from "lucide-react";
import { Avatar, Button, Card, CategoryBadge, FilterSelect, Loading, PageHeader, cx } from "../components/ui";
import { TeamTabs } from "./Team";
import { addDays, fmtHours, fmtShort, isoWeek, startOfWeek, todayISO } from "../lib/dates";
import { useItems, useLookups, useCategories } from "../lib/hooks";
import { itemCode } from "../lib/labels";
import { computeWorkload, loadOf, loadTone } from "../lib/workload";

export function Workload() {
  const cats = useCategories();
  const L = useLookups();
  const itemsQ = useItems("active");
  const [offset, setOffset] = useState(0);
  const [project, setProject] = useState("all");
  const [cat, setCat] = useState("all");
  const [sel, setSel] = useState<{ user: number; week: string } | null>(null);

  const first = addDays(startOfWeek(todayISO()), offset * 7);
  const weeks = [0, 1, 2, 3].map((i) => addDays(first, i * 7));
  const items = (itemsQ.data ?? [])
    .filter((i) => project === "all" || i.project_id === Number(project))
    .filter((i) => cat === "all" || i.category === cat);
  const load = useMemo(() => computeWorkload(items, weeks), [items, weeks.join()]); // eslint-disable-line react-hooks/exhaustive-deps

  const overloads = L.activeUsers.flatMap((u) =>
    weeks.filter((w) => loadOf(load, u.id, w).hours > u.capacity_hours).map((w) => ({ u, w, h: loadOf(load, u.id, w).hours })),
  );
  const selLoad = sel ? loadOf(load, sel.user, sel.week) : null;

  return (
    <>
      <PageHeader title="Carico di lavoro" actions={<TeamTabs active="load" />} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <FilterSelect
          label="Progetto"
          value={project}
          onChange={setProject}
          options={[{ value: "all", label: "Tutti" }, ...L.projects.map((p) => ({ value: String(p.id), label: p.name }))]}
        />
        <FilterSelect
          label="Categoria"
          value={cat}
          onChange={setCat}
          options={[{ value: "all", label: "Tutte" }, ...cats.filterOptions]}
        />
        <div className="ml-auto flex items-center gap-1">
          <Button size="sm" variant="ghost" onClick={() => setOffset((o) => o - 1)} aria-label="Settimana precedente">
            <ChevronLeft size={16} />
          </Button>
          <Button size="sm" onClick={() => setOffset(0)}>
            Questa settimana
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setOffset((o) => o + 1)} aria-label="Settimana successiva">
            <ChevronRight size={16} />
          </Button>
        </div>
      </div>

      {overloads.length > 0 && (
        <div className="mb-4 flex items-start gap-2 rounded-lg border border-danger/25 bg-danger-bg px-4 py-3 text-body-md text-danger-text">
          <AlertTriangle size={18} className="mt-0.5 shrink-0" />
          <div>
            <span className="font-semibold">Sovraccarico rilevato: </span>
            {overloads.map((o, i) => (
              <span key={`${o.u.id}${o.w}`}>
                {i > 0 && "; "}
                {o.u.name} ha {fmtHours(o.h)} pianificate su {o.u.capacity_hours} h nella S{isoWeek(o.w)} ({fmtShort(o.w)}–{fmtShort(addDays(o.w, 6))})
              </span>
            ))}
            .
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[1fr_340px]">
        <Card>
          {itemsQ.isLoading ? (
            <Loading />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full table-fixed text-body-md">
                <thead className="border-b border-line bg-bg">
                  <tr>
                    <th className="th w-56">Persona (capacità)</th>
                    {weeks.map((w) => (
                      <th key={w} className="th">
                        S{isoWeek(w)} · {fmtShort(w)}–{fmtShort(addDays(w, 6))}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {L.activeUsers.map((u) => (
                    <tr key={u.id}>
                      <td className="td">
                        <div className="flex items-center gap-2">
                          <Avatar user={u} size={26} />
                          <div className="min-w-0">
                            <div className="truncate font-medium">{u.name}</div>
                            <div className="text-label-sm text-muted">{u.capacity_hours} h/sett.</div>
                          </div>
                        </div>
                      </td>
                      {weeks.map((w) => {
                        const l = loadOf(load, u.id, w);
                        const tone = loadTone(l.hours, u);
                        const active = sel?.user === u.id && sel.week === w;
                        const empty = l.hours === 0 && l.unestimated === 0;
                        return (
                          <td key={w} className="p-1.5">
                            <button
                              onClick={() => setSel({ user: u.id, week: w })}
                              className={cx(
                                "w-full rounded-md px-3 py-2 text-left transition-shadow",
                                empty ? "bg-bg text-muted" : tone.cell,
                                active ? "ring-2 ring-primary" : "hover:ring-1 hover:ring-line-strong",
                              )}
                            >
                              <div className={cx("font-medium tabular-nums", !empty && tone.text)}>
                                {Math.round(l.hours * 10) / 10} h / {u.capacity_hours} h
                              </div>
                              <div className="text-label-sm text-muted">
                                {Math.round(tone.pct * 100)}%{l.unestimated ? ` · ${l.unestimated} non stimati` : ""}
                              </div>
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <Card title={sel ? `${L.user(sel.user)?.name} · S${isoWeek(sel.week)}` : "Dettaglio"}>
          {!sel || !selLoad ? (
            <p className="px-4 py-6 text-body-sm text-muted">Clicca una cella per vedere i lavori che compongono il carico.</p>
          ) : selLoad.items.length === 0 ? (
            <p className="px-4 py-6 text-body-sm text-muted">Nessun lavoro pianificato in questa settimana.</p>
          ) : (
            <ul className="divide-y divide-line">
              {selLoad.items
                .sort((a, b) => b.hours - a.hours)
                .map(({ item, hours }) => (
                  <li key={item.id} className="px-4 py-2.5">
                    <div className="flex items-baseline justify-between gap-2">
                      <Link to={`/lavori/${item.id}`} className="truncate text-body-sm font-medium hover:text-primary">
                        <span className="mono mr-1.5">{itemCode(item.id)}</span>
                        {item.title}
                      </Link>
                      <span className="shrink-0 text-body-sm font-medium tabular-nums">{hours ? fmtHours(hours) : "n.s."}</span>
                    </div>
                    <div className="mt-1 flex items-center gap-2 text-label-sm text-muted">
                      <CategoryBadge c={item.category} /> scadenza {fmtShort(item.due_date)}
                    </div>
                  </li>
                ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
