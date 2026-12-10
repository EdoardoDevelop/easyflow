-- Conversazioni dell'assistente e giornata consigliata di ogni persona, uguali su web, PWA e app desktop. Il client le
-- tiene anche sul dispositivo (per la VPS spenta) e le rimanda quando il server risponde: vince la modifica più recente
-- (`updated`, ora del client). Una conversazione tolta resta come `deleted` perché sparisca anche dagli altri dispositivi.
CREATE TABLE ai_chats (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    updated TEXT NOT NULL,
    deleted INTEGER NOT NULL DEFAULT 0,
    data TEXT NOT NULL DEFAULT '{}',
    PRIMARY KEY (user_id, id)
);
ALTER TABLE user_ai ADD COLUMN plan TEXT;
