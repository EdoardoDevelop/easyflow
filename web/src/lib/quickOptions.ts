// Riga veloce con opzioni dopo il titolo: «Talenti: cambio pc, infrastruttura, alta».
// Dopo la prima virgola ogni pezzo deve essere una categoria o una priorità (anche solo l'inizio, se è uno solo):
// un pezzo che non è né l'una né l'altra è un errore e il lavoro non si salva finché non si corregge.

import type { CategoryDef, Priority } from "./api";
import { PRIORITIES, PRIORITY_LABEL } from "./labels";
import { normName } from "./customerPrefix";

export type QuickOption = { kind: "category"; key: string; label: string } | { kind: "priority"; key: Priority; label: string };

export interface QuickParse {
  /** Il testo prima della prima virgola: «Cliente: titolo». */
  main: string;
  category?: string;
  priority?: Priority;
  errors: string[];
  /** Il pezzo che si sta scrivendo dopo l'ultima virgola (null se non c'è una virgola). */
  typing: string | null;
}

const options = (cats: CategoryDef[]): QuickOption[] => [
  ...cats.filter((c) => !c.archived).map((c) => ({ kind: "category" as const, key: c.key, label: c.name })),
  ...PRIORITIES.map((p) => ({ kind: "priority" as const, key: p, label: PRIORITY_LABEL[p] })),
];

/** Le opzioni il cui nome è uguale al pezzo scritto o inizia così. */
function candidates(piece: string, cats: CategoryDef[]): QuickOption[] {
  const k = normName(piece);
  if (!k) return [];
  const all = options(cats);
  const exact = all.filter((o) => normName(o.label) === k);
  return exact.length ? exact : all.filter((o) => normName(o.label).startsWith(k));
}

export function parseQuickOptions(text: string, cats: CategoryDef[]): QuickParse {
  const parts = text.split(",");
  const main = parts[0];
  const out: QuickParse = { main, errors: [], typing: parts.length > 1 ? parts[parts.length - 1].trimStart() : null };
  for (const raw of parts.slice(1)) {
    const piece = raw.trim();
    if (!piece) continue;
    const found = candidates(piece, cats);
    if (found.length !== 1) {
      out.errors.push(
        found.length
          ? `«${piece}» può essere ${found.map((o) => o.label).join(" o ")}: scrivi il nome intero`
          : `«${piece}» non è una categoria né una priorità`,
      );
      continue;
    }
    const o = found[0];
    if (o.kind === "category") {
      if (out.category && out.category !== o.key) out.errors.push("Più di una categoria: ne vale una sola");
      out.category = o.key;
    } else {
      if (out.priority && out.priority !== o.key) out.errors.push("Più di una priorità: ne vale una sola");
      out.priority = o.key;
    }
  }
  return out;
}

/** Suggerimenti per il pezzo dopo l'ultima virgola: categorie e priorità non già scelte nei pezzi prima. */
export function suggestQuickOptions(text: string, cats: CategoryDef[]): QuickOption[] {
  const i = text.lastIndexOf(",");
  if (i < 0) return [];
  const prev = parseQuickOptions(text.slice(0, i), cats);
  const k = normName(text.slice(i + 1));
  return options(cats).filter(
    (o) => (o.kind === "category" ? !prev.category : !prev.priority) && (!k || normName(o.label).startsWith(k)) && normName(o.label) !== k,
  );
}

/** Sostituisce il pezzo che si sta scrivendo con l'opzione scelta. */
export function applyQuickOption(text: string, o: QuickOption): string {
  const i = text.lastIndexOf(",");
  return `${text.slice(0, i)}, ${o.label.toLowerCase()}`;
}
