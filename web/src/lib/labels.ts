import type { Priority, ProjectStatus, Role, Status } from "./api";

/** Colori assegnabili alle categorie (stessi nomi accettati dal server). */
export const CATEGORY_COLORS: Record<string, { label: string; bg: string; text: string; bar: string }> = {
  blue: { label: "Blu", bg: "#dbeafe", text: "#1e40af", bar: "#3b82f6" },
  violet: { label: "Viola", bg: "#ede9fe", text: "#5b21b6", bar: "#8b5cf6" },
  teal: { label: "Verde acqua", bg: "#ccfbf1", text: "#115e59", bar: "#14b8a6" },
  slate: { label: "Grigio", bg: "#f1f5f9", text: "#334155", bar: "#94a3b8" },
  green: { label: "Verde", bg: "#dcfce7", text: "#166534", bar: "#22c55e" },
  amber: { label: "Ambra", bg: "#fef3c7", text: "#92400e", bar: "#f59e0b" },
  red: { label: "Rosso", bg: "#fee2e2", text: "#991b1b", bar: "#ef4444" },
  pink: { label: "Rosa", bg: "#fce7f3", text: "#9d174d", bar: "#ec4899" },
  orange: { label: "Arancione", bg: "#ffedd5", text: "#9a3412", bar: "#f97316" },
  cyan: { label: "Azzurro", bg: "#cffafe", text: "#155e75", bar: "#06b6d4" },
};
export const categoryColor = (color: string | undefined) => CATEGORY_COLORS[color ?? ""] ?? CATEGORY_COLORS.slate;

export const STATUS_LABEL: Record<Status, string> = {
  inbox: "Da smistare",
  planned: "Pianificato",
  in_progress: "In corso",
  waiting: "In attesa",
  blocked: "Bloccato",
  done: "Completato",
  cancelled: "Annullato",
};
export const STATUSES = Object.keys(STATUS_LABEL) as Status[];
export const ACTIVE_STATUSES: Status[] = ["inbox", "planned", "in_progress", "waiting", "blocked"];

export const STATUS_CLASS: Record<Status, string> = {
  inbox: "bg-subtle text-subtle-fg",
  planned: "bg-subtle text-subtle-fg",
  in_progress: "bg-info-bg text-info-text",
  waiting: "bg-warning-bg text-warning-text",
  blocked: "bg-danger-bg text-danger-text",
  done: "bg-success-bg text-success-text",
  cancelled: "bg-subtle text-muted line-through",
};

/** Colore delle barre nei Gantt. */
export const STATUS_BAR: Record<Status, string> = {
  inbox: "bg-line-strong",
  planned: "bg-[#93c5fd]",
  in_progress: "bg-primary",
  waiting: "bg-warning",
  blocked: "bg-danger",
  done: "bg-success",
  cancelled: "bg-line-strong",
};

export const PRIORITY_LABEL: Record<Priority, string> = {
  urgent: "Urgente",
  high: "Alta",
  normal: "Normale",
  low: "Bassa",
};
export const PRIORITIES = Object.keys(PRIORITY_LABEL) as Priority[];
export const PRIORITY_RANK: Record<Priority, number> = { urgent: 0, high: 1, normal: 2, low: 3 };

export const PRIORITY_CLASS: Record<Priority, string> = {
  urgent: "bg-danger-bg text-danger-text",
  high: "bg-warning-bg text-warning-text",
  normal: "bg-subtle text-subtle-fg",
  low: "bg-surface text-muted border border-line",
};

export const ROLE_LABEL: Record<Role, string> = {
  admin: "Amministratore",
  planner: "Pianificatore",
  member: "Membro",
};

export const PROJECT_STATUS_LABEL: Record<ProjectStatus, string> = {
  planned: "Pianificato",
  active: "Attivo",
  on_hold: "In pausa",
  done: "Concluso",
};

export const PROJECT_STATUS_CLASS: Record<ProjectStatus, string> = {
  planned: "bg-subtle text-subtle-fg",
  active: "bg-success-bg text-success-text",
  on_hold: "bg-warning-bg text-warning-text",
  done: "bg-primary-container text-on-primary-container",
};

/** La persona è coinvolta nel lavoro: responsabile o collaboratore. */
export function involves(i: { owner_id: number | null; collaborators?: number[] }, userId: number | null | undefined): boolean {
  return userId != null && (i.owner_id === userId || (i.collaborators ?? []).includes(userId));
}

export function itemCode(id: number) {
  // Gli elementi creati offline hanno un id provvisorio finché non arrivano al server.
  return id < 0 ? "EF-nuovo" : `EF-${id}`;
}

export function initials(name: string | undefined | null) {
  if (!name) return "?";
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

export function firstName(name: string | undefined | null) {
  return name?.trim().split(/\s+/)[0] ?? "";
}

export function shortName(name: string | undefined | null) {
  if (!name) return "—";
  const p = name.trim().split(/\s+/);
  return p.length > 1 ? `${p[0]} ${p[p.length - 1][0]}.` : p[0];
}
