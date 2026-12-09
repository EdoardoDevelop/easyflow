import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { CustomerTodos } from "../components/CustomerTodos";
import { ZammadImportButton } from "../components/Zammad";
import { RepeatMark } from "../components/WorkRefs";
import { Inbox } from "lucide-react";
import { useDialogs } from "../components/dialogs";
import { QuickAdd } from "../components/QuickAdd";
import {
  Button,
  Card,
  CategoryBadge,
  cx,
  Empty,
  FilterSelect,
  Loading,
  PageHeader,
  PriorityBadge,
  PriorityLegend,
  Tabs,
} from "../components/ui";
import { type Category, type Priority, type WorkItem } from "../lib/api";
import { fmtDate } from "../lib/dates";
import { useItems, useLookups, useCategories } from "../lib/hooks";
import { changeItems } from "../lib/undo";
import { CollaboratorsCell, OwnerCell, PriorityCell } from "../components/InlineEdit";
import { PRIORITIES, PRIORITY_LABEL, itemCode } from "../lib/labels";

export function Backlog() {
  const cats = useCategories();
  const L = useLookups();
  const items = useItems("active");
  const { openWorkItem } = useDialogs();
  const [cat, setCat] = useState<Category | "all">("all");
  const [prio, setPrio] = useState<Priority | "all">("all");
  const [unassigned, setUnassigned] = useState(false);
  const [sp, setSp] = useSearchParams();
  const byCustomer = sp.get("vista") === "clienti";

  const assign = ({ item, owner }: { item: WorkItem; owner: number | null }) =>
    void changeItems([item], { owner_id: owner }, owner ? `responsabile ${L.user(owner)?.name}` : "senza responsabile");

  const backlog = (items.data ?? [])
    .filter((i) => i.status === "inbox")
    .filter((i) => cat === "all" || i.category === cat)
    .filter((i) => prio === "all" || i.priority === prio)
    .filter((i) => !unassigned || !i.owner_id);

  return (
    <>
      <PageHeader
        title="Da fare"
        count={backlog.length === 1 ? "1 cosa" : `${backlog.length} cose`}
        description="Le cose da fare per i clienti, anche solo con un titolo. Quando serve organizzarle con date, stima e attività, «Pianifica» le trasforma in un lavoro."
        actions={
          <>
            <Tabs
              value={byCustomer ? "clienti" : "elenco"}
              onChange={(v) => setSp(v === "clienti" ? { vista: "clienti" } : {}, { replace: true })}
              options={[
                { value: "elenco", label: "Elenco" },
                { value: "clienti", label: "Per cliente" },
              ]}
            />
            <ZammadImportButton />
          </>
        }
      />

      <QuickAdd
        className="mb-4"
        status="inbox"
        category={cat === "all" ? cats.fallback : cat}
        placeholder="Cliente: cosa fare, poi Invio (es. «Talenti: cambio telefono interno 200»)"
        buttonLabel="Aggiungi"
      />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <FilterSelect label="Categoria" value={cat} onChange={setCat} options={[{ value: "all", label: "Tutte" }, ...cats.filterOptions]} />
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
        {!byCustomer && <PriorityLegend className="ml-auto hidden md:flex" />}
      </div>

      {byCustomer ? (
        <CustomerTodos items={backlog} />
      ) : (
        <Card>
          {items.isLoading ? (
            <Loading />
          ) : backlog.length === 0 ? (
            cat !== "all" || prio !== "all" || unassigned ? (
              <Empty icon={<Inbox size={32} />} title="Niente da fare con questi filtri" />
            ) : (
              <Empty icon={<Inbox size={32} />} title="Niente da fare">
                Quando arriva una richiesta scrivila nella casella qui sopra, anche solo il titolo. Con «Cliente: cosa fare» viene collegata
                subito al cliente.
              </Empty>
            )
          ) : (
            <>
              {/* Telefono: un elenco a righe al posto della tabella, che sotto i 768 px non ci sta. */}
              <ul className="divide-y divide-line md:hidden">
                {backlog.map((i) => (
                  <li key={i.id} className="space-y-2 px-4 py-3">
                    <Link to={`/lavori/${i.id}`} className="block font-medium hover:text-primary">
                      <span className="mono mr-1.5 whitespace-nowrap">{itemCode(i.id)}</span>
                      {i.title}
                      <RepeatMark item={i} />
                    </Link>
                    <div className="flex flex-wrap items-center gap-1.5 text-body-sm text-muted">
                      <CategoryBadge c={i.category} />
                      <PriorityBadge p={i.priority} />
                      <span>{L.project(i.project_id)?.name ?? L.customer(i.customer_id)?.name ?? "Nessun progetto"}</span>
                      <span>· {fmtDate(i.created_at)}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <OwnerSelect item={i} onAssign={(owner) => assign({ item: i, owner })} className="min-w-0 flex-1" />
                      <Button size="sm" variant="primary" onClick={() => openWorkItem({ ...i, status: "planned" })}>
                        Pianifica
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
              <div className="hidden overflow-x-auto md:block">
                <table className="w-full text-body-md">
                  <thead className="border-b border-line bg-bg">
                    <tr>
                      <th className="th w-0" title="Priorità">
                        <span className="sr-only">Priorità</span>
                      </th>
                      <th className="th">Titolo</th>
                      <th className="th">Cliente / Progetto</th>
                      <th className="th">Categoria</th>
                      <th className="th">Responsabile</th>
                      <th className="th">Collaboratori</th>
                      <th className="th">Creato</th>
                      <th className="th text-right">Azioni</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {backlog.map((i) => (
                      <tr key={i.id} className="hover:bg-bg">
                        <td className="td pr-0">
                          <PriorityCell item={i} iconOnly />
                        </td>
                        <td className="td">
                          <span className="mono mr-2">{itemCode(i.id)}</span>
                          <Link to={`/lavori/${i.id}`} className="font-medium hover:text-primary">
                            {i.title}
                            <RepeatMark item={i} />
                          </Link>
                        </td>
                        <td className="td text-body-sm text-muted">
                          {L.project(i.project_id)?.name ?? L.customer(i.customer_id)?.name ?? "— Nessun progetto"}
                        </td>
                        <td className="td">
                          <CategoryBadge c={i.category} />
                        </td>
                        <td className="td">
                          <OwnerCell item={i} hideOthers />
                        </td>
                        <td className="td">
                          <CollaboratorsCell item={i} />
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
            </>
          )}
        </Card>
      )}
    </>
  );
}

/** Scelta del responsabile di un lavoro del backlog (tabella e elenco da telefono). */
function OwnerSelect({ item, onAssign, className }: { item: WorkItem; onAssign: (owner: number | null) => void; className?: string }) {
  const L = useLookups();
  return (
    <select
      className={cx("input-sm", className)}
      aria-label={`Responsabile di ${itemCode(item.id)}`}
      value={item.owner_id ?? ""}
      onChange={(e) => onAssign(e.target.value ? Number(e.target.value) : null)}
    >
      <option value="">Non assegnato</option>
      {L.activeUsers.map((u) => (
        <option key={u.id} value={u.id}>
          {u.name}
        </option>
      ))}
    </select>
  );
}
