// Inserimento in una riga: «Talenti: cambio telefono interno 200» crea un lavoro per il cliente Talenti.
// Mentre si scrive si vede quale cliente è stato riconosciuto; un nome sconosciuto si può creare al volo. Prima dei
// due punti compaiono i clienti che iniziano così: frecce e Invio (o Tab, o un clic) scrivono «Cliente: ».

import { useRef, useState } from "react";
import type { Customer } from "../lib/api";
import { Building2, Plus } from "lucide-react";
import { api, type Status, type WorkItem } from "../lib/api";
import { useLookups } from "../lib/hooks";
import { parseCustomerPrefix, suggestCustomers } from "../lib/customerPrefix";
import { toast } from "./toast";
import { Button, cx } from "./ui";

export function QuickAdd({
  status,
  category,
  customerId,
  placeholder,
  buttonLabel = "Aggiungi",
  className,
  compact,
  fields,
  onCreated,
  autoFocus,
  onCancel,
}: {
  status: Status;
  category: string;
  /** Cliente già deciso (es. riga di un cliente): il prefisso «Cliente:» non serve. */
  customerId?: number;
  placeholder: string;
  buttonLabel?: string;
  className?: string;
  compact?: boolean;
  /** Altri campi del nuovo lavoro (es. responsabile). */
  fields?: Partial<WorkItem>;
  /** Dopo la creazione (es. aggiungerlo alla propria giornata). */
  onCreated?: (item: WorkItem) => void | Promise<void>;
  autoFocus?: boolean;
  /** Esc nel campo vuoto (es. chiudere l'inserimento in una colonna del Kanban). */
  onCancel?: () => void;
}) {
  const L = useLookups();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const match = customerId ? ({ kind: "none" } as const) : parseCustomerPrefix(text, L.customers);
  const input = useRef<HTMLInputElement>(null);
  const [hi, setHi] = useState(-1);
  const [hideSuggest, setHideSuggest] = useState(false);
  const suggestions = customerId || hideSuggest ? [] : suggestCustomers(text, L.activeCustomers);
  const pickCustomer = (c: Customer) => {
    setText(`${c.name}: `);
    setHi(-1);
    input.current?.focus();
  };

  const create = async (opts: { newCustomer?: string } = {}) => {
    const t = text.trim();
    if (!t || busy) return;
    setBusy(true);
    try {
      let customer_id: number | null = customerId ?? null;
      let title = t;
      if (match.kind === "customer") {
        customer_id = match.customer.id;
        title = match.title;
      } else if (match.kind === "unknown" && opts.newCustomer) {
        customer_id = (await api.post<{ id: number }>("/customers", { name: opts.newCustomer })).id;
        title = match.title;
      }
      const item = await api.post<WorkItem>("/work-items", { title, status, category, customer_id, ...fields });
      setText("");
      await onCreated?.(item);
      const who = L.customer(customer_id)?.name ?? (opts.newCustomer || null);
      toast(`«${item.title}» aggiunto${who ? ` per ${who}` : ""}`);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={className}>
      <form
        className={cx("flex items-center gap-2 rounded-md focus-within:ring-2 focus-within:ring-primary/40", compact ? "" : "card p-2")}
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <Plus size={compact ? 16 : 18} className="ml-2 shrink-0 text-muted" />
        <input
          className="min-w-0 flex-1 bg-transparent px-1 py-1.5 text-body-md outline-none"
          placeholder={placeholder}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setHi(-1);
            setHideSuggest(false);
          }}
          onBlur={() => setTimeout(() => setHi(-1), 150)}
          ref={input}
          role="combobox"
          aria-expanded={suggestions.length > 0}
          aria-controls="quickadd-clienti"
          aria-autocomplete="list"
          aria-activedescendant={hi >= 0 ? `quickadd-cliente-${suggestions[hi]?.id}` : undefined}
          onKeyDown={(e) => {
            if (suggestions.length > 0) {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const n = suggestions.length;
                setHi((h) => (e.key === "ArrowDown" ? (h + 1) % n : (h - 1 + n) % n));
                return;
              }
              if ((e.key === "Enter" && hi >= 0) || e.key === "Tab") {
                e.preventDefault();
                pickCustomer(suggestions[Math.max(hi, 0)]);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setHideSuggest(true);
                return;
              }
            }
            if (e.key === "Escape" && onCancel) {
              e.preventDefault();
              if (text) setText("");
              else onCancel();
            }
          }}
          autoFocus={autoFocus}
          aria-label={placeholder}
        />
        {!compact && (
          <Button variant="primary" disabled={!text.trim() || busy}>
            {buttonLabel}
          </Button>
        )}
      </form>
      {suggestions.length > 0 && (
        <div className="relative">
          <ul
            id="quickadd-clienti"
            role="listbox"
            aria-label="Clienti"
            className="absolute top-1 left-0 z-20 w-full max-w-sm overflow-hidden rounded-md border border-line bg-surface py-1 shadow-lg"
          >
            {suggestions.map((c, i) => (
              <li
                key={c.id}
                id={`quickadd-cliente-${c.id}`}
                role="option"
                aria-selected={i === hi}
                onMouseDown={(e) => {
                  e.preventDefault();
                  pickCustomer(c);
                }}
                className={cx(
                  "flex cursor-pointer items-center gap-2 px-3 py-1.5 text-body-md",
                  i === hi ? "bg-primary/10" : "hover:bg-subtle",
                )}
              >
                <Building2 size={14} className="shrink-0 text-muted" />
                <span className="truncate">{c.name}</span>
              </li>
            ))}
            <li className="border-t border-line px-3 pt-1.5 pb-1 text-label-sm text-muted" aria-hidden>
              Frecce e Invio o Tab per scegliere · Esc per chiudere
            </li>
          </ul>
        </div>
      )}
      {text.trim() && match.kind === "customer" && (
        <p className="mt-1 flex items-center gap-1.5 px-2 text-body-sm text-muted">
          <Building2 size={13} /> Cliente <span className="font-medium text-fg">{match.customer.name}</span> · titolo «{match.title}»
        </p>
      )}
      {text.trim() && match.kind === "unknown" && (
        <p className="mt-1 flex flex-wrap items-center gap-1.5 px-2 text-body-sm text-muted">
          <Building2 size={13} /> «{match.name}» non è un cliente.
          <button
            type="button"
            className="font-medium text-primary hover:underline"
            onClick={() => void create({ newCustomer: match.name })}
          >
            Crea il cliente «{match.name}» e aggiungi
          </button>
          oppure premi Invio per salvare il testo così com'è.
        </p>
      )}
    </div>
  );
}
