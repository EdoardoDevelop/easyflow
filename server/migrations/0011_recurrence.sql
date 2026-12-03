-- Lavori ricorrenti: regola di ripetizione (JSON, vedi server/src/recurrence.rs) e collegamento
-- all'occorrenza da cui il lavoro è stato generato. L'indice unico impedisce due «prossime»
-- occorrenze per lo stesso lavoro (riapertura e nuova chiusura, reinvii).
ALTER TABLE work_items ADD COLUMN recurrence TEXT;
ALTER TABLE work_items ADD COLUMN recurrence_prev_id INTEGER REFERENCES work_items(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX work_items_recurrence_prev ON work_items(recurrence_prev_id) WHERE recurrence_prev_id IS NOT NULL;
