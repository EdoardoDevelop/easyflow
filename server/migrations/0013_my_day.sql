-- «La mia giornata»: i lavori che ogni persona ha scelto per la giornata (`day`, data in cui li ha aggiunti).
-- Uno per persona e lavoro; sparisce con il lavoro. Le modifiche entrano nel registro della sincronizzazione
-- (entità `my_day`, id = persona) così gli altri dispositivi della stessa persona si aggiornano subito.
CREATE TABLE my_day (
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    work_item_id INTEGER NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
    day          TEXT    NOT NULL,
    PRIMARY KEY (user_id, work_item_id)
);

CREATE TRIGGER my_day_ai AFTER INSERT ON my_day BEGIN INSERT INTO change_log (entity, entity_id) VALUES ('my_day', NEW.user_id); END;
CREATE TRIGGER my_day_au AFTER UPDATE ON my_day BEGIN INSERT INTO change_log (entity, entity_id) VALUES ('my_day', NEW.user_id); END;
CREATE TRIGGER my_day_ad AFTER DELETE ON my_day BEGIN INSERT INTO change_log (entity, entity_id) VALUES ('my_day', OLD.user_id); END;
