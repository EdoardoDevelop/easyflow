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
        // Solo per gli schermi: configurazione propria (null = quella predefinita) e richiesta di ricarica.
        "display_screen": match u.display_id {
            Some(id) => {
                let (config, reload): (Option<String>, i64) =
                    sqlx::query_as("SELECT display_config, display_reload FROM api_tokens WHERE id = ?").bind(id).fetch_one(db).await?;
                json!({ "id": id, "config": config, "reload": reload })
            }
            None => Value::Null,
        },
        "users": users,
        "customers": customers,
        "categories": crate::categories::all(db).await?,
        "settings": settings.into_iter().collect::<BTreeMap<_, _>>(),
        // «La mia giornata» di chi sincronizza: poche righe, sempre complete.
        "my_day": api::my_day(db, u.id).await?,
        // Viste salvate di chi sincronizza: poche righe, sempre complete.
        "saved_views": api::saved_views(db, u.id).await?,
        "changes": changes,
    })))
}

/// Una richiesta con questa chiave è in corso: dopo questo tempo la prenotazione si considera abbandonata
/// (server riavviato a metà richiesta) e la modifica può essere ritentata.
const RESERVATION_TIMEOUT_SECS: i64 = 120;

/// Applica una sola volta le modifiche marcate con `X-Mutation-Id` e ripete la stessa risposta ai reinvii.
///
/// - La chiave vale per utente: è salvata come `<id utente>:<chiave>`, quindi la chiave di un altro utente
///   non restituisce mai la sua risposta e non blocca le sue modifiche.
/// - La chiave viene **prenotata** con un `INSERT` prima di eseguire la modifica (status 0 = in corso):
///   l'inserimento è atomico, quindi di due richieste contemporanee con la stessa chiave ne passa una sola;
///   l'altra riceve 503 e il client la ritenterà, ottenendo poi la risposta registrata.
/// - Gli esiti definitivi (successo o rifiuto) restano registrati; per gli errori temporanei (401, 429, 5xx)
///   la prenotazione viene tolta, così il reinvio esegue davvero la modifica.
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
    // Senza un utente valido la richiesta verrà comunque rifiutata dall'API: niente da registrare.
    let user = match auth::token_from_headers(req.headers()) {
        Some(t) => auth::user_for_token(&s, &t).await,
        None => None,
    };
    let Some(user) = user else {
        return next.run(req).await;
    };
    let id = format!("{user}:{key}");

    match reserve(&s, &id, user).await {
        Ok(Reservation::Taken) => {}
        Ok(Reservation::Done(status, body)) => {
            let status = StatusCode::from_u16(status as u16).unwrap_or(StatusCode::OK);
            return (status, [(header::CONTENT_TYPE, "application/json")], body).into_response();
        }
        Ok(Reservation::InProgress) => {
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                [(header::RETRY_AFTER, "1")],
                Json(json!({ "error": "Questa modifica è già in elaborazione: verrà ritentata" })),
            )
                .into_response();
        }
        Err(e) => return e.into_response(),
    }

    let res = next.run(req).await;
    let (parts, body) = res.into_parts();
    let bytes = match axum::body::to_bytes(body, 16 * 1024 * 1024).await {
        Ok(b) => b,
        Err(_) => {
            let _ = sqlx::query("DELETE FROM mutations WHERE id = ? AND status = 0").bind(&id).execute(&s.db).await;
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        }
    };
    let st = parts.status;
    let definitive = st.is_success() || (st.is_client_error() && st != StatusCode::UNAUTHORIZED && st != StatusCode::TOO_MANY_REQUESTS);
    let saved = if definitive {
        sqlx::query("UPDATE mutations SET status = ?, body = ? WHERE id = ?")
            .bind(st.as_u16() as i64)
            .bind(String::from_utf8_lossy(&bytes).to_string())
            .bind(&id)
            .execute(&s.db)
            .await
    } else {
        sqlx::query("DELETE FROM mutations WHERE id = ? AND status = 0").bind(&id).execute(&s.db).await
    };
    if let Err(e) = saved {
        tracing::warn!("idempotenza: esito di {id} non registrato: {e}");
    }
    Response::from_parts(parts, Body::from(bytes))
}

enum Reservation {
    /// Chiave prenotata da questa richiesta: la modifica va eseguita.
    Taken,
    /// Modifica già eseguita: si ripete la risposta registrata.
    Done(i64, String),
    /// Un'altra richiesta con la stessa chiave è in corso.
    InProgress,
}

async fn reserve(s: &AppState, id: &str, user: i64) -> AppResult<Reservation> {
    for _ in 0..2 {
        let inserted = sqlx::query("INSERT OR IGNORE INTO mutations (id, user_id, status, body) VALUES (?, ?, 0, '')")
            .bind(id)
            .bind(user)
            .execute(&s.db)
            .await?
            .rows_affected();
        if inserted == 1 {
            return Ok(Reservation::Taken);
        }
        let row: Option<(i64, String, String)> = sqlx::query_as("SELECT status, body, created_at FROM mutations WHERE id = ?")
            .bind(id)
            .fetch_optional(&s.db)
            .await?;
        match row {
            // Tolta nel frattempo (errore temporaneo dell'altra richiesta): si riprova a prenotarla.
            None => continue,
            Some((0, _, created)) => {
                let started = chrono::DateTime::parse_from_rfc3339(&created).map(|d| d.with_timezone(&chrono::Utc));
                let abandoned = started.map(|d| (chrono::Utc::now() - d).num_seconds() > RESERVATION_TIMEOUT_SECS).unwrap_or(true);
                if !abandoned {
                    return Ok(Reservation::InProgress);
                }
                // Prenotazione rimasta appesa: la si riprende solo se nessun altro l'ha già ripresa.
                let taken = sqlx::query("UPDATE mutations SET created_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ? AND status = 0 AND created_at = ?")
                    .bind(id)
                    .bind(&created)
                    .execute(&s.db)
                    .await?
                    .rows_affected();
                return Ok(if taken == 1 { Reservation::Taken } else { Reservation::InProgress });
            }
            Some((status, body, _)) => return Ok(Reservation::Done(status, body)),
        }
    }
    Ok(Reservation::InProgress)
}
