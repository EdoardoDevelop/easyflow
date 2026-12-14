// «Da fare» per cliente: le cose da fare raggruppate per cliente, da chiudere con una spunta e da aggiungere con
// una riga. Sono lavori normali: ricerca, ore, commenti valgono.

import { useState } from "react";
import { Link } from "react-router";
import { Building2, ListChecks } from "lucide-react";
import { api, type WorkItem } from "../lib/api";
import { diffDays, todayISO, toISO } from "../lib/dates";
import { useCategories, useLookups } from "../lib/hooks";
import { itemCode } from "../lib/labels";
import { isOverdue } from "../lib/workload";
import { QuickAdd } from "./QuickAdd";
import { toast } from "./toast";
import { DueDate } from "./WorkRefs";
import { Avatar, Card, Empty, PriorityBadge, cx } from "./ui";

export function CustomerTodos({ items }: { items: WorkItem[] }) {
  const L = useLookups();
  const cats = useCategories();
  const today = todayISO();
  const groups = L.customers
    .map((c) => ({ c, list: items.filter((i) => i.customer_id === c.id).sort(byUrgency) }))
    .filter((g) => g.list.length > 0)
    .sort((a, b) => b.list.length - a.list.length || a.c.name.localeCompare(b.c.name));
  const loose = items.filter((i) => !i.customer_id || !L.customer(i.customer_id)).sort(byUrgency);

  if (groups.length === 0 && loose.length === 0)
    return (
      <div className="card">
        <Empty icon={<ListChecks size={28} />} title="Niente da fare con questi filtri" />
      </div>
    );
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      {groups.map(({ c, list }) => (
        <Card
          key={c.id}
          title={
            <span className="flex items-center gap-2">
              <Building2 size={16} className="text-muted" />
              {c.name}
              <span className="rounded-full bg-subtle px-2 text-label-sm font-medium text-subtle-fg">{list.length}</span>
            </span>
          }
          actions={
            c.phone ? (
              <a href={`tel:${c.phone.replace(/\s+/g, "")}`} className="text-body-sm text-primary hover:underline">
                {c.phone}
              </a>
            ) : undefined
          }
        >
          <ul className="divide-y divide-line">
            {list.map((i) => (
              <TodoRow key={i.id} item={i} today={today} />
            ))}
          </ul>
          <QuickAdd
            compact
            className="border-t border-line px-2 py-1"
            status="inbox"
            category={cats.fallback}
            customerId={c.id}
            placeholder={`Altro per ${c.name}…`}
          />
        </Card>
      ))}
      {loose.length > 0 && (
        <Card
          title={
            <span className="flex items-center gap-2">
              <Building2 size={16} className="text-muted" />
              Senza cliente
              <span className="rounded-full bg-subtle px-2 text-label-sm font-medium text-subtle-fg">{loose.length}</span>
            </span>
          }
        >
          <ul className="divide-y divide-line">
            {loose.map((i) => (
              <TodoRow key={i.id} item={i} today={today} />
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

/** Prima gli scaduti e gli urgenti, poi i più vecchi. */
function byUrgency(a: WorkItem, b: WorkItem) {
  const rank = (i: WorkItem) => (isOverdue(i) ? 0 : i.priority === "urgent" ? 1 : i.priority === "high" ? 2 : 3);
  return rank(a) - rank(b) || a.created_at.localeCompare(b.created_at);
}

function TodoRow({ item: i, today }: { item: WorkItem; today: string }) {
  const L = useLookups();
  const [busy, setBusy] = useState(false);
  const age = Math.max(0, diffDays(today, toISO(new Date(i.created_at))));
  const done = async () => {
    setBusy(true);
    const before = i.status;
    try {
      await api.patch(`/work-items/${i.id}`, { status: "done" });
      toast(`«${i.title}» fatto`, {
        action: {
          label: "Annulla",
          onClick: () => void api.patch(`/work-items/${i.id}`, { status: before }),
        },
      });
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { tone: "error" });
      setBusy(false);
    }
  };
  return (
    <li className="flex items-center gap-3 px-4 py-2.5">
      <input
        type="checkbox"
        className="h-4 w-4 shrink-0 accent-primary"
        disabled={busy}
        onChange={() => void done()}
        aria-label={`Segna fatto: ${i.title}`}
      />
      <div className="min-w-0 flex-1">
        <Link to={`/lavori/${i.id}`} className="line-clamp-2 text-body-md font-medium hover:text-primary">
          {i.title}
        </Link>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-label-sm text-muted">
          <span className="font-mono">{itemCode(i.id)}</span>
          <span className={cx(age >= 14 && "font-medium text-warning-text")}>
            {age === 0 ? "di oggi" : age === 1 ? "da ieri" : `da ${age} giorni`}
          </span>
          {i.due_date && <DueDate item={i} short />}
          {i.host && <span className="font-mono">{i.host}</span>}
        </div>
      </div>
      {(i.priority === "urgent" || i.priority === "high") && <PriorityBadge p={i.priority} />}
      <Avatar user={L.user(i.owner_id)} size={24} />
    </li>
  );
}
