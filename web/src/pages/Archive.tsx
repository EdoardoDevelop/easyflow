import { Fragment } from "react";
import { Link } from "react-router";
import { Archive as ArchiveIcon } from "lucide-react";
import { Button, Card, CategoryBadge, Empty, FilterSelect, Loading, PageHeader, Person, StatusBadge } from "../components/ui";
import { ContextLine, RepeatMark } from "../components/WorkRefs";
import { fmtDate, fmtHours } from "../lib/dates";
import { useItems, useLookups, useCategories } from "../lib/hooks";
import { itemCode, involves } from "../lib/labels";
import { useSticky } from "../lib/sticky";
import { ExpandAllButton, ExpandButton, ItemPreview, useExpanded } from "../components/ItemPreview";

export function ArchivePage() {
  const cats = useCategories();
  const L = useLookups();
  const q = useItems("archive");
  const [cat, setCat] = useSticky("archivio-categoria", "all");
  const [customer, setCustomer] = useSticky("archivio-cliente", "all");
  const [owner, setOwner] = useSticky("archivio-persona", "all");
  const [text, setText] = useSticky("archivio-testo", "");
  const needle = text.trim().toLowerCase();
  const exp = useExpanded("archivio");

  const items = (q.data ?? [])
    .filter((i) => cat === "all" || i.category === cat)
    .filter((i) => customer === "all" || (customer === "none" ? !i.customer_id : i.customer_id === Number(customer)))
    .filter((i) => owner === "all" || involves(i, Number(owner)))
    .filter(
      (i) =>
        !needle ||
        i.title.toLowerCase().includes(needle) ||
        i.description.toLowerCase().includes(needle) ||
        i.tags.some((t) => t.includes(needle)),
    )
    .sort((a, b) => (b.completed_at ?? "").localeCompare(a.completed_at ?? ""));
  const on = cat !== "all" || customer !== "all" || owner !== "all" || text;

  return (
    <>
      <PageHeader
        title="Archivio"
        count={`${items.length} completati / annullati`}
        description="I lavori chiusi restano consultabili con commenti, attività e ore registrate: la memoria storica del team."
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <FilterSelect label="Categoria" value={cat} onChange={setCat} options={[{ value: "all", label: "Tutte" }, ...cats.filterOptions]} />
        <FilterSelect
          label="Cliente"
          value={customer}
          onChange={setCustomer}
          options={[
            { value: "all", label: "Tutti" },
            { value: "none", label: "Interno" },
            ...L.customers.map((c) => ({ value: String(c.id), label: c.name })),
          ]}
        />
        <FilterSelect
          label="Persona"
          value={owner}
          onChange={setOwner}
          options={[{ value: "all", label: "Tutti" }, ...L.users.map((u) => ({ value: String(u.id), label: u.name }))]}
        />
        <input
          className="input-sm w-56 py-1.5"
          placeholder="Cerca nell'archivio…"
          aria-label="Cerca nell'archivio"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        {on && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setCat("all");
              setCustomer("all");
              setOwner("all");
              setText("");
            }}
          >
            Azzera filtri
          </Button>
        )}
      </div>
      <Card>
        {q.isLoading ? (
          <Loading />
        ) : items.length === 0 ? (
          <Empty icon={<ArchiveIcon size={32} />} title="Nessun lavoro in archivio">
            Qui finiscono i lavori completati o annullati, per ritrovarli quando servono.
          </Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-body-md">
              <thead className="border-b border-line bg-bg">
                <tr>
                  <th className="th w-0 pr-0">
                    <ExpandAllButton ids={items.map((i) => i.id)} exp={exp} />
                  </th>
                  <th className="th">Titolo</th>
                  <th className="th">Categoria</th>
                  <th className="th">Esito</th>
                  <th className="th">Responsabile</th>
                  <th className="th">Progetto / Cliente</th>
                  <th className="th">Chiuso il</th>
                  <th className="th text-right">Ore effettive</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {items.map((i) => (
                  <Fragment key={i.id}>
                    <tr className="hover:bg-bg">
                      <td className="td w-0 pr-0">
                        <ExpandButton item={i} exp={exp} />
                      </td>
                      <td className="td max-w-[380px]">
                        <div className="flex items-baseline gap-2">
                          <span className="mono">{itemCode(i.id)}</span>
                          <Link to={`/lavori/${i.id}`} className="truncate font-medium hover:text-primary">
                            {i.title}
                            <RepeatMark item={i} />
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
                        <Person user={L.user(i.owner_id)} />
                      </td>
                      <td className="td max-w-[240px]">
                        <ContextLine item={i} className="block truncate" />
                      </td>
                      <td className="td text-body-sm whitespace-nowrap">{fmtDate(i.completed_at)}</td>
                      <td className="td text-right tabular-nums">{fmtHours(i.actual_hours)}</td>
                    </tr>
                    {exp.has(i.id) && (
                      <tr>
                        <td colSpan={8} className="p-0">
                          <ItemPreview id={i.id} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}
