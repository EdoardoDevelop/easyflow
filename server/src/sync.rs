//! Sincronizzazione dei dispositivi.
//!
//! - `GET /api/sync?since=N`: restituisce lo stato attuale delle righe cambiate dopo il
//!   numero N del registro modifiche (o tutto, con `since=0`), più il nuovo cursore.
//! - Middleware di idempotenza: le richieste di modifica con header `X-Mutation-Id`
//!   vengono applicate una sola volta, anche se il client le reinvia dopo un errore di rete.

use std::collections::{BTreeMap, BTreeSet};

use axum::{
    body::Body,
    extract::{Query, Request, State},
    http::{header, Method, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{sqlite::SqliteRow, FromRow, QueryBuilder, Sqlite, SqlitePool};

use crate::{
    api::{self, Activity, Comment, Milestone, Project, Task, TimeEntry, User, WorkItem, PROJECT_SELECT, USER_COLS, WI_SELECT},
    auth::{self, CurrentUser},
    error::AppResult,
    AppState,
};

/// Oltre questo numero di modifiche conviene mandare tutto.
const FULL_THRESHOLD: i64 = 5000;
/// Attività (cronologia) incluse in una sincronizzazione completa.
const ACTIVITY_LIMIT: i64 = 300;

const COMMENT_SELECT: &str = "SELECT c.id, c.work_item_id, c.author_id, u.name AS author_name, c.body, c.created_at
    FROM comments c LEFT JOIN users u ON u.id = c.author_id";
const ACTIVITY_SELECT: &str = "SELECT a.id, a.actor_id, u.name AS actor_name, a.work_item_id, w.title AS work_item_title,
    COALESCE(a.project_id, w.project_id) AS project_id, a.action, a.detail, a.created_at
    FROM activity a LEFT JOIN users u ON u.id = a.actor_id LEFT JOIN work_items w ON w.id = a.work_item_id";

#[derive(Deserialize)]
pub struct SyncQuery {
    since: Option<i64>,
}

/// Righe di una tabella (tutte, o solo quelle con gli id indicati) come JSON.
async fn rows<T>(db: &SqlitePool, base: &str, id_col: &str, ids: Option<&[i64]>, tail: &str) -> AppResult<Vec<Value>>
where
    T: for<'r> FromRow<'r, SqliteRow> + Send + Unpin + Serialize,
{
    let mut qb: QueryBuilder<Sqlite> = QueryBuilder::new(base);
    if let Some(ids) = ids {
        if ids.is_empty() {
            return Ok(vec![]);
        }
        qb.push(" WHERE ").push(id_col).push(" IN (");
        let mut sep = qb.separated(", ");
        for id in ids {
            sep.push_bind(*id);
        }
        sep.push_unseparated(")");
    }
    qb.push(tail);
    let list: Vec<T> = qb.build_query_as().fetch_all(db).await?;
    Ok(list.into_iter().map(|r| serde_json::to_value(r).unwrap_or(Value::Null)).collect())
}

/// `{ upsert: [...], delete: [id, ...] }`: gli id chiesti ma non più presenti sono cancellati.
fn diff(upsert: Vec<Value>, asked: Option<&[i64]>) -> Value {
    let found: BTreeSet<i64> = upsert.iter().filter_map(|v| v["id"].as_i64()).collect();
    let delete: Vec<i64> = asked.unwrap_or(&[]).iter().copied().filter(|id| !found.contains(id)).collect();
    json!({ "upsert": upsert, "delete": delete })
}

async fn collaborators(db: &SqlitePool, items: Option<&[i64]>) -> AppResult<Value> {
    let all: Vec<(i64, i64)> = sqlx::query_as("SELECT work_item_id, user_id FROM collaborators ORDER BY work_item_id, user_id")
        .fetch_all(db)
        .await?;
    let mut by_item: BTreeMap<i64, Vec<i64>> = BTreeMap::new();
    if let Some(ids) = items {
        for id in ids {
            by_item.entry(*id).or_default();
        }
    }
    for (item, user) in all {
        if items.map_or(true, |ids| ids.contains(&item)) {
            by_item.entry(item).or_default().push(user);
        }
    }
    let upsert: Vec<Value> = by_item.into_iter().map(|(k, v)| json!({ "work_item_id": k, "user_ids": v })).collect();
    Ok(json!({ "upsert": upsert, "delete": [] }))
}

pub async fn pull(State(s): State<AppState>, u: CurrentUser, Query(q): Query<SyncQuery>) -> AppResult<Json<Value>> {
    let db = &s.db;
    let (cursor, min_seq): (i64, i64) = sqlx::query_as("SELECT COALESCE(MAX(seq), 0), COALESCE(MIN(seq), 0) FROM change_log")
        .fetch_one(db)
        .await?;
    let since = q.since.unwrap_or(0);
    let pending: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM change_log WHERE seq > ?").bind(since).fetch_one(db).await?;
    let full = since <= 0 || since > cursor || (min_seq > 1 && since < min_seq - 1) || pending > FULL_THRESHOLD;

    // Id cambiati per tabella (solo per la sincronizzazione incrementale).
    let mut changed: BTreeMap<String, Vec<i64>> = BTreeMap::new();
    if !full {
        let list: Vec<(String, i64)> = sqlx::query_as("SELECT DISTINCT entity, entity_id FROM change_log WHERE seq > ? AND seq <= ?")
            .bind(since)
            .bind(cursor)
            .fetch_all(db)
            .await?;
        for (e, id) in list {
            changed.entry(e).or_default().push(id);
        }
    }
    let ids = |e: &str| -> Option<Vec<i64>> { if full { None } else { Some(changed.get(e).cloned().unwrap_or_default()) } };

    let mut changes = serde_json::Map::new();
    let i = ids("projects");
    changes.insert("projects".into(), diff(rows::<Project>(db, PROJECT_SELECT, "p.id", i.as_deref(), "").await?, i.as_deref()));
    let i = ids("milestones");
    changes.insert("milestones".into(), diff(rows::<Milestone>(db, "SELECT * FROM milestones", "id", i.as_deref(), "").await?, i.as_deref()));
    let i = ids("work_items");
    changes.insert("work_items".into(), diff(rows::<WorkItem>(db, WI_SELECT, "w.id", i.as_deref(), "").await?, i.as_deref()));
    let i = ids("tasks");
    changes.insert("tasks".into(), diff(rows::<Task>(db, "SELECT * FROM tasks", "id", i.as_deref(), "").await?, i.as_deref()));
    let i = ids("comments");
    changes.insert("comments".into(), diff(rows::<Comment>(db, COMMENT_SELECT, "c.id", i.as_deref(), "").await?, i.as_deref()));
    let i = ids("time_entries");
    changes.insert("time_entries".into(), diff(rows::<TimeEntry>(db, "SELECT * FROM time_entries", "id", i.as_deref(), "").await?, i.as_deref()));
    let i = ids("activity");
    let tail = if full { format!(" ORDER BY a.id DESC LIMIT {ACTIVITY_LIMIT}") } else { String::new() };
    changes.insert("activity".into(), diff(rows::<Activity>(db, ACTIVITY_SELECT, "a.id", i.as_deref(), &tail).await?, i.as_deref()));
    let i = ids("collaborators");
    changes.insert("collaborators".into(), collaborators(db, i.as_deref()).await?);

    // Tabelle piccole: sempre complete.
    let users: Vec<User> = sqlx::query_as(&format!("SELECT {USER_COLS} FROM users ORDER BY active DESC, id")).fetch_all(db).await?;
    let customers = crate::customers::all(db).await?;
    let settings: Vec<(String, String)> = sqlx::query_as("SELECT key, value FROM settings").fetch_all(db).await?;

    Ok(Json(json!({
        "cursor": cursor,
        "full": full,
        "server_time": api::now(),
        "me": api::load_user(db, u.id).await?,
        // Collegato come schermo in ufficio (sola lettura).
        "display": u.display,
        "users": users,
        "customers": customers,
        "categories": crate::categories::all(db).await?,
        "settings": settings.into_iter().collect::<BTreeMap<_, _>>(),
        "changes": changes,
    })))
}

/// Applica una sola volta le modifiche marcate con `X-Mutation-Id` e ripete la stessa risposta ai reinvii.
pub async fn idempotency(State(s): State<AppState>, req: Request, next: Next) -> Response {
    let key = req
        .headers()
        .get("x-mutation-id")
        .and_then(|v| v.to_str().ok())
        .map(|k| k.chars().take(64).collect::<String>())
        .filter(|k| !k.is_empty());
    let Some(key) = key.filter(|_| req.method() != Method::GET) else {
        return next.run(req).await;
    };
    let user = auth::token_from_headers(req.headers());

    if let Ok(Some((status, body))) = sqlx::query_as::<_, (i64, String)>("SELECT status, body FROM mutations WHERE id = ?")
        .bind(&key)
        .fetch_optional(&s.db)
        .await
    {
        let status = StatusCode::from_u16(status as u16).unwrap_or(StatusCode::OK);
        return (status, [(header::CONTENT_TYPE, "application/json")], body).into_response();
    }

    let res = next.run(req).await;
    let (parts, body) = res.into_parts();
    let bytes = match axum::body::to_bytes(body, 16 * 1024 * 1024).await {
        Ok(b) => b,
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    };
    // Si memorizzano gli esiti definitivi (successo o rifiuto), non gli errori temporanei.
    let st = parts.status;
    if st.is_success() || (st.is_client_error() && st != StatusCode::UNAUTHORIZED && st != StatusCode::TOO_MANY_REQUESTS) {
        let user_id: Option<i64> = match user {
            Some(t) => sqlx::query_scalar("SELECT user_id FROM sessions WHERE token = ?")
                .bind(t)
                .fetch_optional(&s.db)
                .await
                .ok()
                .flatten(),
            None => None,
        };
        let _ = sqlx::query("INSERT OR IGNORE INTO mutations (id, user_id, status, body) VALUES (?, ?, ?, ?)")
            .bind(&key)
            .bind(user_id)
            .bind(st.as_u16() as i64)
            .bind(String::from_utf8_lossy(&bytes).to_string())
            .execute(&s.db)
            .await;
    }
    Response::from_parts(parts, Body::from(bytes))
}
