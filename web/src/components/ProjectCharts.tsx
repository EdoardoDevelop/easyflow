// Grafici del progetto: a che punto sono i lavori (barra segmentata con legenda e numeri) e dove si concentra
// quello che resta (lavori aperti per priorità e per responsabile). Ogni numero è scritto: il colore non è mai
// l'unico modo di leggerlo. Al passaggio del mouse ogni segmento e barra dice cosa rappresenta.

import { Link } from "react-router";
import type { WorkItem } from "../lib/api";
import { useLookups } from "../lib/hooks";
import { PRIORITIES, PRIORITY_LABEL } from "../lib/labels";
import { isOverdue } from "../lib/workload";
import { Flag, PieChart, Users, type LucideIcon } from "lucide-react";
import { Card, type Tone } from "./ui";

const SEGMENTS = [
  {
    key: "done",
    label: "Completati",
    color: "var(--chart-done)",
    test: (i: WorkItem) => i.status === "done",
  },
  {
    key: "progress",
    label: "In corso",
    color: "var(--chart-progress)",
    test: (i: WorkItem) => i.status === "in_progress",
  },
  {
    key: "waiting",
    label: "In attesa o bloccati",
    color: "var(--chart-waiting)",
    test: (i: WorkItem) => i.status === "waiting" || i.status === "blocked",
  },
  {
    key: "todo",
    label: "Da iniziare",
    color: "var(--chart-todo)",
    test: (i: WorkItem) => i.status === "inbox" || i.status === "planned",
  },
] as const;

export function ProjectCharts({ items, projectId }: { items: WorkItem[]; projectId: number }) {
  const L = useLookups();
  const counted = items.filter((i) => i.status !== "cancelled");
  if (counted.length === 0) return null;
  const open = counted.filter((i) => i.status !== "done");
  const late = open.filter((i) => isOverdue(i)).length;
  const segs = SEGMENTS.map((s) => ({
    ...s,
    n: counted.filter(s.test).length,
  }));

  const byPriority = PRIORITIES.map((p) => ({
    key: p,
    label: PRIORITY_LABEL[p],
    n: open.filter((i) => i.priority === p).length,
  }));
  const owners = new Map<number | null, number>();
  for (const i of open) owners.set(i.owner_id, (owners.get(i.owner_id) ?? 0) + 1);
  const byOwner = [...owners.entries()]
    .map(([id, n]) => ({
      key: String(id),
      id,
      label: L.user(id)?.name ?? "Non assegnati",
      n,
    }))
    .sort((a, b) => b.n - a.n || a.label.localeCompare(b.label, "it"));

  return (
    <div className="mb-6 grid grid-cols-1 gap-4 lg:grid-cols-3">
      <Card icon={PieChart} tone="blue" title="Stato dei lavori" bodyClass="p-4">
        <div className="mb-3 flex items-baseline gap-2">
          <span className="text-headline-lg font-semibold tabular-nums">{open.length}</span>
          <span className="text-body-md text-muted">{open.length === 1 ? "lavoro da chiudere" : "lavori da chiudere"}</span>
          {late > 0 && (
            <Link to={`/lavori?progetto=${projectId}&scaduti=1`} className="ml-auto text-body-sm font-medium text-danger hover:underline">
              {late} {late === 1 ? "scaduto" : "scaduti"}
            </Link>
          )}
        </div>
        <div className="flex h-3 gap-[2px]" role="img" aria-label={segs.map((s) => `${s.label}: ${s.n}`).join(", ")}>
          {segs
            .filter((s) => s.n > 0)
            .map((s) => (
              <div
                key={s.key}
                title={`${s.label}: ${s.n}`}
                className="h-full rounded-[4px] transition-[flex-grow] duration-500"
                style={{ flexGrow: s.n, background: s.color }}
              />
            ))}
        </div>
        <ul className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 text-body-sm">
          {segs.map((s) => (
            <li key={s.key} className="flex items-center gap-2">
              <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: s.color }} aria-hidden />
              <span className="min-w-0 flex-1 truncate text-muted">{s.label}</span>
              <span className="font-medium tabular-nums">{s.n}</span>
            </li>
          ))}
        </ul>
      </Card>
      <BarList icon={Flag} tone="amber" title="Aperti per priorità" rows={byPriority} empty="Nessun lavoro aperto." />
      <BarList icon={Users} tone="violet" title="Aperti per responsabile" rows={byOwner} empty="Nessun lavoro aperto." />
    </div>
  );
}

function BarList({
  title,
  rows,
  empty,
  icon,
  tone,
}: {
  title: string;
  rows: { key: string; label: string; n: number }[];
  empty: string;
  icon: LucideIcon;
  tone: Tone;
}) {
  const max = Math.max(1, ...rows.map((r) => r.n));
  const total = rows.reduce((s, r) => s + r.n, 0);
  return (
    <Card icon={icon} tone={tone} title={title} bodyClass="p-4">
      {total === 0 ? (
        <p className="py-4 text-center text-body-sm text-muted">{empty}</p>
      ) : (
        <ul className="space-y-2.5">
          {rows.map((r) => (
            <li key={r.key} title={`${r.label}: ${r.n}`}>
              <div className="mb-1 flex justify-between gap-2 text-body-sm">
                <span className="truncate text-muted">{r.label}</span>
                <span className="font-medium tabular-nums">{r.n}</span>
              </div>
              <div className="h-1.5 rounded-full bg-subtle">
                {r.n > 0 && (
                  <div
                    className="h-full rounded-full transition-[width] duration-500"
                    style={{
                      width: `${(r.n / max) * 100}%`,
                      background: "var(--chart-progress)",
                    }}
                  />
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
