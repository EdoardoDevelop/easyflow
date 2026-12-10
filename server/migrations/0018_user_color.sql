-- Colore di ogni persona (Impostazioni → Persone e ruoli): una chiave della tavolozza in web/src/lib/labels.ts
-- (PERSON_COLORS). Vuoto = colore automatico secondo l'id.
ALTER TABLE users ADD COLUMN color TEXT NOT NULL DEFAULT '';
