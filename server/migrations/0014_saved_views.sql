-- Viste salvate di «Tutti i lavori»: i filtri che ognuno usa spesso, con un nome, nell'ordine scelto.
-- Sono personali e seguono la persona su tutti i suoi dispositivi: le modifiche entrano nel registro della
-- sincronizzazione (entità `saved_views`, id = persona), come «La mia giornata».
CREATE TABLE saved_views (
    user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    name     TEXT    NOT NULL,
    qs       TEXT    NOT NULL,
    PRIMARY KEY (user_id, name)
);

CREATE TRIGGER saved_views_ai AFTER INSERT ON saved_views BEGIN INSERT INTO change_log (entity, entity_id) VALUES ('saved_views', NEW.user_id); END;
CREATE TRIGGER saved_views_au AFTER UPDATE ON saved_views BEGIN INSERT INTO change_log (entity, entity_id) VALUES ('saved_views', NEW.user_id); END;
CREATE TRIGGER saved_views_ad AFTER DELETE ON saved_views BEGIN INSERT INTO change_log (entity, entity_id) VALUES ('saved_views', OLD.user_id); END;
