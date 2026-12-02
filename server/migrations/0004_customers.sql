-- Anagrafica clienti: contatti, note e archiviazione.
ALTER TABLE customers ADD COLUMN contact  TEXT NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN email    TEXT NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN phone    TEXT NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN notes    TEXT NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;
