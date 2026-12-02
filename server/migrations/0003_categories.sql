-- Categorie di lavoro gestibili dal team (prima erano fisse nel codice).
-- `key` è il valore salvato in work_items.category e non cambia quando si rinomina.
CREATE TABLE categories (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    key      TEXT NOT NULL UNIQUE,
    name     TEXT NOT NULL,
    color    TEXT NOT NULL DEFAULT 'slate',
    position INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0
);

INSERT INTO categories (key, name, color, position) VALUES
    ('development',    'Sviluppo',       'blue',   1),
    ('assistance',     'Assistenza',     'violet', 2),
    ('infrastructure', 'Infrastruttura', 'teal',   3),
    ('internal',       'Interno',        'slate',  4);

-- Lavori con una categoria non prevista: la si crea, così nessun dato si perde.
INSERT OR IGNORE INTO categories (key, name, color, position)
    SELECT DISTINCT category, category, 'slate', 100 FROM work_items;
