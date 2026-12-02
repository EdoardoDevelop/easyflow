CREATE TABLE users (
    id             INTEGER PRIMARY KEY,
    name           TEXT    NOT NULL,
    email          TEXT    NOT NULL UNIQUE COLLATE NOCASE,
    role           TEXT    NOT NULL DEFAULT 'member',
    title          TEXT    NOT NULL DEFAULT '',
    capacity_hours REAL    NOT NULL DEFAULT 40,
    password_hash  TEXT    NOT NULL,
    active         INTEGER NOT NULL DEFAULT 1,
    created_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE sessions (
    token      TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT    NOT NULL
);

CREATE TABLE customers (
    id   INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE
);

CREATE TABLE projects (
    id          INTEGER PRIMARY KEY,
    name        TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
    owner_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
    status      TEXT NOT NULL DEFAULT 'planned',
    start_date  TEXT,
    end_date    TEXT,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE milestones (
    id         INTEGER PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title      TEXT    NOT NULL,
    date       TEXT    NOT NULL,
    done       INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE work_items (
    id             INTEGER PRIMARY KEY,
    title          TEXT NOT NULL,
    description    TEXT NOT NULL DEFAULT '',
    category       TEXT NOT NULL DEFAULT 'internal',
    status         TEXT NOT NULL DEFAULT 'inbox',
    priority       TEXT NOT NULL DEFAULT 'normal',
    owner_id       INTEGER REFERENCES users(id) ON DELETE SET NULL,
    project_id     INTEGER REFERENCES projects(id) ON DELETE SET NULL,
    customer_id    INTEGER REFERENCES customers(id) ON DELETE SET NULL,
    start_date     TEXT,
    due_date       TEXT,
    estimate_hours REAL,
    tags           TEXT NOT NULL DEFAULT '[]',
    created_by     INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    completed_at   TEXT
);
CREATE INDEX work_items_status ON work_items(status);
CREATE INDEX work_items_project ON work_items(project_id);

CREATE TABLE tasks (
    id             INTEGER PRIMARY KEY,
    work_item_id   INTEGER NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
    title          TEXT    NOT NULL,
    assignee_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
    done           INTEGER NOT NULL DEFAULT 0,
    start_date     TEXT,
    duration_days  INTEGER,
    progress       INTEGER NOT NULL DEFAULT 0,
    predecessor_id INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
    is_milestone   INTEGER NOT NULL DEFAULT 0,
    position       INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX tasks_item ON tasks(work_item_id);

CREATE TABLE collaborators (
    work_item_id INTEGER NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (work_item_id, user_id)
);

CREATE TABLE comments (
    id           INTEGER PRIMARY KEY,
    work_item_id INTEGER NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
    author_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
    body         TEXT NOT NULL,
    created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE time_entries (
    id           INTEGER PRIMARY KEY,
    work_item_id INTEGER NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
    task_id      INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    date         TEXT NOT NULL,
    hours        REAL NOT NULL,
    note         TEXT NOT NULL DEFAULT '',
    created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE INDEX time_entries_user_date ON time_entries(user_id, date);
CREATE INDEX time_entries_item ON time_entries(work_item_id);

CREATE TABLE activity (
    id           INTEGER PRIMARY KEY,
    actor_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
    work_item_id INTEGER REFERENCES work_items(id) ON DELETE CASCADE,
    project_id   INTEGER REFERENCES projects(id) ON DELETE CASCADE,
    action       TEXT NOT NULL,
    detail       TEXT NOT NULL DEFAULT '',
    created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE INDEX activity_created ON activity(created_at);

CREATE TABLE settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
INSERT INTO settings (key, value) VALUES
    ('team_name', 'IT Ops'),
    ('weekly_capacity', '40'),
    ('billable_flag', 'false'),
    ('timesheet_approval', 'false');
