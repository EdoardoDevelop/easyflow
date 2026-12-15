import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { api, type Category, type Priority, type Status, type WorkItem } from "../lib/api";
import { useAction, useLookups, useCategories, useMe } from "../lib/hooks";
import {
  PRIORITIES,
  PRIORITY_CLASS,
  PRIORITY_FG,
  PRIORITY_LABEL,
  STATUSES,
  STATUS_CLASS,
  STATUS_FG,
  STATUS_LABEL,
  categoryColor,
  itemCode,
} from "../lib/labels";
import { Button, ChoiceChips, ErrorBox, Field, FormSection, PageHeader, PRIORITY_ICON, STATUS_ICON } from "./ui";
import {
  AlignLeft,
  Building2,
  CalendarClock,
  CalendarDays,
  CalendarPlus,
  CircleDot,
  FileText,
  Flag,
  FolderKanban,
  Link2,
  Repeat,
  Server,
  Shapes,
  Tags,
  Timer,
  Type,
  UserRound,
  Users,
  Wrench,
} from "lucide-react";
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
      // Nuovo lavoro: lo stato non si sceglie. Vale quello di chi apre il modulo (es. «Pianifica»), altrimenti
      // «Pianificato» se ha già una persona o una data, «Da fare» se no.
      status: editing || draft.status ? f.status : f.owner_id || f.due_date || f.start_date ? "planned" : "inbox",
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
        toast(editing ? "Modifiche salvate" : `${itemCode(item.id)} creato`);
        // La pagina «nuovo» lascia il posto a quella del lavoro: «indietro» non riapre un modulo già usato.
        navigate(`/lavori/${item.id}`, { replace: true });
      },
    });
  };
  // Esc annulla, Ctrl+Invio salva (come nella vecchia finestra).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !(e.target instanceof HTMLElement && e.target.closest("select"))) onClose();
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        (document.getElementById("work-form") as HTMLFormElement | null)?.requestSubmit();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const actions = (
    <>
      <Button type="button" onClick={onClose}>
        Annulla
      </Button>
      <Button variant="primary" type="submit" form="work-form" disabled={save.isPending || !f.title.trim()} title="Ctrl+Invio">
        {editing ? "Salva modifiche" : "Crea lavoro"}
      </Button>
    </>
  );

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title={editing ? `Modifica ${itemCode(draft.id!)}` : "Nuovo lavoro"}
        description="Basta il titolo: il resto si può completare anche dopo, nella pagina del lavoro."
        actions={<div className="hidden gap-2 sm:flex">{actions}</div>}
      />
      <div className="card p-5 sm:p-6">
        <form id="work-form" onSubmit={submit} className="space-y-7">
          <FormSection icon={FileText} tone="blue" title="Cosa">
            <Field label="Titolo *" icon={Type} className="col-span-2">
              <input
                autoFocus
                className="input"
                value={f.title}
                onChange={(e) => set("title", e.target.value)}
                placeholder="Cosa bisogna fare? (es. «Talenti: cambio telefono interno 200»)"
              />
              {prefix?.kind === "customer" && (
                <span className="mt-1 block text-body-sm text-muted">
                  Cliente <span className="font-medium text-fg">{prefix.customer.name}</span> riconosciuto dal titolo, che diventa «
                  {prefix.title}».
                </span>
              )}
            </Field>
            <Field label="Categoria" icon={Shapes} className="col-span-2" group>
              <ChoiceChips
                label="Categoria"
                value={f.category}
                onChange={(v) => set("category", v)}
                options={cats.all
                  .filter((c) => !c.archived || c.key === f.category)
                  .map((c) => {
                    const col = categoryColor(c.color);
                    return {
                      value: c.key,
                      label: c.archived ? `${c.name} (archiviata)` : c.name,
                      dot: col.bar,
                      activeStyle: { backgroundColor: col.bg, color: col.text },
                    };
                  })}
              />
            </Field>
            <Field label="Descrizione" icon={AlignLeft} className="col-span-2" hint={<MarkdownHint />}>
              <textarea
                className="input min-h-24 font-[inherit]"
                value={f.description}
                onChange={(e) => set("description", e.target.value)}
                placeholder="Dettagli, passi da seguire, note per i colleghi"
              />
            </Field>
          </FormSection>

          <FormSection icon={Flag} tone="amber" title={editing ? "Stato e priorità" : "Priorità"}>
            {editing && (
              <Field label="Stato" icon={CircleDot} className="col-span-2" group>
                <ChoiceChips
                  label="Stato"
                  value={f.status}
                  onChange={(v) => set("status", v)}
                  options={STATUSES.map((s) => ({
                    value: s,
                    label: STATUS_LABEL[s],
                    icon: STATUS_ICON[s],
                    fg: STATUS_FG[s],
                    active: STATUS_CLASS[s],
                  }))}
                />
              </Field>
            )}
            <Field label="Priorità" icon={Flag} className="col-span-2" group>
              <ChoiceChips
                label="Priorità"
                value={f.priority}
                onChange={(v) => set("priority", v)}
                options={PRIORITIES.map((p) => ({
                  value: p,
                  label: PRIORITY_LABEL[p],
                  icon: PRIORITY_ICON[p],
                  fg: PRIORITY_FG[p],
                  active: PRIORITY_CLASS[p],
                }))}
              />
            </Field>
          </FormSection>

          <FormSection icon={Users} tone="violet" title="Chi">
            <Field
              label="Responsabile"
              icon={UserRound}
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
            <Field label="Cliente (facoltativo)" icon={Building2}>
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
            <Field label="Progetto (facoltativo)" icon={FolderKanban}>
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
          </FormSection>

          <FormSection icon={CalendarDays} tone="green" title="Quando">
            <Field label="Inizio" icon={CalendarPlus}>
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
            <Field label="Scadenza" icon={CalendarClock}>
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
            <Field label="Ripeti" icon={Repeat} className="col-span-2" group>
              <RecurrenceField value={rec} onChange={setRec} anchor={anchor} rule={recurrence} />
            </Field>
          </FormSection>

          <FormSection icon={Wrench} tone="teal" title="Dettagli tecnici">
            <Field label="Host / asset (facoltativo)" icon={Server}>
              <input
                className="input font-mono"
                value={f.host}
                maxLength={200}
                onChange={(e) => set("host", e.target.value)}
                placeholder="srv-fs01, 10.0.1.12, fw-milano"
              />
            </Field>
            <Field label="Riferimento esterno (facoltativo)" icon={Link2}>
              <input
                className="input"
                value={f.external_ref}
                maxLength={200}
                onChange={(e) => set("external_ref", e.target.value)}
                placeholder="Ticket del cliente o del fornitore, o un indirizzo"
              />
            </Field>
            <Field label="Stima (ore)" icon={Timer}>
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
            <Field label="Tag (separati da virgola)" icon={Tags}>
              <input className="input" value={f.tags} onChange={(e) => set("tags", e.target.value)} placeholder="vpn, cliente" />
            </Field>
          </FormSection>

          <div>
            <ErrorBox error={save.error} />
            {!editing && (
              <p className="text-body-sm text-muted">
                Per le cose da fare basta il titolo: responsabile, progetto, date e stima si possono aggiungere quando si pianifica.
              </p>
            )}
          </div>
        </form>
      </div>
      {/* Sul telefono i pulsanti restano in fondo, sopra la barra delle schede. */}
      <div className="sticky bottom-20 mt-4 flex justify-end gap-2 sm:static sm:bottom-auto">{actions}</div>
    </div>
  );
}

/** Pagina «/lavori/nuovo»: i valori iniziali arrivano da chi la apre (es. progetto già scelto). */
export function NewWorkItemPage() {
  const navigate = useNavigate();
  const loc = useLocation();
  const draft = ((loc.state as { draft?: WorkItemDraft } | null)?.draft ?? {}) as WorkItemDraft;
  return <WorkItemForm key={loc.key} draft={draft} onClose={() => (loc.key !== "default" ? navigate(-1) : navigate("/lavori"))} />;
}
