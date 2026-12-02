import { createContext, useContext, useState, type ReactNode } from "react";
import { WorkItemForm, type WorkItemDraft } from "./WorkItemForm";
import { LogTimeModal, type TimeDraft } from "./LogTimeModal";

interface Dialogs {
  /** Apre il modulo lavoro: senza `id` crea, con `id` modifica. */
  openWorkItem: (draft?: WorkItemDraft) => void;
  openLogTime: (draft?: TimeDraft) => void;
}

const Ctx = createContext<Dialogs>({ openWorkItem: () => {}, openLogTime: () => {} });

export function DialogsProvider({ children }: { children: ReactNode }) {
  const [work, setWork] = useState<WorkItemDraft | null>(null);
  const [time, setTime] = useState<TimeDraft | null>(null);
  return (
    <Ctx.Provider value={{ openWorkItem: (d) => setWork(d ?? {}), openLogTime: (d) => setTime(d ?? {}) }}>
      {children}
      {work && <WorkItemForm draft={work} onClose={() => setWork(null)} />}
      {time && <LogTimeModal draft={time} onClose={() => setTime(null)} />}
    </Ctx.Provider>
  );
}

export const useDialogs = () => useContext(Ctx);
