import { Fragment } from "react";
import { Link, useSearchParams } from "react-router";
import { CustomerTodos } from "../components/CustomerTodos";
import { ZammadImportButton } from "../components/Zammad";
import { AlertTriangle, ChevronRight, FolderKanban, Inbox } from "lucide-react";
import { useDialogs } from "../components/dialogs";
import { QuickAdd } from "../components/QuickAdd";
import { Button, Card, cx, Empty, FilterSelect, Loading, PageHeader, PriorityLegend, Tabs } from "../components/ui";
import { type Category, type Priority, type WorkItem } from "../lib/api";
import { fmtDate } from "../lib/dates";
import { useItems, useLookups, useCategories } from "../lib/hooks";
import { changeItems } from "../lib/undo";
import { CategoryCell, CollaboratorsCell, CustomerCell, OwnerCell, PriorityCell, TitleCell } from "../components/InlineEdit";
import { PRIORITIES, PRIORITY_LABEL, itemCode } from "../lib/labels";
import { useSticky } from "../lib/sticky";
import { ExpandAllButton, ExpandButton, ItemPreview, useExpanded } from "../components/ItemPreview";

export function Backlog() {
  const cats = useCategories();
  const L = useLookups();
  const items = useItems("active");
  const [cat, setCat] = useSticky<Category | "all">("dafare-categoria", "all");
  const [prio, setPrio] = useSticky<Priority | "all">("dafare-priorita", "all");
  const [unassigned, setUnassigned] = useSticky("dafare-senza-responsabile", false);
  const [sp, setSp] = useSearchParams();
  const byCustomer = sp.get("vista") === "clienti";

  const assign = ({ item, owner }: { item: WorkItem; owner: number | null }) =>
    void changeItems([item], { owner_id: owner }, owner ? `responsabile ${L.user(owner)?.name}` : "senza responsabile");

  const backlog = (items.data ?? [])
    .filter((i) => i.status === "inbox")
    .filter((i) => cat === "all" || i.category === cat)
    .filter((i) => prio === "all" || i.priority === prio)
    .filter((i) => !unassigned || !i.owner_id);
  // Le cose dentro un progetto si seguono dal progetto: qui solo quelle sciolte, i progetti riassunti in fondo.
  const loose = backlog.filter((i) => !i.project_id);
  const groups = new Map<number, WorkItem[]>();
  for (const i of backlog) if (i.project_id) groups.set(i.project_id, [...(groups.get(i.project_id) ?? []), i]);
  const inProjects = [...groups]
    .map(([id, list]) => ({
      id,
      name: L.project(id)?.name ?? `Progetto ${id}`,
      customer: L.customer(L.project(id)?.customer_id)?.name,
      list,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "it"));
  const inProjectsCount = backlog.length - loose.length;

  return (
    <>
      <PageHeader
        title="Da fare"
        count={`${loose.length === 1 ? "1 cosa" : `${loose.length} cose`}${inProjectsCount ? ` · ${inProjectsCount} nei progetti` : ""}`}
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
        <CustomerTodos items={loose} />
      ) : (
        <Card>
          {items.isLoading ? (
            <Loading />
          ) : loose.length === 0 ? (
            cat !== "all" || prio !== "all" || unassigned ? (
              <Empty icon={<Inbox size={32} />} title="Niente da fare con questi filtri" />
            ) : inProjectsCount > 0 ? (
              <Empty icon={<Inbox size={32} />} title="Niente da fare fuori dai progetti" />
            ) : (
              <Empty icon={<Inbox size={32} />} title="Niente da fare">
                Quando arriva una richiesta scrivila nella casella qui sopra, anche solo il titolo. Con «Cliente: cosa fare» viene collegata
                subito al cliente.
              </Empty>
            )
          ) : (
            <TodoList items={loose} onAssign={assign} />
          )}
        </Card>
      )}

      {inProjects.length > 0 && (
        <section className="mt-6" aria-labelledby="da-fare-progetti">
          <h2 id="da-fare-progetti" className="mb-2 text-title-sm font-semibold">
            Nei progetti
          </h2>
          <Card>
            <ul className="divide-y divide-line">
              {inProjects.map((g) => (
                <ProjectGroup key={g.id} {...g} onAssign={assign} />
              ))}
            </ul>
          </Card>
        </section>
      )}
    </>
  );
}

type Assign = (a: { item: WorkItem; owner: number | null }) => void;

/** Un progetto con le sue cose da fare: chiuso mostra solo il conto, aperto l'elenco. */
function ProjectGroup({
  id,
  name,
  customer,
  list,
  onAssign,
}: {
  id: number;
  name: string;
  customer?: string;
  list: WorkItem[];
  onAssign: Assign;
}) {
  const [open, setOpen] = useSticky(`dafare-progetto-${id}`, false);
  const urgent = list.filter((i) => i.priority === "urgent" || i.priority === "high").length;
  return (
    <li>
      <div className="flex items-center gap-2 px-4 py-2.5">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <ChevronRight size={16} className={cx("shrink-0 text-muted transition-transform", open && "rotate-90")} />
          <FolderKanban size={16} className="shrink-0 text-muted" />
          <span className="truncate font-medium">{name}</span>
          {customer && <span className="hidden truncate text-body-sm text-muted sm:inline">· {customer}</span>}
          <span className="ml-auto shrink-0 rounded-full bg-subtle px-2 py-0.5 text-label-sm text-subtle-fg tabular-nums">
            {list.length}
            <span className="hidden sm:inline"> da fare</span>
          </span>
          {urgent > 0 && (
            <span
              className="inline-flex shrink-0 items-center gap-1 rounded-full bg-warning-bg px-2 py-0.5 text-label-sm text-warning-text tabular-nums"
              title={`${urgent} con priorità alta o urgente`}
            >
              <AlertTriangle size={12} className="sm:hidden" />
              {urgent}
              <span className="hidden sm:inline">{urgent === 1 ? " importante" : " importanti"}</span>
            </span>
          )}
        </button>
        <Link to={`/progetti/${id}`} className="link shrink-0 text-body-sm">
          Apri
        </Link>
      </div>
      {open && (
        <div className="border-t border-line bg-bg/50">
          <TodoList items={list} onAssign={onAssign} hideProject />
        </div>
      )}
    </li>
  );
}

/** Le cose da fare: righe sul telefono, tabella dai 768 px. */
function TodoList({ items, onAssign, hideProject }: { items: WorkItem[]; onAssign: Assign; hideProject?: boolean }) {
  const L = useLookups();
  const { openWorkItem } = useDialogs();
  const exp = useExpanded("dafare");
  const where = (i: WorkItem) => (!hideProject && L.project(i.project_id) ? L.project(i.project_id)?.name : <CustomerCell item={i} />);
  return (
    <>
      {/* Telefono: un elenco a righe al posto della tabella, che sotto i 768 px non ci sta. */}
      <ul className="divide-y divide-line md:hidden">
        {items.map((i) => (
          <li key={i.id} className="space-y-2 px-4 py-3">
            <div className="flex items-start gap-1">
              <ExpandButton item={i} exp={exp} />
              <div className="min-w-0 flex-1">
                <span className="mono mr-1.5 whitespace-nowrap">{itemCode(i.id)}</span>
                <TitleCell item={i} />
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-body-sm text-muted">
              <CategoryCell item={i} />
              <PriorityCell item={i} />
              <span>{where(i)}</span>
              <span>· {fmtDate(i.created_at)}</span>
            </div>
            <div className="flex items-center gap-2">
              <OwnerSelect item={i} onAssign={(owner) => onAssign({ item: i, owner })} className="min-w-0 flex-1" />
              <Button
                size="sm"
                onClick={() => openWorkItem({ ...i, status: "planned" })}
                title="Trasforma in un lavoro con date, stima e attività"
              >
                Pianifica
              </Button>
            </div>
            {exp.has(i.id) && (
              <div className="-mx-4">
                <ItemPreview id={i.id} />
              </div>
            )}
          </li>
        ))}
      </ul>
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full text-body-md">
          <thead className="border-b border-line bg-bg">
            <tr>
              <th className="th w-0 pr-0">
                <ExpandAllButton ids={items.map((i) => i.id)} exp={exp} />
              </th>
              <th className="th w-0" title="Priorità">
                <span className="sr-only">Priorità</span>
              </th>
              <th className="th">Titolo</th>
              <th className="th">{hideProject ? "Cliente" : "Cliente / Progetto"}</th>
              <th className="th">Categoria</th>
              <th className="th">Responsabile</th>
              <th className="th">Collaboratori</th>
              <th className="th">Creato</th>
              <th className="th text-right">Azioni</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {items.map((i) => (
              <Fragment key={i.id}>
                <tr className="group hover:bg-bg">
                  <td className="td w-0 pr-0">
                    <ExpandButton item={i} exp={exp} />
                  </td>
                  <td className="td pr-0">
                    <PriorityCell item={i} iconOnly />
                  </td>
                  <td className="td">
                    <span className="mono mr-2">{itemCode(i.id)}</span>
                    <TitleCell item={i} />
                  </td>
                  <td className="td text-body-sm text-muted">{where(i)}</td>
                  <td className="td">
                    <CategoryCell item={i} />
                  </td>
                  <td className="td">
                    <OwnerCell item={i} hideOthers />
                  </td>
                  <td className="td">
                    {/* Il «+» per aggiungere compare passando sulla riga: una colonna di «+» era solo rumore. */}
                    <span className={cx(!i.collaborators?.length && "opacity-0 group-hover:opacity-100 focus-within:opacity-100")}>
                      <CollaboratorsCell item={i} />
                    </span>
                  </td>
                  <td className="td whitespace-nowrap text-body-sm text-muted">{fmtDate(i.created_at)}</td>
                  <td className="td text-right">
                    <Button
                      size="sm"
                      onClick={() => openWorkItem({ ...i, status: "planned" })}
                      title="Trasforma in un lavoro con date, stima e attività"
                    >
                      Pianifica
                    </Button>
                  </td>
                </tr>
                {exp.has(i.id) && (
                  <tr>
                    <td colSpan={9} className="p-0">
                      <ItemPreview id={i.id} />
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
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
