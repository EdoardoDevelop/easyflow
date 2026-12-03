-- Campi per il lavoro dei sistemisti: host o asset coinvolti (es. «srv-fs01, 10.0.1.12») e riferimento
-- a un ticket esterno (cliente, fornitore, numero di guasto o indirizzo). Entrambi facoltativi.
ALTER TABLE work_items ADD COLUMN host TEXT;
ALTER TABLE work_items ADD COLUMN external_ref TEXT;
