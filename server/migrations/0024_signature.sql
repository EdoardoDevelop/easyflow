-- Firma delle email ai clienti dei ticket, per persona: «group» = quella del gruppo in Zammad, «mine» = html (scritta o
-- incollata da Outlook, anche con il logo come immagine incorporata), «none» = nessuna. Si può cambiare per la singola email.
CREATE TABLE user_signature (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    mode TEXT NOT NULL DEFAULT 'group',
    html TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
);
