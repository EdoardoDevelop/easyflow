-- Registro delle modifiche per la sincronizzazione dei dispositivi.
-- Ogni inserimento/modifica/cancellazione aggiunge una riga: i client chiedono
-- "cosa è cambiato dopo il numero N" e ricevono lo stato attuale di quelle righe.
CREATE TABLE change_log (
    seq       INTEGER PRIMARY KEY AUTOINCREMENT,
    entity    TEXT    NOT NULL,
    entity_id INTEGER NOT NULL
);
CREATE INDEX change_log_entity ON change_log(entity, entity_id);

-- Modifiche già applicate (chiave inviata dal client): rendono sicuro il reinvio
-- della coda offline dopo una connessione caduta.
CREATE TABLE mutations (
    id         TEXT PRIMARY KEY,
    user_id    INTEGER,
    status     INTEGER NOT NULL,
    body       TEXT    NOT NULL,
    created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TRIGGER projects_ai AFTER INSERT ON projects BEGIN INSERT INTO change_log (entity, entity_id) VALUES ('projects', NEW.id); END;
CREATE TRIGGER projects_au AFTER UPDATE ON projects BEGIN INSERT INTO change_log (entity, entity_id) VALUES ('projects', NEW.id); END;
CREATE TRIGGER projects_ad AFTER DELETE ON projects BEGIN INSERT INTO change_log (entity, entity_id) VALUES ('projects', OLD.id); END;

CREATE TRIGGER milestones_ai AFTER INSERT ON milestones BEGIN INSERT INTO change_log (entity, entity_id) VALUES ('milestones', NEW.id); END;
CREATE TRIGGER milestones_au AFTER UPDATE ON milestones BEGIN INSERT INTO change_log (entity, entity_id) VALUES ('milestones', NEW.id); END;
CREATE TRIGGER milestones_ad AFTER DELETE ON milestones BEGIN INSERT INTO change_log (entity, entity_id) VALUES ('milestones', OLD.id); END;

CREATE TRIGGER work_items_ai AFTER INSERT ON work_items BEGIN INSERT INTO change_log (entity, entity_id) VALUES ('work_items', NEW.id); END;
CREATE TRIGGER work_items_au AFTER UPDATE ON work_items BEGIN INSERT INTO change_log (entity, entity_id) VALUES ('work_items', NEW.id); END;
CREATE TRIGGER work_items_ad AFTER DELETE ON work_items BEGIN INSERT INTO change_log (entity, entity_id) VALUES ('work_items', OLD.id); END;

CREATE TRIGGER tasks_ai AFTER INSERT ON tasks BEGIN INSERT INTO change_log (entity, entity_id) VALUES ('tasks', NEW.id); END;
CREATE TRIGGER tasks_au AFTER UPDATE ON tasks BEGIN INSERT INTO change_log (entity, entity_id) VALUES ('tasks', NEW.id); END;
CREATE TRIGGER tasks_ad AFTER DELETE ON tasks BEGIN INSERT INTO change_log (entity, entity_id) VALUES ('tasks', OLD.id); END;

CREATE TRIGGER comments_ai AFTER INSERT ON comments BEGIN INSERT INTO change_log (entity, entity_id) VALUES ('comments', NEW.id); END;
CREATE TRIGGER comments_au AFTER UPDATE ON comments BEGIN INSERT INTO change_log (entity, entity_id) VALUES ('comments', NEW.id); END;
CREATE TRIGGER comments_ad AFTER DELETE ON comments BEGIN INSERT INTO change_log (entity, entity_id) VALUES ('comments', OLD.id); END;

CREATE TRIGGER time_entries_ai AFTER INSERT ON time_entries BEGIN INSERT INTO change_log (entity, entity_id) VALUES ('time_entries', NEW.id); END;
CREATE TRIGGER time_entries_au AFTER UPDATE ON time_entries BEGIN INSERT INTO change_log (entity, entity_id) VALUES ('time_entries', NEW.id); END;
CREATE TRIGGER time_entries_ad AFTER DELETE ON time_entries BEGIN INSERT INTO change_log (entity, entity_id) VALUES ('time_entries', OLD.id); END;

CREATE TRIGGER activity_ai AFTER INSERT ON activity BEGIN INSERT INTO change_log (entity, entity_id) VALUES ('activity', NEW.id); END;
CREATE TRIGGER activity_ad AFTER DELETE ON activity BEGIN INSERT INTO change_log (entity, entity_id) VALUES ('activity', OLD.id); END;

-- Per i collaboratori l'id registrato è quello del lavoro: il client riceve la lista completa.
CREATE TRIGGER collaborators_ai AFTER INSERT ON collaborators BEGIN INSERT INTO change_log (entity, entity_id) VALUES ('collaborators', NEW.work_item_id); END;
CREATE TRIGGER collaborators_ad AFTER DELETE ON collaborators BEGIN INSERT INTO change_log (entity, entity_id) VALUES ('collaborators', OLD.work_item_id); END;
