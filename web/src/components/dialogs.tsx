import { createContext, useContext, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import type { WorkItemDraft } from "./WorkItemForm";
import { LogTimeModal, type TimeDraft } from "./LogTimeModal";
import { api } from "../lib/api";
import { itemCode } from "../lib/labels";
import { toast } from "./toast";

interface Dialogs {
  /**
   * Senza `id` apre la pagina «Nuovo lavoro» con i valori dati; con `id` apre la pagina del lavoro, dove ogni campo
   * si modifica al volo (se si passa uno stato diverso, es. «Pianifica», lo cambia prima).
   */
  openWorkItem: (draft?: WorkItemDraft) => void;
  openLogTime: (draft?: TimeDraft) => void;
}

const Ctx = createContext<Dialogs>({ openWorkItem: () => {}, openLogTime: () => {} });

export function DialogsProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const [time, setTime] = useState<TimeDraft | null>(null);
  const openWorkItem = (d?: WorkItemDraft) => {
    if (!d?.id) {
      navigate("/lavori/nuovo", { state: { draft: d ?? {} } });
      return;
    }
    const id = d.id;
    if (d.status === "planned")
      api
        .patch(`/work-items/${id}`, { status: d.status })
        .then(() => toast(`${itemCode(id)} pianificato: aggiungi persona e date`))
        .catch((e) => toast(e instanceof Error ? e.message : String(e), { tone: "error" }));
    navigate(`/lavori/${id}`);
  };
  return (
    <Ctx.Provider value={{ openWorkItem, openLogTime: (d) => setTime(d ?? {}) }}>
      {children}
      {time && <LogTimeModal draft={time} onClose={() => setTime(null)} />}
    </Ctx.Provider>
  );
}

export const useDialogs = () => useContext(Ctx);
