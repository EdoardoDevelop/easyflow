//! Chiavi API personali (per Claude e altri strumenti): elenco, creazione e revoca.

use axum::{
    extract::{Path, State},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::FromRow;

use crate::{
    api::now,
    auth::{self, CurrentUser},
    error::{bad, AppError, AppResult},
    AppState,
};

/// Le chiavi si gestiscono solo dall'app, non con un'altra chiave.
fn session_only(u: &CurrentUser) -> AppResult<()> {
    if u.api_key {
        Err(AppError::Forbidden)
    } else {
        Ok(())
    }
}

/// Massimo di chiavi attive per persona.
const MAX_TOKENS: i64 = 20;

#[derive(Serialize, FromRow)]
pub struct ApiToken {
    id: i64,
    name: String,
    prefix: String,
    created_at: String,
    last_used_at: Option<String>,
    /// Accesso fatto con il login OAuth (connettore di claude.ai), non una chiave creata a mano.
    oauth: bool,
}

pub async fn list(State(s): State<AppState>, u: CurrentUser) -> AppResult<Json<Vec<ApiToken>>> {
    session_only(&u)?;
    Ok(Json(
        sqlx::query_as("SELECT id, name, prefix, created_at, last_used_at, client_id IS NOT NULL AS oauth FROM api_tokens WHERE user_id = ? ORDER BY id DESC")
            .bind(u.id)
            .fetch_all(&s.db)
            .await?,
    ))
}

#[derive(Deserialize)]
pub struct NewToken {
    name: String,
}

/// Crea una chiave: la risposta contiene la chiave in chiaro, che non sarà più recuperabile.
pub async fn create(State(s): State<AppState>, u: CurrentUser, Json(b): Json<NewToken>) -> AppResult<Json<Value>> {
    session_only(&u)?;
    let name = b.name.trim();
    if name.is_empty() || name.chars().count() > 60 {
        return Err(bad("Dai alla chiave un nome (max 60 caratteri), es. «Claude sul PC dell'ufficio»"));
    }
    let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM api_tokens WHERE user_id = ? AND client_id IS NULL").bind(u.id).fetch_one(&s.db).await?;
    if n >= MAX_TOKENS {
        return Err(AppError::Conflict(format!("Hai già {MAX_TOKENS} chiavi: revocane qualcuna")));
    }
    let token = auth::new_api_token();
    let prefix: String = token.chars().take(12).collect();
    let created = now();
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO api_tokens (user_id, name, token_hash, prefix, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id",
    )
    .bind(u.id)
    .bind(name)
    .bind(auth::hash_token(&token))
    .bind(&prefix)
    .bind(&created)
    .fetch_one(&s.db)
    .await?;
    Ok(Json(json!({
        "id": id,
        "name": name,
        "prefix": prefix,
        "created_at": created,
        "last_used_at": null,
        "oauth": false,
        "token": token,
    })))
}

pub async fn delete(State(s): State<AppState>, u: CurrentUser, Path(id): Path<i64>) -> AppResult<Json<Value>> {
    session_only(&u)?;
    let r = sqlx::query("DELETE FROM api_tokens WHERE id = ? AND user_id = ?").bind(id).bind(u.id).execute(&s.db).await?;
    if r.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(Json(json!({ "ok": true })))
}
