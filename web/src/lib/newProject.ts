// Crea un progetto dal nome e ci mette dentro lavori già esistenti (dalla pagina del lavoro, dalla tabella o dalla
// selezione in «Lavori»). Il cliente del progetto è quello dei lavori, se tutti hanno lo stesso; il responsabile è chi
// lo crea; lo stato è «Attivo» se un lavoro è già in corso, altrimenti «Pianificato».

import { askText } from "../components/confirm";
import { toast } from "../components/toast";
import { api, type Project, type WorkItem } from "./api";
import { changeItems } from "./undo";

export async function createProjectFor(items: WorkItem[], me: number | null): Promise<void> {
  if (!items.length) return;
  const name = await askText({
    title: items.length === 1 ? "Nuovo progetto per questo lavoro" : `Nuovo progetto per ${items.length} lavori`,
    message: "Il lavoro entra subito nel progetto. Date, descrizione e responsabile si cambiano poi dalla pagina del progetto.",
    placeholder: "Nome del progetto",
    confirmLabel: "Crea e assegna",
  });
  if (!name) return;
  const customers = new Set(items.map((i) => i.customer_id ?? null));
  try {
    const p = await api.post<Project>("/projects", {
      name,
      customer_id: customers.size === 1 ? [...customers][0] : null,
      owner_id: me,
      status: items.some((i) => i.status === "in_progress") ? "active" : "planned",
    });
    await changeItems(items, { project_id: p.id }, `nel nuovo progetto «${p.name}»`);
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), { tone: "error" });
  }
}
