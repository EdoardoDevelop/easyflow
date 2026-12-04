use argon2::{
    password_hash::{rand_core::OsRng, PasswordHash, PasswordHasher, PasswordVerifier, SaltString},
    Argon2,
};
use axum::{
    extract::FromRequestParts,
    http::{header, request::Parts, HeaderMap, Method},
};
use chrono::{Duration, Utc};
use sha2::{Digest, Sha256};

use crate::{error::AppError, AppState};

pub const COOKIE_NAME: &str = "tf_session";
pub const SESSION_DAYS: i64 = 30;

pub fn hash_password(password: &str) -> anyhow::Result<String> {
    let salt = SaltString::generate(&mut OsRng);
    Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|e| anyhow::anyhow!("hash password: {e}"))
}

pub fn verify_password(password: &str, hash: &str) -> bool {
    PasswordHash::new(hash)
        .map(|parsed| Argon2::default().verify_password(password.as_bytes(), &parsed).is_ok())
        .unwrap_or(false)
}

/// Hash che non corrisponde a nessuna password: per utenti senza accesso.
pub fn unusable_hash() -> String {
    hash_password(&format!("{}{}", uuid::Uuid::new_v4(), uuid::Uuid::new_v4())).unwrap_or_default()
}

pub fn validate_password(password: &str) -> Result<(), AppError> {
    if password.chars().count() < 8 {
        return Err(AppError::BadRequest("La password deve avere almeno 8 caratteri".into()));
    }
    Ok(())
}

pub async fn create_session(state: &AppState, user_id: i64) -> Result<String, AppError> {
    let token = format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple());
    let expires = (Utc::now() + Duration::days(SESSION_DAYS)).to_rfc3339();
    sqlx::query("INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)")
        .bind(&token)
        .bind(user_id)
        .bind(expires)
        .execute(&state.db)
        .await?;
    Ok(token)
}

pub fn session_cookie(state: &AppState, token: &str, max_age_secs: i64) -> String {
    let secure = if state.secure_cookies { "; Secure" } else { "" };
    format!("{COOKIE_NAME}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={max_age_secs}{secure}")
}

/// Token di sessione: header `Authorization: Bearer …` (app desktop, PWA) oppure cookie.
pub fn token_from_headers(headers: &HeaderMap) -> Option<String> {
    if let Some(t) = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(str::trim)
        .filter(|t| !t.is_empty())
    {
        return Some(t.to_string());
    }
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|kv| kv.trim().split_once('='))
        .find(|(k, _)| *k == COOKIE_NAME)
        .map(|(_, v)| v.to_string())
}

/// Prefisso delle chiavi API personali.
pub const API_TOKEN_PREFIX: &str = "efk_";
/// Prefisso delle chiavi create fino alla 0.4.10 (quando l'app si chiamava EasyFlow): restano valide.
pub const LEGACY_TOKEN_PREFIX: &str = "tfk_";

/// La stringa ha la forma di una chiave API (nuova `efk_` o vecchia `tfk_`).
pub fn is_api_token(token: &str) -> bool {
    token.starts_with(API_TOKEN_PREFIX) || token.starts_with(LEGACY_TOKEN_PREFIX)
}

/// Nuova chiave API casuale (256 bit).
pub fn new_api_token() -> String {
    format!("{API_TOKEN_PREFIX}{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple())
}

/// Hash SHA-256 (esadecimale) di una chiave API: nel database si salva solo questo.
pub fn hash_token(token: &str) -> String {
    Sha256::digest(token.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

/// Utente a cui appartiene un token (sessione o chiave API valida), senza altri controlli.
/// Serve al middleware di idempotenza per legare le chiavi `X-Mutation-Id` a chi le ha inviate.
pub async fn user_for_token(state: &AppState, token: &str) -> Option<i64> {
    let now = Utc::now();
    let session: Option<i64> = sqlx::query_scalar(
        "SELECT u.id FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires_at > ? AND u.active = 1",
    )
    .bind(token)
    .bind(now.to_rfc3339())
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten();
    if session.is_some() || !is_api_token(token) {
        return session;
    }
    sqlx::query_scalar(
        "SELECT u.id FROM api_tokens t JOIN users u ON u.id = t.user_id
         WHERE t.token_hash = ? AND u.active = 1 AND (t.expires_at IS NULL OR t.expires_at > ?)",
    )
    .bind(hash_token(token))
    .bind(now.format("%Y-%m-%dT%H:%M:%SZ").to_string())
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten()
}

/// Utente collegato: sessione (cookie o `Bearer`) oppure chiave API personale.
#[derive(Debug, Clone)]
pub struct CurrentUser {
    pub id: i64,
    pub role: String,
    /// Collegato con una chiave API (non con una sessione di accesso).
    pub api_key: bool,
    /// Schermo in ufficio: chiave di sola lettura (le richieste diverse da GET sono rifiutate).
    pub display: bool,
    /// Id della chiave dello schermo (solo per gli schermi in ufficio): serve a leggerne le impostazioni.
    pub display_id: Option<i64>,
}

impl CurrentUser {
    pub fn require_admin(&self) -> Result<(), AppError> {
        if self.role == "admin" {
            Ok(())
        } else {
            Err(AppError::Forbidden)
        }
    }
}

impl FromRequestParts<AppState> for CurrentUser {
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, Self::Rejection> {
        let token = token_from_headers(&parts.headers).ok_or(AppError::Unauthorized)?;
        let row: Option<(i64, String)> = sqlx::query_as(
            "SELECT u.id, u.role FROM sessions s JOIN users u ON u.id = s.user_id
             WHERE s.token = ? AND s.expires_at > ? AND u.active = 1",
        )
        .bind(&token)
        .bind(Utc::now().to_rfc3339())
        .fetch_optional(&state.db)
        .await?;
        if let Some((id, role)) = row {
            return Ok(CurrentUser { id, role, api_key: false, display: false, display_id: None });
        }
        if !is_api_token(&token) {
            return Err(AppError::Unauthorized);
        }
        let row: Option<(i64, i64, String, bool)> = sqlx::query_as(
            "SELECT t.id, u.id, u.role, t.display FROM api_tokens t JOIN users u ON u.id = t.user_id
             WHERE t.token_hash = ? AND u.active = 1 AND (t.expires_at IS NULL OR t.expires_at > ?)",
        )
        .bind(hash_token(&token))
        .bind(Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string())
        .fetch_optional(&state.db)
        .await?;
        let (token_id, id, role, display) = row.ok_or(AppError::Unauthorized)?;
        // Gli schermi in ufficio leggono soltanto: il controllo sta qui, quindi vale per ogni API.
        if display && parts.method != Method::GET {
            return Err(AppError::Forbidden);
        }
        // Ultimo utilizzo, aggiornato al massimo ogni 5 minuti.
        let now = Utc::now();
        let _ = sqlx::query("UPDATE api_tokens SET last_used_at = ? WHERE id = ? AND (last_used_at IS NULL OR last_used_at < ?)")
            .bind(now.format("%Y-%m-%dT%H:%M:%SZ").to_string())
            .bind(token_id)
            .bind((now - Duration::minutes(5)).format("%Y-%m-%dT%H:%M:%SZ").to_string())
            .execute(&state.db)
            .await;
        Ok(CurrentUser { id, role, api_key: true, display, display_id: display.then_some(token_id) })
    }
}
