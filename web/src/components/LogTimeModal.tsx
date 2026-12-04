import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type TimeEntry, type WorkItemDetail } from "../lib/api";
import { todayISO } from "../lib/dates";
import { useAction, useItems, useLookups, useMe } from "../lib/hooks";
import { itemCode, involves } from "../lib/labels";
import { toast } from "./toast";
import { Button, ErrorBox, Field, Modal } from "./ui";

export interface TimeDraft {
  work_item_id?: number;
  task_id?: number | null;
  user_id?: number;
  date?: string;
  /** Ore già compilate (es. dal timer). */
  hours?: number;
  note?: string;
}

export function LogTimeModal({ draft, onClose }: { draft: TimeDraft; onClose: () => void }) {
  const me = useMe().data;
  const L = useLookups();
  const items = useItems("active").data ?? [];
  const [f, setF] = useState({
    work_item_id: draft.work_item_id ?? null as number | null,
    task_id: draft.task_id ?? null as number | null,
    user_id: draft.user_id ?? me?.id ?? null as number | null,
    date: draft.date ?? todayISO(),
    hours: draft.hours ? String(draft.hours) : "",
    note: draft.note ?? "",
  });
  const detail = useQuery({
    queryKey: ["item", f.work_item_id],
    queryFn: () => api.get<WorkItemDetail>(`/work-items/${f.work_item_id}`),
    enabled: !!f.work_item_id,
  });
  const canPickUser = me?.role !== "member";
  const mine = items.filter((i) => involves(i, me?.id));
  const others = items.filter((i) => !involves(i, me?.id));

  const save = useAction(() =>
    api.post<TimeEntry>("/time-entries", {
      work_item_id: f.work_item_id,
      task_id: f.task_id,
      user_id: f.user_id,
      date: f.date,
      hours: Number(f.hours.replace(",", ".")),
      note: f.note,
    }),
  );
  const valid = !!f.work_item_id && Number(f.hours.replace(",", ".")) > 0;

  return (
    <Modal
      title="Registra ore"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Annulla</Button>
          <Button variant="primary" type="submit" form="time-form" disabled={!valid || save.isPending}>
            Registra
          </Button>
        </>
      }
    >
      <form
        id="time-form"
        className="form-grid"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid)
            save.mutate(undefined, {
              onSuccess: () => {
                onClose();
                toast("Ore registrate");
              },
            });
        }}
      >
        <Field label="Lavoro *" className="col-span-2">
          <select
            className="input"
            value={f.work_item_id ?? ""}
            onChange={(e) => setF((s) => ({ ...s, work_item_id: e.target.value ? Number(e.target.value) : null, task_id: null }))}
          >
            <option value="">Scegli un lavoro…</option>
            {mine.length > 0 && (
              <optgroup label="Assegnati a me">
                {mine.map((i) => (
                  <option key={i.id} value={i.id}>
                    {itemCode(i.id)} · {i.title}
                  </option>
                ))}
              </optgroup>
            )}
            <optgroup label="Altri lavori attivi">
              {others.map((i) => (
                <option key={i.id} value={i.id}>
                  {itemCode(i.id)} · {i.title}
                </option>
              ))}
            </optgroup>
          </select>
        </Field>
        {(detail.data?.tasks.length ?? 0) > 0 && (
          <Field label="Attività (facoltativa)" className="col-span-2">
            <select
              className="input"
              value={f.task_id ?? ""}
              onChange={(e) => setF((s) => ({ ...s, task_id: e.target.value ? Number(e.target.value) : null }))}
            >
              <option value="">Nessuna attività specifica</option>
              {detail.data!.tasks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field label="Data">
          <input type="date" className="input" value={f.date} max={todayISO()} onChange={(e) => setF((s) => ({ ...s, date: e.target.value }))} />
        </Field>
        <Field label="Ore *">
          <input
            autoFocus
            className="input"
            inputMode="decimal"
            placeholder="es. 1,5"
            value={f.hours}
            onChange={(e) => setF((s) => ({ ...s, hours: e.target.value }))}
          />
        </Field>
        {canPickUser && (
          <Field label="Persona" className="col-span-2">
            <select className="input" value={f.user_id ?? ""} onChange={(e) => setF((s) => ({ ...s, user_id: Number(e.target.value) }))}>
              {L.activeUsers.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field label="Nota" className="col-span-2">
          <input className="input" value={f.note} onChange={(e) => setF((s) => ({ ...s, note: e.target.value }))} placeholder="Cosa hai fatto?" />
        </Field>
        <div className="col-span-2">
          <ErrorBox error={save.error} />
        </div>
      </form>
    </Modal>
  );
}
