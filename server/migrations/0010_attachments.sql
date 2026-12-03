-- Allegati dei lavori (screenshot, log, configurazioni). Il file sta nella cartella «attachments» accanto al
-- database, con un nome casuale (`stored`); qui restano nome originale, tipo e dimensione.
-- Gli allegati si leggono e si caricano solo online: non fanno parte della sincronizzazione.
CREATE TABLE attachments (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    work_item_id INTEGER NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
    name         TEXT    NOT NULL,
    mime         TEXT    NOT NULL,
    size         INTEGER NOT NULL,
    stored       TEXT    NOT NULL UNIQUE,
    uploaded_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at   TEXT    NOT NULL
);
CREATE INDEX attachments_item ON attachments(work_item_id);
