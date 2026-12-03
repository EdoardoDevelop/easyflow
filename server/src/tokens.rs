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
        sqlx::query_as("SELECT id, name, prefix, created_at, last_used_at, client_id IS NOT NULL AS oauth FROM api_tokens WHERE user_id = ? AND display = 0 ORDER BY id DESC")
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
    let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM api_tokens WHERE user_id = ? AND client_id IS NULL AND display = 0").bind(u.id).fetch_one(&s.db).await?;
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
    let r = sqlx::query("DELETE FROM api_tokens WHERE id = ? AND user_id = ? AND display = 0").bind(id).bind(u.id).execute(&s.db).await?;
    if r.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------- schermi in ufficio

/// Massimo di schermi collegati.
const MAX_DISPLAYS: i64 = 20;

/// Gli schermi li gestisce un amministratore, dall'app (non con una chiave).
fn admin_session(u: &CurrentUser) -> AppResult<()> {
    session_only(u)?;
    u.require_admin()
}

#[derive(Serialize, FromRow)]
pub struct Display {
    id: i64,
    name: String,
    prefix: String,
    created_at: String,
    last_used_at: Option<String>,
    /// Amministratore che l'ha creato: se viene disattivato, lo schermo smette di funzionare.
    created_by: Option<String>,
    /// Configurazione propria dello schermo (JSON); `None` = usa quella predefinita.
    display_config: Option<String>,
}

pub async fn list_displays(State(s): State<AppState>, u: CurrentUser) -> AppResult<Json<Vec<Display>>> {
    admin_session(&u)?;
    Ok(Json(
        sqlx::query_as(
            "SELECT t.id, t.name, t.prefix, t.created_at, t.last_used_at, u.name AS created_by, t.display_config
             FROM api_tokens t LEFT JOIN users u ON u.id = t.user_id WHERE t.display = 1 ORDER BY t.id DESC",
        )
        .fetch_all(&s.db)
        .await?,
    ))
}

/// Crea uno schermo: la risposta contiene la chiave in chiaro, che non sarà più recuperabile.
pub async fn create_display(State(s): State<AppState>, u: CurrentUser, Json(b): Json<NewToken>) -> AppResult<Json<Value>> {
    admin_session(&u)?;
    let name = b.name.trim();
    if name.is_empty() || name.chars().count() > 60 {
        return Err(bad("Dai allo schermo un nome (max 60 caratteri), es. «TV sala riunioni»"));
    }
    let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM api_tokens WHERE display = 1").fetch_one(&s.db).await?;
    if n >= MAX_DISPLAYS {
        return Err(AppError::Conflict(format!("Ci sono già {MAX_DISPLAYS} schermi: revocane qualcuno")));
    }
    let token = auth::new_api_token();
    let prefix: String = token.chars().take(12).collect();
    let created = now();
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO api_tokens (user_id, name, token_hash, prefix, created_at, display) VALUES (?, ?, ?, ?, ?, 1) RETURNING id",
    )
    .bind(u.id)
    .bind(name)
    .bind(auth::hash_token(&token))
    .bind(&prefix)
    .bind(&created)
    .fetch_one(&s.db)
    .await?;
    Ok(Json(json!({ "id": id, "name": name, "prefix": prefix, "created_at": created, "token": token })))
}

pub async fn delete_display(State(s): State<AppState>, u: CurrentUser, Path(id): Path<i64>) -> AppResult<Json<Value>> {
    admin_session(&u)?;
    let r = sqlx::query("DELETE FROM api_tokens WHERE id = ? AND display = 1").bind(id).execute(&s.db).await?;
    if r.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct DisplaySettings {
    /// Configurazione propria (testo JSON); `null` = torna a quella predefinita.
    config: Option<String>,
}

/// Imposta (o toglie) la configurazione propria di uno schermo. Lo schermo la riceve alla sincronizzazione successiva.
pub async fn set_display_config(
    State(s): State<AppState>,
    u: CurrentUser,
    Path(id): Path<i64>,
    Json(b): Json<DisplaySettings>,
) -> AppResult<Json<Value>> {
    admin_session(&u)?;
    let config = b.config.map(|c| c.trim().to_string()).filter(|c| !c.is_empty());
    if let Some(c) = &config {
        crate::api::check_display_config(c)?;
    }
    let r = sqlx::query("UPDATE api_tokens SET display_config = ? WHERE id = ? AND display = 1")
        .bind(&config)
        .bind(id)
        .execute(&s.db)
        .await?;
    if r.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(Json(json!({ "ok": true, "display_config": config })))
}

/// Chiede a uno schermo di ricaricare la pagina (alla sincronizzazione successiva).
pub async fn reload_display(State(s): State<AppState>, u: CurrentUser, Path(id): Path<i64>) -> AppResult<Json<Value>> {
    admin_session(&u)?;
    let r = sqlx::query("UPDATE api_tokens SET display_reload = display_reload + 1 WHERE id = ? AND display = 1")
        .bind(id)
        .execute(&s.db)
        .await?;
    if r.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(Json(json!({ "ok": true })))
}
