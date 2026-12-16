// Modifiche rapide ai lavori (stato, priorità, responsabile, scadenza) con «Annulla» nel messaggio di conferma.
// Si usano dalla tabella, dal Kanban, dalla selezione multipla e dalla pagina del lavoro: un clic sbagliato si
// rimedia con un altro clic, senza ricordarsi com'era prima.

import { api, type WorkItem } from "./api";
import { itemCode } from "./labels";
import { nextAfterClose } from "./recurrence";
import { dismissToast, toast } from "../components/toast";

export type ItemPatch = Partial<
  Pick<WorkItem, "status" | "priority" | "owner_id" | "due_date" | "due_time" | "title" | "category" | "customer_id" | "project_id">
>;

const closes = (i: WorkItem, p: ItemPatch) =>
  (p.status === "done" || p.status === "cancelled") && i.status !== "done" && i.status !== "cancelled";

/** Valori che il lavoro aveva prima, per i soli campi che la modifica cambia. */
export function previousValues(i: WorkItem, p: ItemPatch): ItemPatch {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(p) as (keyof ItemPatch)[]) out[k] = i[k] ?? null;
  // Togliendo la data si perde anche l'ora: annullando tornano entrambe.
  if ("due_date" in p) out.due_time = i.due_time ?? null;
  return out as ItemPatch;
}

/** Testo del messaggio di conferma: «EF-12: in corso» oppure «3 lavori: priorità alta». */
export function changeMessage(items: WorkItem[], what: string) {
  return items.length === 1 ? `${itemCode(items[0].id)}: ${what}` : `${items.length} lavori aggiornati: ${what}`;
}

/**
 * Applica la stessa modifica a uno o più lavori (in un colpo solo) e mostra la conferma con «Annulla», che rimette
 * i valori di prima di ciascun lavoro.
 *
 * Chiudere un lavoro ricorrente fa creare al server il prossimo: quella chiusura non si annulla da qui (si
 * riaprirebbe il lavoro lasciando anche il nuovo), quindi il messaggio non offre «Annulla».
 */
export async function changeItems(items: WorkItem[], patch: ItemPatch, what: string): Promise<boolean> {
  const targets = items.filter((i) => (Object.keys(patch) as (keyof ItemPatch)[]).some((k) => (i[k] ?? null) !== (patch[k] ?? null)));
  if (!targets.length) return false;
  const before = targets.map((i) => ({ id: i.id, values: previousValues(i, patch) }));
  try {
    await api.batch(targets.map((i) => ({ method: "PATCH" as const, path: `/work-items/${i.id}`, body: patch })));
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), { tone: "error" });
    return false;
  }
  const recurring = targets.filter((i) => i.recurrence && closes(i, patch));
  const tail =
    recurring.length === 1 && targets.length === 1
      ? nextAfterClose(recurring[0])
      : recurring.length
        ? ` · ${recurring.length === 1 ? "1 ricorrente: il prossimo viene creato" : `${recurring.length} ricorrenti: i prossimi vengono creati`} da solo`
        : "";
  let id = 0;
  id = toast(changeMessage(targets, what) + tail, {
    action: recurring.length
      ? undefined
      : {
          label: "Annulla",
          onClick: () => {
            dismissToast(id);
            api
              .batch(before.map((b) => ({ method: "PATCH" as const, path: `/work-items/${b.id}`, body: b.values })))
              .then(() => toast("Modifica annullata", { tone: "info", ttl: 2500 }))
              .catch((e) => toast(e instanceof Error ? e.message : String(e), { tone: "error" }));
          },
        },
  });
  return true;
}
