// Inserimento in una riga: «Talenti: cambio telefono interno 200, infrastruttura, alta» crea un lavoro per il cliente
// Talenti, con categoria e priorità (lib/quickOptions.ts). Mentre si scrive si vede quale cliente è stato riconosciuto;
// prima dei due punti compaiono i clienti che iniziano così, dopo una virgola le categorie e le priorità: frecce e
// Invio (o Tab, o un clic) le scrivono. Un cliente sconosciuto si crea dal menu del pulsante «Aggiungi».

import { useRef, useState } from "react";
import { AlertTriangle, Building2, ChevronDown, Flag, Plus, Shapes } from "lucide-react";
import { api, type Status, type WorkItem } from "../lib/api";
import { useCategories, useLookups } from "../lib/hooks";
import { PRIORITY_LABEL } from "../lib/labels";
import { parseCustomerPrefix, suggestCustomers } from "../lib/customerPrefix";
import { applyQuickOption, parseQuickOptions, suggestQuickOptions } from "../lib/quickOptions";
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
  const cats = useCategories();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState(false);
  const opts = parseQuickOptions(text, cats.all);
  const match = customerId ? ({ kind: "none" } as const) : parseCustomerPrefix(opts.main, L.customers);
  const input = useRef<HTMLInputElement>(null);
  const [hi, setHi] = useState(-1);
  const [hideSuggest, setHideSuggest] = useState(false);
  // Un elenco solo: clienti prima dei due punti, categorie e priorità dopo una virgola.
  const suggestions: { id: string; label: string; kind: "customer" | "category" | "priority"; apply: () => string }[] = hideSuggest
    ? []
    : text.includes(",")
      ? suggestQuickOptions(text, cats.all).map((o) => ({
          id: `${o.kind}-${o.key}`,
          label: o.label,
          kind: o.kind,
          apply: () => applyQuickOption(text, o) + ", ",
        }))
      : customerId
        ? []
        : suggestCustomers(text, L.activeCustomers).map((c) => ({
            id: `c-${c.id}`,
            label: c.name,
            kind: "customer" as const,
            apply: () => `${c.name}: `,
          }));
  const pick = (sug: { apply: () => string }) => {
    setText(sug.apply());
    setHi(-1);
    input.current?.focus();
  };
  const blocked = opts.errors.length > 0;

  const create = async (how: { newCustomer?: string } = {}) => {
    const t = opts.main.trim();
    if (!t || busy || blocked) return;
    setMenu(false);
    setBusy(true);
    try {
      let customer_id: number | null = customerId ?? null;
      let title = t;
      if (match.kind === "customer") {
        customer_id = match.customer.id;
        title = match.title;
      } else if (match.kind === "unknown" && how.newCustomer) {
        customer_id = (await api.post<{ id: number }>("/customers", { name: how.newCustomer })).id;
        title = match.title;
      }
      const item = await api.post<WorkItem>("/work-items", {
        title,
        status,
        category: opts.category ?? category,
        customer_id,
        ...fields,
        ...(opts.priority ? { priority: opts.priority } : {}),
      });
      setText("");
      await onCreated?.(item);
      const who = L.customer(customer_id)?.name ?? (how.newCustomer || null);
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
          aria-controls="quickadd-suggerimenti"
          aria-autocomplete="list"
          aria-invalid={blocked || undefined}
          aria-activedescendant={hi >= 0 ? `quickadd-${suggestions[hi]?.id}` : undefined}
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
                pick(suggestions[Math.max(hi, 0)]);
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
        {!compact &&
          (match.kind === "unknown" ? (
            // Cliente sconosciuto: il pulsante apre la scelta tra salvare così e creare prima il cliente.
            <div className="relative">
              <Button
                type="button"
                variant="primary"
                disabled={!opts.main.trim() || busy || blocked}
                aria-haspopup="menu"
                aria-expanded={menu}
                onClick={() => setMenu((m) => !m)}
              >
                {buttonLabel} <ChevronDown size={15} />
              </Button>
              {menu && (
                <>
                  <div className="fixed inset-0 z-20" onClick={() => setMenu(false)} />
                  <div role="menu" className="absolute right-0 z-30 mt-1 w-72 rounded-md border border-line bg-surface p-1 shadow-lg">
                    <button
                      type="button"
                      role="menuitem"
                      className="flex w-full flex-col rounded px-3 py-2 text-left hover:bg-subtle"
                      onClick={() => void create({ newCustomer: match.name })}
                    >
                      <span className="font-medium">Crea cliente e aggiungi</span>
                      <span className="text-body-sm text-muted">
                        Nuovo cliente «{match.name}», titolo «{match.title}»
                      </span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="flex w-full flex-col rounded px-3 py-2 text-left hover:bg-subtle"
                      onClick={() => void create()}
                    >
                      <span className="font-medium">{buttonLabel}</span>
                      <span className="text-body-sm text-muted">Senza cliente, con il testo così com'è</span>
                    </button>
                  </div>
                </>
              )}
            </div>
          ) : (
            <Button variant="primary" disabled={!opts.main.trim() || busy || blocked}>
              {buttonLabel}
            </Button>
          ))}
      </form>
      {suggestions.length > 0 && (
        <div className="relative">
          <ul
            id="quickadd-suggerimenti"
            role="listbox"
            aria-label={suggestions[0].kind === "customer" ? "Clienti" : "Categorie e priorità"}
            className="absolute top-1 left-0 z-20 w-full max-w-sm overflow-hidden rounded-md border border-line bg-surface py-1 shadow-lg"
          >
            {suggestions.map((c, i) => {
              const Icon = c.kind === "customer" ? Building2 : c.kind === "category" ? Shapes : Flag;
              return (
                <li
                  key={c.id}
                  id={`quickadd-${c.id}`}
                  role="option"
                  aria-selected={i === hi}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    pick(c);
                  }}
                  className={cx(
                    "flex cursor-pointer items-center gap-2 px-3 py-1.5 text-body-md",
                    i === hi ? "bg-primary/10" : "hover:bg-subtle",
                  )}
                >
                  <Icon size={14} className="shrink-0 text-muted" />
                  <span className="truncate">{c.label}</span>
                  {c.kind !== "customer" && (
                    <span className="ml-auto text-label-sm text-muted">{c.kind === "category" ? "categoria" : "priorità"}</span>
                  )}
                </li>
              );
            })}
            <li className="border-t border-line px-3 pt-1.5 pb-1 text-label-sm text-muted" aria-hidden>
              Frecce e Invio o Tab per scegliere · Esc per chiudere
            </li>
          </ul>
        </div>
      )}
      {/* Promemoria del formato, finché il campo è vuoto. */}
      {!compact && !text.trim() && (
        <p className="mt-1 px-2 text-body-sm text-muted">
          {customerId ? "Cosa fare, categoria, priorità" : "Cliente: cosa fare, categoria, priorità"}
        </p>
      )}
      {blocked && (
        <p className="mt-1 flex flex-wrap items-center gap-1.5 px-2 text-body-sm text-danger" role="alert">
          <AlertTriangle size={13} /> {opts.errors.join(" · ")}
        </p>
      )}
      {!blocked && text.trim() && (opts.category || opts.priority) && (
        <p className="mt-1 flex flex-wrap items-center gap-1.5 px-2 text-body-sm text-muted">
          {opts.category && (
            <>
              <Shapes size={13} /> <span className="font-medium text-fg">{cats.name(opts.category)}</span>
            </>
          )}
          {opts.priority && (
            <>
              <Flag size={13} /> priorità <span className="font-medium text-fg">{PRIORITY_LABEL[opts.priority].toLowerCase()}</span>
            </>
          )}
        </p>
      )}
      {text.trim() && match.kind === "customer" && (
        <p className="mt-1 flex items-center gap-1.5 px-2 text-body-sm text-muted">
          <Building2 size={13} /> Cliente <span className="font-medium text-fg">{match.customer.name}</span> · titolo «{match.title}»
        </p>
      )}
      {text.trim() && match.kind === "unknown" && (
        <p className="mt-1 flex flex-wrap items-center gap-1.5 px-2 text-body-sm text-muted">
          <Building2 size={13} /> «{match.name}» non è un cliente.{" "}
          {compact ? (
            <>
              <button
                type="button"
                className="font-medium text-primary hover:underline"
                onClick={() => void create({ newCustomer: match.name })}
              >
                Crea il cliente e aggiungi
              </button>
              oppure premi Invio per salvare il testo così com'è.
            </>
          ) : (
            <>Scegli dal pulsante «{buttonLabel}»: crearlo o salvare il testo così com'è.</>
          )}
        </p>
      )}
    </div>
  );
}
