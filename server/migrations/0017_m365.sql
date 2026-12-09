-- Collegamento con Microsoft 365 (vedi server/src/m365.rs): calendario di Outlook e Microsoft To Do, nei due sensi.
-- Tabelle solo del server: non vanno nella copia offline.

-- L'app registrata in Entra ID dall'amministratore: tenant, id dell'applicazione e segreto (cifrato).
CREATE TABLE m365_app (
    id         INTEGER PRIMARY KEY CHECK (id = 1),
    tenant     TEXT NOT NULL,
    client_id  TEXT NOT NULL,
    secret     BLOB,
    updated_at TEXT NOT NULL
);

-- L'account Microsoft di ogni persona: token di aggiornamento cifrato, cosa sincronizzare e com'è andata l'ultima volta.
CREATE TABLE m365_accounts (
    user_id       INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    refresh_token BLOB NOT NULL,
    account       TEXT NOT NULL DEFAULT '',
    app_url       TEXT NOT NULL DEFAULT '',
    calendar      INTEGER NOT NULL DEFAULT 1,
    todo          INTEGER NOT NULL DEFAULT 1,
    todo_list_id  TEXT,
    synced_at     TEXT,
    error         TEXT,
    created_at    TEXT NOT NULL
);

-- Accessi in corso (tra «Collega» e il ritorno da Microsoft): durano pochi minuti.
CREATE TABLE m365_logins (
    state        TEXT PRIMARY KEY,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    verifier     TEXT NOT NULL,
    redirect_uri TEXT NOT NULL,
    app_url      TEXT NOT NULL,
    created_at   TEXT NOT NULL
);

-- Lavoro ↔ evento del calendario (kind = 'event') o attività di To Do (kind = 'task'), per persona.
-- remote_id NULL: tolto dall'utente in Outlook/To Do, non si ricrea finché il lavoro non cambia.
-- item_fp: impronta del lavoro all'ultima sincronizzazione; remote_mod: ultima modifica nota dall'altra parte.
CREATE TABLE m365_links (
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind         TEXT NOT NULL CHECK (kind IN ('event', 'task')),
    work_item_id INTEGER NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
    remote_id    TEXT,
    item_fp      TEXT NOT NULL,
    remote_mod   TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (user_id, kind, work_item_id)
);
CREATE INDEX m365_links_remote ON m365_links(user_id, kind, remote_id);
