-- Schermi in ufficio: chiavi di sola lettura, senza scadenza, create da un amministratore.
-- Uno schermo vede tutto ma non può modificare nulla; si revoca da Impostazioni.
ALTER TABLE api_tokens ADD COLUMN display INTEGER NOT NULL DEFAULT 0;
