import type { Priority, ProjectStatus, Role, Status } from "./api";

/** Colori assegnabili alle categorie (stessi nomi accettati dal server). */
export const CATEGORY_COLORS: Record<string, { label: string; bg: string; text: string; bar: string }> = {
  blue: { label: "Blu", bg: "#e3ebf3", text: "#36506a", bar: "#8fa9c2" },
  violet: { label: "Viola", bg: "#eeeaf5", text: "#56477d", bar: "#a898c8" },
  teal: { label: "Verde acqua", bg: "#e1f1ed", text: "#2d5d55", bar: "#86b9ad" },
  slate: { label: "Grigio", bg: "#f0f0ef", text: "#3f3f46", bar: "#a1a1aa" },
  green: { label: "Verde", bg: "#e4f1e8", text: "#2e5a3e", bar: "#8cc0a0" },
  amber: { label: "Ambra", bg: "#faf0dc", text: "#74501a", bar: "#e0bb7a" },
  red: { label: "Rosso", bg: "#f9e4e2", text: "#883631", bar: "#dc9a95" },
  pink: { label: "Rosa", bg: "#f8e6ee", text: "#7f3a58", bar: "#d9a0b9" },
  orange: { label: "Arancione", bg: "#fbebdf", text: "#7d4422", bar: "#e3aa84" },
  cyan: { label: "Azzurro", bg: "#e2f0f3", text: "#2f5965", bar: "#8ec0cc" },
};
export const categoryColor = (color: string | undefined) => CATEGORY_COLORS[color ?? ""] ?? CATEGORY_COLORS.slate;

export const STATUS_LABEL: Record<Status, string> = {
  inbox: "Da fare",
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
  planned: "bg-violet-bg text-violet-text",
  in_progress: "bg-primary-container text-on-primary-container",
  waiting: "bg-warning-bg text-warning-text",
  blocked: "bg-danger-bg text-danger-text",
  done: "bg-success-bg text-success-text",
  cancelled: "bg-subtle text-muted line-through",
};

/** Colore del solo simbolo di uno stato (su sfondo neutro). */
export const STATUS_FG: Record<Status, string> = {
  inbox: "text-muted",
  planned: "text-violet",
  in_progress: "text-primary",
  waiting: "text-warning",
  blocked: "text-danger",
  done: "text-success",
  cancelled: "text-muted",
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

/** Colore del solo simbolo di una priorità (su sfondo neutro). */
export const PRIORITY_FG: Record<Priority, string> = {
  urgent: "text-danger",
  high: "text-warning",
  normal: "text-muted",
  low: "text-muted",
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
  planned: "bg-violet-bg text-violet-text",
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

/**
 * Colori delle persone (Impostazioni → Persone e ruoli). `soft`/`text` per il cerchio con le iniziali nell'app,
 * `solid` per lo schermo in ufficio (pieno, testo bianco, leggibile da lontano su tema scuro e chiaro).
 * Le chiavi sono le stesse che il server accetta (`PERSON_COLORS` in server/src/api.rs).
 */
export const PERSON_COLORS: Record<string, { label: string; soft: string; text: string; solid: string }> = {
  blue: { label: "Blu", soft: "#dbeafe", text: "#1e40af", solid: "#2563eb" },
  violet: { label: "Viola", soft: "#ede9fe", text: "#5b21b6", solid: "#7c3aed" },
  teal: { label: "Verde acqua", soft: "#ccfbf1", text: "#115e59", solid: "#0f766e" },
  amber: { label: "Ambra", soft: "#fef3c7", text: "#92400e", solid: "#b45309" },
  pink: { label: "Rosa", soft: "#fce7f3", text: "#9d174d", solid: "#db2777" },
  cyan: { label: "Azzurro", soft: "#e0f2fe", text: "#075985", solid: "#0e7490" },
  green: { label: "Verde", soft: "#dcfce7", text: "#166534", solid: "#15803d" },
  red: { label: "Rosso", soft: "#fee2e2", text: "#991b1b", solid: "#dc2626" },
  orange: { label: "Arancione", soft: "#ffedd5", text: "#9a3412", solid: "#c2410c" },
  slate: { label: "Grigio", soft: "#e2e8f0", text: "#334155", solid: "#475569" },
};
/** I primi sei: quelli assegnati in automatico, come prima che si potesse scegliere. */
const AUTO_COLORS = ["blue", "violet", "teal", "amber", "pink", "cyan"];

/** Chiave del colore di una persona: quello scelto, altrimenti uno automatico secondo l'id. */
export function personColorKey(u: { id: number; color?: string | null }): string {
  return u.color && u.color in PERSON_COLORS ? u.color : AUTO_COLORS[u.id % AUTO_COLORS.length];
}
export const personColor = (u: { id: number; color?: string | null }) => PERSON_COLORS[personColorKey(u)];
