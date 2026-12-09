// Celle modificabili delle tabelle: stato, priorità, responsabile e scadenza si cambiano con un clic sulla cella,
// senza aprire il lavoro. Si vede lo stesso badge di sempre; al passaggio del mouse compare la freccia che dice
// «si può cambiare». Sotto c'è un menu nativo (comodo anche da tastiera e da telefono). Ogni cambio si annulla dal
// messaggio di conferma.

import { useRef, type ReactNode } from "react";
import { CalendarPlus, ChevronDown, Plus, X } from "lucide-react";
import { api, type Priority, type Status, type WorkItem } from "../lib/api";
import { useLookups } from "../lib/hooks";
import { PRIORITIES, PRIORITY_LABEL, STATUSES, STATUS_LABEL, itemCode } from "../lib/labels";
import { changeItems } from "../lib/undo";
import { fmtDate } from "../lib/dates";
import { Avatar, Person, PriorityBadge, PriorityIcon, StatusBadge, cx } from "./ui";
import { dismissToast, toast } from "./toast";
import { DueDate } from "./WorkRefs";

/** Contenuto visibile + menu nativo trasparente sopra: il clic apre il menu. */
function Overlay({
  children,
  label,
  value,
  options,
  onChange,
  className,
  noChevron,
}: {
  children: ReactNode;
  noChevron?: boolean;
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (v: string) => void;
  className?: string;
}) {
  return (
    <span
      className={cx("group/cell relative inline-flex max-w-full items-center gap-1 rounded-md", className)}
      title={`${label}: clic per cambiare`}
    >
      {children}
      {!noChevron && (
        <ChevronDown
          size={13}
          className="shrink-0 text-muted opacity-0 transition-opacity group-hover/cell:opacity-100 group-focus-within/cell:opacity-100"
          aria-hidden
        />
      )}
      <select
        aria-label={label}
        className="absolute inset-0 h-full w-full cursor-pointer appearance-none opacity-0"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onClick={(e) => e.stopPropagation()}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </span>
  );
}

export function StatusCell({ item }: { item: WorkItem }) {
  return (
    <Overlay
      label={`Stato di ${itemCode(item.id)}`}
      value={item.status}
      options={STATUSES.map((s) => ({ value: s, label: STATUS_LABEL[s] }))}
      onChange={(v) => void changeItems([item], { status: v as Status }, STATUS_LABEL[v as Status].toLowerCase())}
    >
      <StatusBadge s={item.status} />
    </Overlay>
  );
}

/** Priorità: badge con il nome, oppure (iconOnly) solo il simbolo colorato, per le tabelle strette. */
export function PriorityCell({ item, iconOnly }: { item: WorkItem; iconOnly?: boolean }) {
  return (
    <Overlay
      noChevron={iconOnly}
      label={`Priorità di ${itemCode(item.id)}: ${PRIORITY_LABEL[item.priority]}`}
      value={item.priority}
      options={PRIORITIES.map((p) => ({ value: p, label: PRIORITY_LABEL[p] }))}
      onChange={(v) => void changeItems([item], { priority: v as Priority }, `priorità ${PRIORITY_LABEL[v as Priority].toLowerCase()}`)}
    >
      {iconOnly ? (
        <PriorityIcon p={item.priority} className="ring-primary/40 group-hover/cell:ring-2" />
      ) : (
        <PriorityBadge p={item.priority} />
      )}
    </Overlay>
  );
}

/** Responsabile; con hideOthers il «+N» dei collaboratori non compare (la tabella ha già la loro colonna). */
export function OwnerCell({ item, className, hideOthers }: { item: WorkItem; className?: string; hideOthers?: boolean }) {
  const L = useLookups();
  const owner = L.user(item.owner_id);
  // Chi è stato disattivato resta tra le scelte solo se è il responsabile attuale.
  const people = L.users.filter((u) => u.active || u.id === item.owner_id);
  return (
    <Overlay
      className={className}
      label={`Responsabile di ${itemCode(item.id)}`}
      value={item.owner_id ? String(item.owner_id) : ""}
      options={[{ value: "", label: "Non assegnato" }, ...people.map((u) => ({ value: String(u.id), label: u.name }))]}
      onChange={(v) => {
        const id = v ? Number(v) : null;
        void changeItems([item], { owner_id: id }, id ? `responsabile ${L.user(id)?.name}` : "senza responsabile");
      }}
    >
      {owner ? (
        <Person user={owner} others={hideOthers ? [] : (item.collaborators ?? []).map((c) => L.user(c))} />
      ) : (
        <span className="text-body-sm text-muted">Non assegnato</span>
      )}
    </Overlay>
  );
}

/**
 * Collaboratori: le iniziali di ciascuno (clic sulla × per toglierlo) e un «+» con il menu delle persone da
 * aggiungere. Ogni cambio si annulla dal messaggio di conferma.
 */
export function CollaboratorsCell({ item }: { item: WorkItem }) {
  const L = useLookups();
  const current = item.collaborators ?? [];
  const available = L.activeUsers.filter((u) => u.id !== item.owner_id && !current.includes(u.id));
  const set = async (ids: number[], what: string) => {
    try {
      await api.put(`/work-items/${item.id}/collaborators`, ids);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { tone: "error" });
      return;
    }
    let id = 0;
    id = toast(`${itemCode(item.id)}: ${what}`, {
      action: {
        label: "Annulla",
        onClick: () => {
          dismissToast(id);
          api
            .put(`/work-items/${item.id}/collaborators`, current)
            .then(() => toast("Modifica annullata", { tone: "info", ttl: 2500 }))
            .catch((e) => toast(e instanceof Error ? e.message : String(e), { tone: "error" }));
        },
      },
    });
  };
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap">
      {current.map((cid) => {
        const u = L.user(cid);
        const name = u?.name ?? "collaboratore";
        return (
          <span key={cid} className="group/c relative inline-flex">
            <Avatar user={u} size={24} />
            <button
              type="button"
              onClick={() =>
                void set(
                  current.filter((c) => c !== cid),
                  `tolto ${name}`,
                )
              }
              title={`Togli ${name}`}
              aria-label={`Togli ${name} dai collaboratori di ${itemCode(item.id)}`}
              className="absolute -top-1 -right-1 hidden size-3.5 items-center justify-center rounded-full bg-danger text-white group-hover/c:flex focus:flex"
            >
              <X size={9} strokeWidth={3} aria-hidden />
            </button>
          </span>
        );
      })}
      {available.length > 0 && (
        <span
          className="relative inline-flex size-6 items-center justify-center rounded-full border border-dashed border-line-strong text-muted hover:border-primary hover:text-primary"
          title="Aggiungi collaboratore"
        >
          <Plus size={13} aria-hidden />
          <select
            aria-label={`Aggiungi collaboratore a ${itemCode(item.id)}`}
            className="absolute inset-0 h-full w-full cursor-pointer appearance-none opacity-0"
            value=""
            onChange={(e) => {
              const id = Number(e.target.value);
              if (id) void set([...current, id], `aggiunto ${L.user(id)?.name ?? "collaboratore"}`);
            }}
          >
            <option value="">Aggiungi collaboratore…</option>
            {available.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>
        </span>
      )}
    </span>
  );
}

/** Scadenza: clic per scegliere il giorno dal calendario (che ha anche «Cancella» per toglierla). */
export function DueCell({ item }: { item: WorkItem }) {
  const ref = useRef<HTMLInputElement>(null);
  const open = () => {
    const el = ref.current;
    if (!el) return;
    try {
      el.showPicker();
    } catch {
      el.focus();
    }
  };
  return (
    <span className="group/cell relative inline-flex items-center gap-1">
      <button
        type="button"
        onClick={open}
        className="inline-flex items-center gap-1 rounded-md text-left hover:text-primary"
        title="Scadenza: clic per cambiare"
        aria-label={`Scadenza di ${itemCode(item.id)}: ${item.due_date ? fmtDate(item.due_date) : "nessuna"}. Cambia`}
      >
        {item.due_date ? (
          <DueDate item={item} />
        ) : (
          <span className="inline-flex items-center gap-1 text-muted">
            <CalendarPlus size={14} aria-hidden />
            <span className="opacity-0 transition-opacity group-hover/cell:opacity-100">Aggiungi</span>
          </span>
        )}
      </button>
      <input
        ref={ref}
        type="date"
        tabIndex={-1}
        aria-hidden
        className="pointer-events-none absolute bottom-0 left-0 h-0 w-0 opacity-0"
        value={item.due_date ?? ""}
        onChange={(e) => {
          const v = e.target.value || null;
          void changeItems([item], { due_date: v }, v ? `scadenza ${fmtDate(v)}` : "senza scadenza");
        }}
      />
    </span>
  );
}
