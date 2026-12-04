import { useState } from "react";
import { useNavigate } from "react-router";
import { api, type Category, type Priority, type Status, type WorkItem } from "../lib/api";
import { useAction, useLookups, useCategories, useMe } from "../lib/hooks";
import { PRIORITIES, PRIORITY_LABEL, STATUSES, STATUS_LABEL, itemCode } from "../lib/labels";
import { Button, ErrorBox, Field, Modal } from "./ui";
import { toast } from "./toast";
import { MarkdownHint } from "./Markdown";
import { parseCustomerPrefix } from "../lib/customerPrefix";
import { draftFromRecurrence, RecurrenceField, recurrenceFromDraft, type RecurrenceDraft } from "./RecurrenceField";

export type WorkItemDraft = Partial<WorkItem> & { focusTitle?: string };

const num = (v: string) => (v === "" ? null : Number(v));

export function WorkItemForm({ draft, onClose }: { draft: WorkItemDraft; onClose: () => void }) {
  const editing = !!draft.id;
  const L = useLookups();
  const cats = useCategories();
  const navigate = useNavigate();
  const me = useMe().data;
  const [f, setF] = useState({
    title: draft.title ?? "",
    description: draft.description ?? "",
    category: (draft.category ?? cats.fallback) as Category,
    status: (draft.status ?? (draft.owner_id || draft.due_date ? "planned" : "inbox")) as Status,
    priority: (draft.priority ?? "normal") as Priority,
    owner_id: draft.owner_id ?? null,
    project_id: draft.project_id ?? null,
    customer_id: draft.customer_id ?? null,
    start_date: draft.start_date ?? "",
    due_date: draft.due_date ?? "",
    start_time: draft.start_time ?? "",
    due_time: draft.due_time ?? "",
    host: draft.host ?? "",
    external_ref: draft.external_ref ?? "",
    estimate_hours: draft.estimate_hours ?? null,
    tags: (draft.tags ?? []).join(", "),
  });
  const [rec, setRec] = useState<RecurrenceDraft>(() => draftFromRecurrence(draft.recurrence));
  const [newCustomer, setNewCustomer] = useState("");
  const anchor = f.due_date || f.start_date || null;
  // Il giorno del mese della serie resta quello salvato finché non cambiano data o frequenza.
  const keepDay = editing && anchor === (draft.due_date ?? draft.start_date ?? null);
  const recurrence = recurrenceFromDraft(rec, draft.recurrence, keepDay);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((s) => ({ ...s, [k]: v }));

  // «Talenti: cambio telefono» nel titolo: se il cliente non è stato scelto, lo si prende da lì.
  const prefix = !editing && !f.customer_id && !newCustomer.trim() ? parseCustomerPrefix(f.title, L.customers) : null;
  const save = useAction(async () => {
    let customer_id = f.customer_id;
    let title = f.title;
    if (prefix?.kind === "customer") {
      customer_id = prefix.customer.id;
      title = prefix.title;
    }
    if (newCustomer.trim()) {
      customer_id = (await api.post<{ id: number }>("/customers", { name: newCustomer.trim() })).id;
    }
    const body = {
      ...f,
      title,
      customer_id,
      start_date: f.start_date || null,
      due_date: f.due_date || null,
      start_time: (f.start_date && f.start_time) || null,
      due_time: (f.due_date && f.due_time) || null,
      host: f.host.trim() || null,
      external_ref: f.external_ref.trim() || null,
      recurrence,
      tags: f.tags
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean),
    };
    return editing ? api.patch<WorkItem>(`/work-items/${draft.id}`, body) : api.post<WorkItem>("/work-items", body);
  });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    save.mutate(undefined, {
      onSuccess: (item) => {
        onClose();
        toast(editing ? "Modifiche salvate" : `${itemCode(item.id)} creato`);
        if (!editing) navigate(`/lavori/${item.id}`);
      },
    });
  };

  return (
    <Modal
      title={editing ? `Modifica ${itemCode(draft.id!)}` : "Nuovo lavoro"}
      onClose={onClose}
      width="max-w-2xl"
      footer={
        <>
          <Button type="button" onClick={onClose}>
            Annulla
          </Button>
          <Button variant="primary" type="submit" form="work-form" disabled={save.isPending || !f.title.trim()} title="Ctrl+Invio">
            {editing ? "Salva modifiche" : "Crea lavoro"}
          </Button>
        </>
      }
    >
      <form id="work-form" onSubmit={submit} className="form-grid">
        <Field label="Titolo *" className="col-span-2">
          <input
            autoFocus
            className="input"
            value={f.title}
            onChange={(e) => set("title", e.target.value)}
            placeholder="Cosa bisogna fare? (es. «Talenti: cambio telefono interno 200»)"
          />
          {prefix?.kind === "customer" && (
            <span className="mt-1 block text-body-sm text-muted">
              Cliente <span className="font-medium text-fg">{prefix.customer.name}</span> riconosciuto dal titolo, che diventa «{prefix.title}».
            </span>
          )}
        </Field>
        <Field label="Categoria">
          <select className="input" value={f.category} onChange={(e) => set("category", e.target.value as Category)}>
            {cats.all
              .filter((c) => !c.archived || c.key === f.category)
              .map((c) => (
                <option key={c.key} value={c.key}>
                  {c.archived ? `${c.name} (archiviata)` : c.name}
                </option>
              ))}
          </select>
        </Field>
        <Field label="Priorità">
          <select className="input" value={f.priority} onChange={(e) => set("priority", e.target.value as Priority)}>
            {PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {PRIORITY_LABEL[p]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Stato">
          <select className="input" value={f.status} onChange={(e) => set("status", e.target.value as Status)}>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {STATUS_LABEL[s]}
              </option>
            ))}
          </select>
        </Field>
        <Field
          label="Responsabile"
          hint={
            me && f.owner_id !== me.id ? (
              <button type="button" className="text-primary hover:underline" onClick={() => set("owner_id", me.id)}>
                Assegna a me
              </button>
            ) : undefined
          }
        >
          <select className="input" value={f.owner_id ?? ""} onChange={(e) => set("owner_id", num(e.target.value))}>
            <option value="">Non assegnato</option>
            {L.activeUsers.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Progetto (facoltativo)">
          <select
            className="input"
            value={f.project_id ?? ""}
            onChange={(e) => {
              const p = L.project(num(e.target.value));
              setF((s) => ({ ...s, project_id: p?.id ?? null, customer_id: p?.customer_id ?? s.customer_id }));
            }}
          >
            <option value="">Nessun progetto</option>
            {L.projects
              .filter((p) => p.status !== "done" || p.id === f.project_id)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
          </select>
        </Field>
        <Field label="Cliente (facoltativo)">
          {newCustomer !== "" || L.activeCustomers.length === 0 ? (
            <input
              className="input"
              value={newCustomer}
              onChange={(e) => setNewCustomer(e.target.value)}
              placeholder="Nome del nuovo cliente"
            />
          ) : (
            <select
              className="input"
              value={f.customer_id ?? ""}
              onChange={(e) => (e.target.value === "__new" ? setNewCustomer(" ") : set("customer_id", num(e.target.value)))}
            >
              <option value="">Interno / nessun cliente</option>
              {L.customers
                .filter((c) => !c.archived || c.id === f.customer_id)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              <option value="__new">+ Nuovo cliente…</option>
            </select>
          )}
        </Field>
        <Field label="Inizio">
          <div className="grid grid-cols-[minmax(0,1fr)_6.5rem] gap-2">
            <input type="date" className="input min-w-0" value={f.start_date} onChange={(e) => set("start_date", e.target.value)} />
            <input
              type="time"
              className="input"
              aria-label="Ora di inizio"
              value={f.start_time}
              disabled={!f.start_date}
              onChange={(e) => set("start_time", e.target.value)}
            />
          </div>
        </Field>
        <Field label="Scadenza">
          <div className="grid grid-cols-[minmax(0,1fr)_6.5rem] gap-2">
            <input
              type="date"
              className="input min-w-0"
              value={f.due_date}
              min={f.start_date || undefined}
              onChange={(e) => set("due_date", e.target.value)}
            />
            <input
              type="time"
              className="input"
              aria-label="Ora di scadenza"
              value={f.due_time}
              disabled={!f.due_date}
              onChange={(e) => set("due_time", e.target.value)}
            />
          </div>
        </Field>
        <div className="col-span-2">
          <span className="label">Ripeti</span>
          <RecurrenceField value={rec} onChange={setRec} anchor={anchor} rule={recurrence} />
        </div>
        <Field label="Host / asset (facoltativo)">
          <input
            className="input font-mono"
            value={f.host}
            maxLength={200}
            onChange={(e) => set("host", e.target.value)}
            placeholder="srv-fs01, 10.0.1.12, fw-milano"
          />
        </Field>
        <Field label="Riferimento esterno (facoltativo)">
          <input
            className="input"
            value={f.external_ref}
            maxLength={200}
            onChange={(e) => set("external_ref", e.target.value)}
            placeholder="Ticket del cliente o del fornitore, o un indirizzo"
          />
        </Field>
        <Field label="Stima (ore)">
          <input
            type="number"
            min={0}
            step={0.5}
            className="input"
            value={f.estimate_hours ?? ""}
            onChange={(e) => set("estimate_hours", num(e.target.value))}
            placeholder="Non stimato"
          />
        </Field>
        <Field label="Tag (separati da virgola)">
          <input className="input" value={f.tags} onChange={(e) => set("tags", e.target.value)} placeholder="vpn, cliente" />
        </Field>
        <Field label="Descrizione" className="col-span-2" hint={<MarkdownHint />}>
          <textarea className="input min-h-28 font-[inherit]" value={f.description} onChange={(e) => set("description", e.target.value)} />
        </Field>
        <div className="col-span-2">
          <ErrorBox error={save.error} />
          {!editing && (
            <p className="text-body-sm text-muted">
              Per il backlog basta il titolo: responsabile, progetto, date e stima si possono aggiungere quando si pianifica.
            </p>
          )}
        </div>
      </form>
    </Modal>
  );
}
