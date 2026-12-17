import { useMemo } from "react";
import { Link } from "react-router";
import { Avatar, Card, FilterSelect, Loading, PageHeader, Pill, TabLinks } from "../components/ui";
import { addDays, fmtHours, startOfWeek, todayISO } from "../lib/dates";
import { useItems, useLookups, useTime } from "../lib/hooks";
import { ROLE_LABEL, involves } from "../lib/labels";
import { computeWorkload, isOverdue, loadOf } from "../lib/workload";
import { useSticky } from "../lib/sticky";

export function TeamTabs({ active }: { active: "overview" | "load" }) {
  return (
    <TabLinks
      options={[
        { to: "/team", label: "Panoramica", active: active === "overview" },
        { to: "/team/carico", label: "Carico di lavoro", active: active === "load" },
      ]}
    />
  );
}

export function Team() {
  const L = useLookups();
  const itemsQ = useItems("active");
  const today = todayISO();
  const week = startOfWeek(today);
  const time = useTime({ from: week, to: addDays(week, 6) });
  const [person, setPerson] = useSticky("team-persona", "all");
  const items = itemsQ.data ?? [];
  const load = useMemo(() => computeWorkload(items, [week]), [items, week]);

  const people = L.users.filter((u) => u.active && (person === "all" || u.id === Number(person)));

  return (
    <>
      <PageHeader title="Team" actions={<TeamTabs active="overview" />} />
      <div className="mb-4">
        <FilterSelect
          label="Persona"
          value={person}
          onChange={setPerson}
          options={[{ value: "all", label: `Tutti (${L.activeUsers.length})` }, ...L.activeUsers.map((u) => ({ value: String(u.id), label: u.name }))]}
        />
      </div>
      <Card>
        {itemsQ.isLoading ? (
          <Loading />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-body-md">
              <thead className="border-b border-line bg-bg">
                <tr>
                  <th className="th">Persona</th>
                  <th className="th">Carico</th>
                  <th className="th text-right">In corso</th>
                  <th className="th text-right">In arrivo</th>
                  <th className="th text-right">Scaduti</th>
                  <th className="th text-right">Pianificate (sett.)</th>
                  <th className="th text-right">Registrate (sett.)</th>
                  <th className="th text-right">Azioni</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {people.map((u) => {
                  const own = items.filter((i) => involves(i, u.id) && i.status !== "inbox");
                  const activeNow = own.filter((i) => ["in_progress", "waiting", "blocked"].includes(i.status) || (i.start_date ?? "9") <= today);
                  const upcoming = own.filter((i) => !activeNow.includes(i));
                  const overdue = own.filter((i) => isOverdue(i, today));
                  const blocked = own.filter((i) => i.status === "blocked");
                  const w = loadOf(load, u.id, week);
                  const logged = (time.data ?? []).filter((t) => t.user_id === u.id).reduce((s, t) => s + t.hours, 0);
                  const over = w.hours > u.capacity_hours;
                  return (
                    <tr key={u.id} className="hover:bg-bg">
                      <td className="td">
                        <div className="flex items-center gap-3">
                          <Avatar user={u} size={34} />
                          <div>
                            <div className="font-medium">{u.name}</div>
                            <div className="text-body-sm text-muted">
                              {u.title || "—"} · {ROLE_LABEL[u.role]}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="td">
                        <div className="flex flex-wrap gap-1">
                          {over ? (
                            <Pill className="bg-danger-bg text-danger-text">Sovraccarico</Pill>
                          ) : w.hours >= u.capacity_hours * 0.85 ? (
                            <Pill className="bg-warning-bg text-warning-text">Quasi pieno</Pill>
                          ) : (
                            <Pill className="bg-success-bg text-success-text">Disponibile</Pill>
                          )}
                          {blocked.length > 0 && <Pill className="bg-subtle text-subtle-fg">{blocked.length} bloccati</Pill>}
                        </div>
                      </td>
                      <td className="td text-right tabular-nums">{activeNow.length}</td>
                      <td className="td text-right tabular-nums">{upcoming.length}</td>
                      <td className={`td text-right tabular-nums ${overdue.length ? "font-medium text-danger" : ""}`}>{overdue.length}</td>
                      <td className={`td text-right tabular-nums ${over ? "font-medium text-danger" : ""}`}>
                        {fmtHours(w.hours)} / {u.capacity_hours} h{w.unestimated ? <span className="text-muted"> + {w.unestimated} n.s.</span> : null}
                      </td>
                      <td className="td text-right tabular-nums">{fmtHours(logged)}</td>
                      <td className="td text-right">
                        <Link to={`/lavori?responsabile=${u.id}`} className="text-body-sm font-medium text-primary">
                          Vedi lavori
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <p className="mt-3 text-label-sm text-muted">
        Le ore pianificate sono le ore rimanenti delle stime, distribuite sui giorni lavorativi fino alla scadenza. n.s. = lavori non stimati.
      </p>
    </>
  );
}
