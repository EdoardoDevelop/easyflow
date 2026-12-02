-- Accesso OAuth 2.1 per i connettori di Claude (claude.ai, app desktop e smartphone).
-- I client si registrano da soli (RFC 7591); l'utente accede con email e password di TeamFlow
-- e il client riceve un token di accesso a scadenza più un token di rinnovo.

CREATE TABLE oauth_clients (
    client_id     TEXT PRIMARY KEY,
    secret_hash   TEXT,
    name          TEXT NOT NULL,
    redirect_uris TEXT NOT NULL, -- elenco JSON
    created_at    TEXT NOT NULL
);

CREATE TABLE oauth_codes (
    code_hash      TEXT PRIMARY KEY,
    client_id      TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
    user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    redirect_uri   TEXT NOT NULL,
    code_challenge TEXT NOT NULL,
    scope          TEXT NOT NULL,
    expires_at     TEXT NOT NULL
);

-- Gli accessi OAuth sono chiavi con scadenza e token di rinnovo: compaiono e si revocano
-- insieme alle chiavi personali in Impostazioni.
ALTER TABLE api_tokens ADD COLUMN client_id TEXT REFERENCES oauth_clients(client_id) ON DELETE CASCADE;
ALTER TABLE api_tokens ADD COLUMN expires_at TEXT;
ALTER TABLE api_tokens ADD COLUMN refresh_hash TEXT;
CREATE UNIQUE INDEX api_tokens_refresh ON api_tokens(refresh_hash);
