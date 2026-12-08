-- Notifiche push (Web Push): un'iscrizione per ogni browser o telefono su cui la persona le ha accese.
CREATE TABLE push_subscriptions (
    id         INTEGER PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    endpoint   TEXT    NOT NULL UNIQUE,
    p256dh     TEXT    NOT NULL,
    auth       TEXT    NOT NULL,
    created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE INDEX push_subscriptions_user ON push_subscriptions(user_id);

-- Stato interno dell'invio (chiave VAPID del server, ultima attività già notificata, ultimo promemoria):
-- separato da `settings`, che è leggibile da tutti.
CREATE TABLE push_state (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
