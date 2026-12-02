-- Ora facoltativa (HH:MM, ora italiana) per l'inizio e la scadenza dei lavori.
-- Senza ora il lavoro vale per tutta la giornata, come prima.
ALTER TABLE work_items ADD COLUMN start_time TEXT;
ALTER TABLE work_items ADD COLUMN due_time TEXT;
