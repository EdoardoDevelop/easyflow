import { useEffect, useMemo, useState } from "react";
import { ask } from "../components/confirm";
import { CustomerTodos } from "../components/CustomerTodos";
import { Link, useSearchParams } from "react-router";
import { RepeatMark } from "../components/WorkRefs";
import { Building2, Mail, Phone, Plus, Search, Trash2, UserRound } from "lucide-react";
import { Avatar, Button, Empty, ErrorBox, Field, Modal, PageHeader, Pill, StatusBadge, Tabs } from "../components/ui";
import { api, type Customer } from "../lib/api";
import { fmtHours } from "../lib/dates";
import { useAction, useItems, useLookups, useMe } from "../lib/hooks";
import { itemCode } from "../lib/labels";

type Draft = Partial<Customer>;

const CLOSED = new Set(["done", "cancelled"]);

/** Anagrafica clienti: contatti, progetti, lavori e ore per ciascun cliente. */
export function CustomersPage() {
  const L = useLookups();
  const items = useItems("all").data ?? [];
  const [view, setView] = useState<"active" | "archived" | "all">("active");
  const [text, setText] = useState("");
  const [edit, setEdit] = useState<Draft | null>(null);
  // Arrivando dalla ricerca (/clienti?cliente=ID) si apre la scheda del cliente.
  const [sp, setSp] = useSearchParams();
  const todo = sp.get("vista") === "dafare";
  const wanted = Number(sp.get("cliente"));
  useEffect(() => {
    const c = wanted ? L.customer(wanted) : undefined;
    if (c) {
      setEdit(c);
      setSp({}, { replace: true });
    }
  }, [wanted, L, setSp]);

  const stats = useMemo(() => {
    const m = new Map<number, { projects: number; open: number; total: number; hours: number }>();
    const get = (id: number) => m.get(id) ?? m.set(id, { projects: 0, open: 0, total: 0, hours: 0 }).get(id)!;
    for (const p of L.projects) if (p.customer_id) get(p.customer_id).projects++;
    for (const i of items) {
      if (!i.customer_id) continue;
      const s = get(i.customer_id);
      s.total++;
      if (!CLOSED.has(i.status)) s.open++;
      s.hours += i.actual_hours;
    }
    return m;
  }, [L.projects, items]);

  const needle = text.trim().toLowerCase();
  const list = L.customers
    .filter((c) => (view === "all" ? true : view === "archived" ? c.archived : !c.archived))
    .filter((c) => !needle || [c.name, c.contact, c.email, c.phone, c.notes].some((v) => (v ?? "").toLowerCase().includes(needle)));
  const archivedCount = L.customers.filter((c) => c.archived).length;

  return (
    <>
      <PageHeader
        title="Clienti"
        description={
          todo
            ? "Le piccole cose da fare per ogni cliente, senza bisogno di un progetto."
            : "Anagrafica dei clienti con contatti, progetti e lavori collegati."
        }
        actions={
          <>
            <Tabs
              value={todo ? "dafare" : "anagrafica"}
              onChange={(v) => setSp(v === "dafare" ? { vista: "dafare" } : {}, { replace: true })}
              options={[
                { value: "anagrafica", label: "Anagrafica" },
                { value: "dafare", label: "Da fare" },
              ]}
            />
            <Button variant="primary" onClick={() => setEdit({})}>
              <Plus size={16} /> Nuovo cliente
            </Button>
          </>
        }
      />
      {todo ? (
        <>
          <div className="mb-4">
            <label className="relative">
              <Search size={15} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted" />
              <input
                className="input-sm w-72 !pl-8"
                placeholder="Cerca cliente o attività…"
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
            </label>
          </div>
          <CustomerTodos text={text} />
        </>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <Tabs
              value={view}
              onChange={setView}
              options={[
                { value: "active", label: `Attivi (${L.customers.length - archivedCount})` },
                { value: "archived", label: `Archiviati (${archivedCount})` },
                { value: "all", label: "Tutti" },
              ]}
            />
            <label className="relative">
              <Search size={15} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted" />
              <input
                className="input-sm w-72 !pl-8"
                placeholder="Cerca per nome, referente, email…"
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
            </label>
          </div>

          <div className="card overflow-x-auto">
            {list.length === 0 ? (
              <Empty icon={<Building2 size={28} />}>
                {L.customers.length ? "Nessun cliente corrisponde alla ricerca." : "Non ci sono ancora clienti."}
              </Empty>
            ) : (
              <table className="w-full text-body-md">
                <thead className="border-b border-line bg-bg">
                  <tr>
                    <th className="th">Cliente</th>
                    <th className="th">Contatti</th>
                    <th className="th text-right">Progetti</th>
                    <th className="th text-right">Lavori aperti</th>
                    <th className="th text-right">Lavori totali</th>
                    <th className="th text-right">Ore registrate</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {list.map((c) => {
                    const s = stats.get(c.id) ?? { projects: 0, open: 0, total: 0, hours: 0 };
                    return (
                      <tr key={c.id} className="cursor-pointer hover:bg-bg" onClick={() => setEdit(c)}>
                        <td className="td">
                          <div className="flex items-center gap-3">
                            <Avatar name={c.name} size={30} />
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 font-medium">
                                <button
                                  type="button"
                                  className="text-left font-medium hover:text-primary"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setEdit(c);
                                  }}
                                >
                                  {c.name}
                                </button>
                                {c.archived && <Pill className="bg-subtle text-subtle-fg">Archiviato</Pill>}
                              </div>
                              {c.contact && (
                                <div className="flex items-center gap-1 text-body-sm text-muted">
                                  <UserRound size={12} className="shrink-0" /> {c.contact}
                                </div>
                              )}
                            </div>
                          </div>
                        </td>
                        <td className="td text-body-sm">
                          {c.email && (
                            <a
                              href={`mailto:${c.email}`}
                              onClick={(e) => e.stopPropagation()}
                              className="flex items-center gap-1.5 hover:text-primary"
                            >
                              <Mail size={13} className="text-muted" /> {c.email}
                            </a>
                          )}
                          {c.phone && (
                            <a
                              href={`tel:${c.phone.replace(/\s+/g, "")}`}
                              onClick={(e) => e.stopPropagation()}
                              className="flex items-center gap-1.5 hover:text-primary"
                            >
                              <Phone size={13} className="text-muted" /> {c.phone}
                            </a>
                          )}
                          {!c.email && !c.phone && <span className="text-muted">—</span>}
                        </td>
                        <td className="td text-right tabular-nums">{s.projects}</td>
                        <td className="td text-right tabular-nums">
                          {s.open > 0 ? (
                            <span className="rounded-full bg-primary-container px-2 py-0.5 font-medium text-on-primary-container">
                              {s.open}
                            </span>
                          ) : (
                            <span className="text-muted">0</span>
                          )}
                        </td>
                        <td className="td text-right tabular-nums">{s.total}</td>
                        <td className="td text-right tabular-nums">{fmtHours(s.hours)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}
      {edit && <CustomerModal draft={edit} onClose={() => setEdit(null)} />}
    </>
  );
}

function CustomerModal({ draft, onClose }: { draft: Draft; onClose: () => void }) {
  const me = useMe().data!;
  const L = useLookups();
  const items = useItems("all").data ?? [];
  const editing = draft.id !== undefined;
  const [f, setF] = useState({
    name: draft.name ?? "",
    contact: draft.contact ?? "",
    email: draft.email ?? "",
    phone: draft.phone ?? "",
    notes: draft.notes ?? "",
    archived: draft.archived ?? false,
  });
  const set = (k: keyof typeof f, v: string | boolean) => setF((s) => ({ ...s, [k]: v }));
  const save = useAction(() => (editing ? api.patch(`/customers/${draft.id}`, f) : api.post("/customers", f)));
  const del = useAction(() => api.del(`/customers/${draft.id}`));

  const mine = editing ? items.filter((i) => i.customer_id === draft.id) : [];
  const open = mine.filter((i) => !CLOSED.has(i.status));
  const projects = editing ? L.projects.filter((p) => p.customer_id === draft.id) : [];
  const used = mine.length + projects.length > 0;

  return (
    <Modal
      title={editing ? draft.name : "Nuovo cliente"}
      onClose={onClose}
      footer={
        <>
          {editing && me.role !== "member" && (
            <Button
              variant="danger"
              className="mr-auto"
              disabled={used || del.isPending}
              title={used ? "Ha lavori o progetti collegati: puoi archiviarlo" : "Elimina il cliente"}
              onClick={async () =>
                (await ask({ title: `Eliminare il cliente «${draft.name}»?`, confirmLabel: "Elimina", danger: true })) &&
                del.mutate(undefined, { onSuccess: onClose })
              }
            >
              <Trash2 size={14} /> Elimina
            </Button>
          )}
          <Button onClick={onClose}>Annulla</Button>
          <Button
            variant="primary"
            disabled={!f.name.trim() || save.isPending}
            onClick={() => save.mutate(undefined, { onSuccess: onClose })}
          >
            {editing ? "Salva" : "Crea cliente"}
          </Button>
        </>
      }
    >
      <div className="form-grid">
        <Field label="Ragione sociale / nome" className="col-span-2">
          <input autoFocus className="input" value={f.name} onChange={(e) => set("name", e.target.value)} />
        </Field>
        <Field label="Referente">
          <input className="input" value={f.contact} onChange={(e) => set("contact", e.target.value)} />
        </Field>
        <Field label="Telefono">
          <input className="input" type="tel" value={f.phone} onChange={(e) => set("phone", e.target.value)} />
        </Field>
        <Field label="Email" className="col-span-2">
          <input className="input" type="email" value={f.email} onChange={(e) => set("email", e.target.value)} />
        </Field>
        <Field label="Note" className="col-span-2">
          <textarea
            className="input min-h-20"
            value={f.notes}
            onChange={(e) => set("notes", e.target.value)}
            placeholder="Indirizzo, orari, accessi, accordi…"
          />
        </Field>
        {editing && (
          <label className="col-span-2 flex items-start gap-2 rounded-md border border-line bg-bg p-3 text-body-md">
            <input type="checkbox" className="mt-0.5" checked={f.archived} onChange={(e) => set("archived", e.target.checked)} />
            <span>
              <span className="font-medium">Cliente archiviato</span>
              <span className="block text-body-sm text-muted">
                Non compare più tra i clienti selezionabili per nuovi lavori e progetti; lo storico resta.
              </span>
            </span>
          </label>
        )}
        {editing && (
          <div className="col-span-2 text-body-sm">
            <div className="label">
              {projects.length} progetti · {mine.length} lavori ({open.length} aperti)
            </div>
            {open.length > 0 && (
              <ul className="max-h-40 space-y-1 overflow-y-auto">
                {open.slice(0, 20).map((i) => (
                  <li key={i.id} className="flex items-center gap-2">
                    <span className="mono text-muted">{itemCode(i.id)}</span>
                    <Link to={`/lavori/${i.id}`} onClick={onClose} className="min-w-0 flex-1 truncate hover:text-primary">
                      {i.title}
                      <RepeatMark item={i} />
                    </Link>
                    <StatusBadge s={i.status} />
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        <div className="col-span-2">
          <ErrorBox error={save.error ?? del.error} />
        </div>
      </div>
    </Modal>
  );
}
