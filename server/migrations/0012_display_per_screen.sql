-- Schermi in ufficio con impostazioni proprie: configurazione dello schermo (JSON, NULL = usa quella predefinita
-- nelle impostazioni del workspace) e richiesta di ricarica per il singolo schermo (numero che cambia).
ALTER TABLE api_tokens ADD COLUMN display_config TEXT;
ALTER TABLE api_tokens ADD COLUMN display_reload INTEGER NOT NULL DEFAULT 0;
