import { useEffect, useRef, type ButtonHTMLAttributes, type CSSProperties, type ReactNode } from "react";
import { Link } from "react-router";
import {
  X,
  AlertCircle,
  CalendarClock,
  CircleDot,
  Hourglass,
  Ban,
  CheckCircle2,
  XCircle,
  Inbox,
  PauseCircle,
  TriangleAlert,
  createLucideIcon,
  type LucideIcon,
} from "lucide-react";
import type { Category, Priority, ProjectStatus, Status, User } from "../lib/api";
import {
  categoryColor,
  PRIORITY_CLASS,
  PRIORITY_LABEL,
  PROJECT_STATUS_CLASS,
  PROJECT_STATUS_LABEL,
  STATUS_CLASS,
  STATUS_LABEL,
  initials,
  personColor,
} from "../lib/labels";
import { useCategories } from "../lib/hooks";

export function cx(...c: (string | false | null | undefined)[]) {
  return c.filter(Boolean).join(" ");
}

// ---------------------------------------------------------------- bottoni

type Variant = "primary" | "secondary" | "ghost" | "danger" | "destructive";
const VARIANT: Record<Variant, string> = {
  primary: "bg-primary-solid text-white hover:bg-primary-solid-hover border border-primary-solid",
  secondary: "bg-surface text-fg border border-line hover:bg-subtle",
  ghost: "text-subtle-fg hover:bg-subtle hover:text-fg border border-transparent",
  danger: "bg-surface text-danger border border-line hover:bg-danger-bg",
  destructive: "bg-danger text-white border border-danger hover:brightness-95",
};

export function Button({
  variant = "secondary",
  size = "md",
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: "sm" | "md" }) {
  return (
    <button
      {...props}
      className={cx(
        // active: risposta appena il dito tocca, non quando si alza.
        "inline-flex items-center justify-center gap-1.5 rounded-md font-medium whitespace-nowrap transition-[color,background-color,border-color,transform] duration-150 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100",
        size === "sm" ? "px-2.5 py-1 text-body-sm" : "px-3.5 py-2 text-body-md",
        VARIANT[variant],
        className,
      )}
    />
  );
}

// ---------------------------------------------------------------- badge

export function Pill({ className, children, style }: { className?: string; children: ReactNode; style?: CSSProperties }) {
  return (
    <span
      style={style}
      className={cx("inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-label-sm font-medium whitespace-nowrap", className)}
    >
      {children}
    </span>
  );
}

export function CategoryBadge({ c }: { c: Category }) {
  const cat = useCategories().get(c);
  const col = categoryColor(cat?.color);
  // Nel tema scuro la tinta chiara diventerebbe la cosa più accesa della riga: lì vale .cat-pill in index.css.
  return (
    <Pill className="cat-pill" style={{ "--cat-bg": col.bg, "--cat-fg": col.text, "--cat-bar": col.bar } as CSSProperties}>
      {cat?.name ?? c}
    </Pill>
  );
}

export const STATUS_ICON: Record<Status, LucideIcon> = {
  inbox: Inbox,
  planned: CalendarClock,
  in_progress: CircleDot,
  waiting: Hourglass,
  blocked: Ban,
  done: CheckCircle2,
  cancelled: XCircle,
};

export function StatusBadge({ s }: { s: Status }) {
  const Icon = STATUS_ICON[s];
  return (
    <Pill className={STATUS_CLASS[s]}>
      <Icon size={13} strokeWidth={2.2} />
      {STATUS_LABEL[s]}
    </Pill>
  );
}

/** Tre barre crescenti, le prime `n` piene e le altre appena accennate: più barre piene = più importante. */
const bars = (name: string, n: number) =>
  createLucideIcon(
    name,
    [
      [3, 14, 6],
      [10, 9, 11],
      [17, 4, 16],
    ].map(([x, y, h], i) => [
      "rect",
      { key: `b${i}`, x, y, width: 4.5, height: h, rx: 1.2, fill: "currentColor", stroke: "none", opacity: i < n ? 1 : 0.25 },
    ]),
  );

/**
 * Priorità: barre piene come le tacche del segnale (3 = alta, 2 = normale, 1 = bassa) e il triangolo d'avviso per
 * l'urgente. Non si confondono con frecce o menu a tendina anche quando l'icona è da sola.
 */
export const PRIORITY_ICON: Record<Priority, LucideIcon> = {
  urgent: TriangleAlert,
  high: bars("PriorityHigh", 3),
  normal: bars("PriorityNormal", 2),
  low: bars("PriorityLow", 1),
};

/** Chip della priorità senza testo (tabelle strette), con il nome per i lettori di schermo e al passaggio del mouse. */
export function PriorityIcon({ p, className }: { p: Priority; className?: string }) {
  const Icon = PRIORITY_ICON[p];
  return (
    <span
      title={PRIORITY_LABEL[p]}
      className={cx("inline-flex size-6 shrink-0 items-center justify-center rounded-md", PRIORITY_CLASS[p], className)}
    >
      <Icon size={15} strokeWidth={2.4} aria-hidden />
      <span className="sr-only">{PRIORITY_LABEL[p]}</span>
    </span>
  );
}

/** Legenda delle icone di priorità, per le tabelle che mostrano solo l'icona. */
export function PriorityLegend({ className }: { className?: string }) {
  return (
    <div className={cx("flex flex-wrap items-center gap-x-3 gap-y-1 text-body-sm text-muted", className)} aria-label="Legenda priorità">
      {(["urgent", "high", "normal", "low"] as Priority[]).map((p) => (
        <span key={p} className="inline-flex items-center gap-1.5 whitespace-nowrap">
          <PriorityIcon p={p} className="size-5" />
          {PRIORITY_LABEL[p]}
        </span>
      ))}
    </div>
  );
}

export function PriorityBadge({ p }: { p: Priority }) {
  const Icon = PRIORITY_ICON[p];
  return (
    <Pill className={PRIORITY_CLASS[p]}>
      <Icon size={13} strokeWidth={2.4} />
      {PRIORITY_LABEL[p]}
    </Pill>
  );
}

// ---------------------------------------------------------------- toni e sezioni

/** Toni pastello per icone di sezione: ogni gruppo di campi ha il suo colore, sempre lo stesso. */
export const TONE = {
  blue: "bg-primary-container text-on-primary-container",
  amber: "bg-warning-bg text-warning-text",
  green: "bg-success-bg text-success-text",
  violet: "bg-violet-bg text-violet-text",
  teal: "bg-teal-bg text-teal-text",
  slate: "bg-info-bg text-info-text",
  red: "bg-danger-bg text-danger-text",
} as const;
export type Tone = keyof typeof TONE;

export function IconTile({ icon: Icon, tone, size = 28 }: { icon: LucideIcon; tone: Tone; size?: number }) {
  return (
    <span className={cx("inline-flex shrink-0 items-center justify-center rounded-md", TONE[tone])} style={{ width: size, height: size }}>
      <Icon size={Math.round(size * 0.55)} strokeWidth={2} />
    </span>
  );
}

/** Gruppo di campi di un modulo, con titolo e icona colorata. */
export function FormSection({ icon, tone, title, children }: { icon: LucideIcon; tone: Tone; title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-3 flex items-center gap-2.5 text-body-md font-semibold">
        <IconTile icon={icon} tone={tone} />
        {title}
      </h3>
      <div className="form-grid">{children}</div>
    </section>
  );
}

export interface Choice<T extends string> {
  value: T;
  label: string;
  icon?: LucideIcon;
  /** Colore del simbolo quando la scelta non è selezionata. */
  fg?: string;
  /** Sfondo e testo quando è selezionata. */
  active?: string;
  /** Pallino colorato (es. il colore di una categoria). */
  dot?: string;
  /** Come `active`, ma con colori dati (es. quelli di una categoria). */
  activeStyle?: CSSProperties;
}

/** Scelta tra poche opzioni, tutte visibili: pulsanti con simbolo e colore al posto di un menu a tendina. */
export function ChoiceChips<T extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: Choice<T>[];
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1.5">
      {options.map((o) => {
        const on = o.value === value;
        const Icon = o.icon;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(o.value)}
            style={on ? o.activeStyle : undefined}
            className={cx(
              "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-body-sm font-medium transition-colors duration-150",
              on
                ? cx(o.active ?? "bg-primary-container text-on-primary-container", "border-current/30 shadow-sm")
                : "border-line bg-surface text-subtle-fg hover:border-line-strong hover:bg-subtle hover:text-fg",
            )}
          >
            {Icon && <Icon size={14} strokeWidth={2.2} className={on ? undefined : o.fg} />}
            {o.dot && <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: o.dot }} aria-hidden />}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

const PROJECT_STATUS_ICON: Record<ProjectStatus, LucideIcon> = {
  planned: CalendarClock,
  active: CircleDot,
  on_hold: PauseCircle,
  done: CheckCircle2,
};

export function ProjectStatusBadge({ s }: { s: ProjectStatus }) {
  const Icon = PROJECT_STATUS_ICON[s];
  return (
    <Pill className={PROJECT_STATUS_CLASS[s]}>
      <Icon size={13} strokeWidth={2.2} />
      {PROJECT_STATUS_LABEL[s]}
    </Pill>
  );
}

// ---------------------------------------------------------------- avatar

export function Avatar({ user, name, size = 28 }: { user?: User | null; name?: string | null; size?: number }) {
  const n = user?.name ?? name ?? null;
  const c = n ? personColor(user ?? { id: n.length }) : null;
  return (
    <span
      title={n ?? "Non assegnato"}
      style={{ width: size, height: size, fontSize: Math.max(11, size * 0.38), ...(c ? { background: c.soft, color: c.text } : {}) }}
      className={cx(
        "inline-flex shrink-0 items-center justify-center rounded-full font-semibold",
        !n && "border border-dashed border-line-strong bg-surface text-muted",
      )}
    >
      {n ? initials(n) : "?"}
    </span>
  );
}

/** Responsabile, con «+N» per gli eventuali collaboratori. */
export function Person({
  user,
  empty = "Non assegnato",
  others,
}: {
  user?: User | null;
  empty?: string;
  others?: (User | null | undefined)[];
}) {
  const more = (others ?? []).filter((u): u is User => !!u);
  const tail = more.length > 0 && (
    <span
      className="rounded-full bg-subtle px-1.5 text-label-sm text-subtle-fg"
      title={`Collaboratori: ${more.map((u) => u.name).join(", ")}`}
    >
      +{more.length}
    </span>
  );
  if (!user)
    return (
      <span className="inline-flex items-center gap-2 whitespace-nowrap">
        <span className="text-muted italic">{empty}</span>
        {tail}
      </span>
    );
  return (
    <span className="inline-flex items-center gap-2 whitespace-nowrap">
      <Avatar user={user} size={22} />
      {user.name}
      {tail}
    </span>
  );
}

// ---------------------------------------------------------------- layout di pagina

export function PageHeader({
  title,
  count,
  description,
  actions,
}: {
  title: ReactNode;
  count?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        <h1 className="flex items-center gap-3 text-headline-lg font-semibold">
          {title}
          {count !== undefined && (
            <span className="rounded-full bg-subtle px-2 py-0.5 text-label-sm font-medium text-subtle-fg">{count}</span>
          )}
        </h1>
        {description && <p className="mt-1 max-w-3xl text-body-md text-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Card({
  title,
  actions,
  children,
  className,
  bodyClass,
  icon,
  tone = "slate",
}: {
  title?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClass?: string;
  /** Icona colorata davanti al titolo, per riconoscere il riquadro a colpo d'occhio. */
  icon?: LucideIcon;
  tone?: Tone;
}) {
  return (
    <section className={cx("card min-w-0", className)}>
      {title && (
        <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
          <h2 className="flex min-w-0 items-center gap-2 text-title-sm font-semibold">
            {icon && <IconTile icon={icon} tone={tone} size={24} />}
            {title}
          </h2>
          {actions}
        </div>
      )}
      <div className={bodyClass}>{children}</div>
    </section>
  );
}

/**
 * Pagina o riquadro vuoto: dice perché è vuoto e cosa si può fare (`title` in evidenza, il testo sotto e,
 * se c'è, il pulsante per partire).
 */
export function Empty({ children, icon, title, action }: { children?: ReactNode; icon?: ReactNode; title?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-10 text-center text-body-md text-muted">
      {icon && <span className="mb-1 text-line-strong">{icon}</span>}
      {title && <span className="text-title-md font-semibold text-fg">{title}</span>}
      {children && <span className="max-w-md">{children}</span>}
      {action && <span className="mt-2 flex flex-wrap justify-center gap-2">{action}</span>}
    </div>
  );
}

export function Loading() {
  return <div className="px-6 py-10 text-center text-body-md text-muted">Caricamento…</div>;
}

export function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <div className="flex items-start gap-2 rounded-md border border-danger/30 bg-danger-bg px-3 py-2 text-body-sm text-danger-text">
      <AlertCircle size={16} className="mt-px shrink-0" />
      {error instanceof Error ? error.message : String(error)}
    </div>
  );
}

export function Tabs<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: ReactNode }[];
}) {
  return (
    <div className="inline-flex rounded-md border border-line bg-subtle p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          onClick={() => onChange(o.value)}
          className={cx(
            "rounded-[5px] px-3 py-1 text-body-sm font-medium transition-colors",
            value === o.value ? "bg-surface text-fg shadow-sm" : "text-muted hover:text-fg",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function TabLinks({ options }: { options: { to: string; label: string; active: boolean }[] }) {
  return (
    <div className="inline-flex rounded-md border border-line bg-subtle p-0.5">
      {options.map((o) => (
        <Link
          key={o.to}
          to={o.to}
          className={cx(
            "rounded-[5px] px-3 py-1 text-body-sm font-medium transition-colors",
            o.active ? "bg-surface text-fg shadow-sm" : "text-muted hover:text-fg",
          )}
        >
          {o.label}
        </Link>
      ))}
    </div>
  );
}

/** Menu a tendina compatto per i filtri: "Categoria: Tutte". */
export function FilterSelect<T extends string>({
  label,
  value,
  onChange,
  options,
  icon: Icon,
  active,
}: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
  /** Simbolo davanti all'etichetta. */
  icon?: LucideIcon;
  /** Il filtro restringe l'elenco: si colora, per vedere subito quali filtri sono attivi. */
  active?: boolean;
}) {
  return (
    <label
      className={cx(
        "inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-md border py-1 pr-1 pl-2.5 text-body-sm focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/30",
        active ? "border-primary/40 bg-primary-container text-on-primary-container" : "border-line bg-surface",
      )}
    >
      {Icon && <Icon size={14} className={active ? undefined : "text-muted"} aria-hidden />}
      <span className={cx("shrink-0", !active && "text-muted")}>{label}:</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value as T)}
        className={cx(
          "min-w-0 max-w-full cursor-pointer truncate bg-transparent pr-1 font-medium outline-none",
          active ? "text-inherit" : "text-fg",
        )}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function Progress({
  value,
  className,
  tone = "bg-primary",
  color,
}: {
  value: number;
  className?: string;
  tone?: string;
  color?: string;
}) {
  return (
    <div className={cx("h-1.5 w-full overflow-hidden rounded-full bg-subtle", className)}>
      <div
        className={cx("h-full rounded-full", !color && tone)}
        style={{ width: `${Math.max(0, Math.min(100, value))}%`, backgroundColor: color }}
      />
    </div>
  );
}

// ---------------------------------------------------------------- modale

export function Modal({
  title,
  onClose,
  children,
  footer,
  width = "max-w-xl",
}: {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      // Ctrl+Invio (Cmd+Invio sul Mac) conferma: invia il modulo o preme il pulsante principale.
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && ref.current) {
        e.preventDefault();
        const form = ref.current.querySelector("form");
        if (form) form.requestSubmit();
        else ref.current.querySelector<HTMLButtonElement>("[data-submit]:not(:disabled)")?.click();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center overflow-y-auto bg-black/50 sm:items-start sm:p-4 sm:pt-[8vh]"
      onMouseDown={onClose}
    >
      <div
        ref={ref}
        className={cx("w-full rounded-t-xl bg-surface shadow-xl sm:rounded-xl", width)}
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
      >
        <div className="flex items-center justify-between border-b border-line px-5 py-4">
          <h2 className="text-headline-md font-semibold">{title}</h2>
          <button onClick={onClose} className="rounded p-1 text-muted hover:bg-subtle hover:text-fg" aria-label="Chiudi">
            <X size={18} />
          </button>
        </div>
        <div className="px-5 py-4">{children}</div>
        {footer && (
          <div className="flex flex-wrap justify-end gap-2 rounded-b-xl border-t border-line bg-bg/60 px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

export function Field({
  label,
  children,
  className,
  hint,
  icon: Icon,
  group,
}: {
  label: string;
  children: ReactNode;
  className?: string;
  hint?: ReactNode;
  /** Simbolo davanti all'etichetta, per trovare il campo a colpo d'occhio. */
  icon?: LucideIcon;
  /** Il contenuto è un gruppo di pulsanti: niente <label>, che al clic premerebbe il primo. */
  group?: boolean;
}) {
  const Tag = group ? "div" : "label";
  return (
    <Tag className={cx("block", className)}>
      <span className="label">
        <span className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5">
            {Icon && <Icon size={13} strokeWidth={2.2} className="shrink-0 text-muted" />}
            {label}
          </span>
          {hint && <span className="text-label-sm font-normal text-muted">{hint}</span>}
        </span>
      </span>
      {children}
    </Tag>
  );
}

export function Kpi({
  label,
  value,
  hint,
  tone,
  to,
  icon,
  iconTone = "slate",
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  tone?: string;
  to?: string;
  /** Icona colorata accanto all'etichetta, per riconoscere il numero senza leggerlo. */
  icon?: LucideIcon;
  iconTone?: Tone;
}) {
  const body = (
    <>
      <div className="flex items-center gap-2 text-label-sm font-medium text-muted">
        {icon && <IconTile icon={icon} tone={iconTone} size={22} />}
        {label}
      </div>
      <div className={cx("mt-1 text-[28px] leading-9 font-semibold tabular-nums", tone)}>{value}</div>
      {hint && <div className="mt-0.5 text-body-sm text-muted">{hint}</div>}
    </>
  );
  return to ? (
    <Link to={to} className="card block px-4 py-3 transition-colors hover:border-line-strong">
      {body}
    </Link>
  ) : (
    <div className="card px-4 py-3">{body}</div>
  );
}
