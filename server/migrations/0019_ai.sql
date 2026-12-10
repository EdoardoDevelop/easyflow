-- Assistente: preferenze e chiave di Claude personali (la chiave è cifrata con la chiave del server).
CREATE TABLE user_ai (
    user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    key_enc    BLOB,
    key_hint   TEXT NOT NULL DEFAULT '',
    prefs      TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL
);
