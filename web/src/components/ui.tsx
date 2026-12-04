import { useEffect, useRef, type ButtonHTMLAttributes, type CSSProperties, type ReactNode } from "react";
import { Link } from "react-router";
import { X, AlertCircle, CalendarClock, Circle, CircleDot, Hourglass, Ban, CheckCircle2, XCircle, Inbox } from "lucide-react";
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
        "inline-flex items-center justify-center gap-1.5 rounded-md font-medium whitespace-nowrap transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50",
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
    <span style={style} className={cx("inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-label-sm font-medium whitespace-nowrap", className)}>
      {children}
    </span>
  );
}

export function CategoryBadge({ c }: { c: Category }) {
  const cat = useCategories().get(c);
  const col = categoryColor(cat?.color);
  return (
    <Pill style={{ backgroundColor: col.bg, color: col.text }}>
      {cat?.name ?? c}
    </Pill>
  );
}

const STATUS_ICON: Record<Status, typeof Circle> = {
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

export function PriorityBadge({ p }: { p: Priority }) {
  return (
    <Pill className={PRIORITY_CLASS[p]}>
      {p === "urgent" && <AlertCircle size={13} strokeWidth={2.4} />}
      {PRIORITY_LABEL[p]}
    </Pill>
  );
}

export const ProjectStatusBadge = ({ s }: { s: ProjectStatus }) => (
  <Pill className={PROJECT_STATUS_CLASS[s]}>{PROJECT_STATUS_LABEL[s]}</Pill>
);

// ---------------------------------------------------------------- avatar

const AVATAR_COLORS = [
  "bg-[#dbeafe] text-[#1e40af]",
  "bg-[#ede9fe] text-[#5b21b6]",
  "bg-[#ccfbf1] text-[#115e59]",
  "bg-[#fef3c7] text-[#92400e]",
  "bg-[#fce7f3] text-[#9d174d]",
  "bg-[#e0f2fe] text-[#075985]",
];

export function Avatar({ user, name, size = 28 }: { user?: User | null; name?: string | null; size?: number }) {
  const n = user?.name ?? name ?? null;
  const color = AVATAR_COLORS[(user?.id ?? (n?.length ?? 0)) % AVATAR_COLORS.length];
  return (
    <span
      title={n ?? "Non assegnato"}
      style={{ width: size, height: size, fontSize: Math.max(10, size * 0.38) }}
      className={cx(
        "inline-flex shrink-0 items-center justify-center rounded-full font-semibold",
        n ? color : "border border-dashed border-line-strong bg-surface text-muted",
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
    <span className="rounded-full bg-subtle px-1.5 text-label-sm text-subtle-fg" title={`Collaboratori: ${more.map((u) => u.name).join(", ")}`}>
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
}: {
  title?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClass?: string;
}) {
  return (
    <section className={cx("card", className)}>
      {title && (
        <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
          <h2 className="flex items-center gap-2 text-title-sm font-semibold">{title}</h2>
          {actions}
        </div>
      )}
      <div className={bodyClass}>{children}</div>
    </section>
  );
}

export function Empty({ children, icon }: { children: ReactNode; icon?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-10 text-center text-body-md text-muted">
      {icon}
      {children}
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
}: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
}) {
  return (
    <label className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface py-1 pr-1 pl-2.5 text-body-sm focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/30">
      <span className="text-muted">{label}:</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value as T)}
        className="cursor-pointer bg-transparent pr-1 font-medium text-fg outline-none"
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

export function Progress({ value, className, tone = "bg-primary", color }: { value: number; className?: string; tone?: string; color?: string }) {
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

export function Field({ label, children, className, hint }: { label: string; children: ReactNode; className?: string; hint?: ReactNode }) {
  return (
    <label className={cx("block", className)}>
      <span className="label flex items-baseline justify-between gap-2">
        {label}
        {hint && <span className="text-label-sm font-normal text-muted">{hint}</span>}
      </span>
      {children}
    </label>
  );
}

export function Kpi({
  label,
  value,
  hint,
  tone,
  to,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  tone?: string;
  to?: string;
}) {
  const body = (
    <>
      <div className="text-label-sm font-medium text-muted">{label}</div>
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
