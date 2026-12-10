-- Account dei motori dell'assistente sul server (Claude Code, Antigravity), di ogni persona: sigillati con la chiave
-- del server, mai restituiti. Claude Code: il codice di `claude setup-token`; Antigravity: i file del suo accesso.
CREATE TABLE user_ai_engine (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    engine TEXT NOT NULL,
    sealed BLOB NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, engine)
);
