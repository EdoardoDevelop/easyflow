-- Collegamento con Zammad (vedi server/src/zammad.rs). Tabelle solo del server: non vanno nella copia offline.

-- Token personale di Zammad di ogni utente, cifrato con la chiave del server (file accanto al database).
CREATE TABLE zammad_tokens (
    user_id        INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    token          BLOB NOT NULL,
    zammad_user_id INTEGER,
    zammad_name    TEXT NOT NULL DEFAULT '',
    created_at     TEXT NOT NULL
);

-- Organizzazione di Zammad → cliente di EasyFlow (i nomi possono essere diversi).
CREATE TABLE zammad_orgs (
    org_id      INTEGER PRIMARY KEY,
    org_name    TEXT NOT NULL DEFAULT '',
    customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE
);
CREATE INDEX zammad_orgs_customer ON zammad_orgs(customer_id);

-- Lavoro ↔ ticket. last_article_id: ultimo messaggio di Zammad già portato nei commenti; since_comment_id: i
-- commenti di EasyFlow con id maggiore vanno in Zammad come note interne; close_sent: la chiusura del lavoro è già
-- stata mandata al ticket.
CREATE TABLE zammad_links (
    work_item_id      INTEGER PRIMARY KEY REFERENCES work_items(id) ON DELETE CASCADE,
    ticket_id         INTEGER NOT NULL UNIQUE,
    number            TEXT NOT NULL,
    title             TEXT NOT NULL DEFAULT '',
    state             TEXT NOT NULL DEFAULT '',
    ticket_updated_at TEXT NOT NULL DEFAULT '',
    last_article_id   INTEGER NOT NULL DEFAULT 0,
    since_comment_id  INTEGER NOT NULL DEFAULT 0,
    close_sent        INTEGER NOT NULL DEFAULT 0,
    error             TEXT,
    checked_at        TEXT,
    created_by        INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at        TEXT NOT NULL
);

-- Commento ↔ messaggio di Zammad, nei due versi: evita di rimandare indietro quello che è appena arrivato.
CREATE TABLE zammad_comments (
    comment_id INTEGER PRIMARY KEY REFERENCES comments(id) ON DELETE CASCADE,
    article_id INTEGER NOT NULL,
    direction  TEXT NOT NULL
);
CREATE INDEX zammad_comments_article ON zammad_comments(article_id);
