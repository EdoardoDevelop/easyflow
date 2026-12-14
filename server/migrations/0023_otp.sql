-- Verifica in due passaggi (TOTP). I segreti sono cifrati con la chiave del server (easyflow-secret.key).
-- totp_secret: segreto attivo; totp_pending: segreto proposto all'accesso, attivo dopo il primo codice giusto;
-- totp_last_step: ultimo intervallo di 30 secondi usato (lo stesso codice non vale due volte).
ALTER TABLE users ADD COLUMN totp_secret BLOB;
ALTER TABLE users ADD COLUMN totp_pending BLOB;
ALTER TABLE users ADD COLUMN totp_last_step INTEGER NOT NULL DEFAULT 0;
-- Le sessioni aperte solo con la password finiscono: al prossimo accesso ognuno configura la verifica.
DELETE FROM sessions;
