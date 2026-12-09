use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::json;

/// Errore applicativo restituito dalle API come JSON `{ "error": "..." }`.
#[derive(Debug)]
pub enum AppError {
    NotFound,
    Unauthorized,
    Forbidden,
    BadRequest(String),
    Conflict(String),
    Internal(anyhow::Error),
}

pub type AppResult<T> = Result<T, AppError>;

impl AppError {
    /// Il messaggio per chi usa l'app (per gli errori interni, solo che qualcosa è andato storto).
    pub fn message(&self) -> String {
        match self {
            AppError::NotFound => "Elemento non trovato".into(),
            AppError::Unauthorized => "Accesso richiesto".into(),
            AppError::Forbidden => "Permesso negato".into(),
            AppError::BadRequest(m) | AppError::Conflict(m) => m.clone(),
            AppError::Internal(_) => "Errore interno del server".into(),
        }
    }
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let (status, msg) = match self {
            AppError::NotFound => (StatusCode::NOT_FOUND, "Elemento non trovato".to_string()),
            AppError::Unauthorized => (StatusCode::UNAUTHORIZED, "Accesso richiesto".to_string()),
            AppError::Forbidden => (StatusCode::FORBIDDEN, "Permesso negato".to_string()),
            AppError::BadRequest(m) => (StatusCode::BAD_REQUEST, m),
            AppError::Conflict(m) => (StatusCode::CONFLICT, m),
            AppError::Internal(e) => {
                tracing::error!("errore interno: {e:#}");
                (StatusCode::INTERNAL_SERVER_ERROR, "Errore interno del server".to_string())
            }
        };
        (status, Json(json!({ "error": msg }))).into_response()
    }
}

impl From<sqlx::Error> for AppError {
    fn from(e: sqlx::Error) -> Self {
        if let sqlx::Error::Database(db) = &e {
            if db.is_unique_violation() {
                return AppError::Conflict("Esiste già un elemento con questo valore".into());
            }
            if db.is_foreign_key_violation() {
                return AppError::BadRequest("Riferimento non valido".into());
            }
        }
        AppError::Internal(e.into())
    }
}

impl From<anyhow::Error> for AppError {
    fn from(e: anyhow::Error) -> Self {
        AppError::Internal(e)
    }
}

impl From<serde_json::Error> for AppError {
    fn from(e: serde_json::Error) -> Self {
        AppError::BadRequest(format!("Dati non validi: {e}"))
    }
}

pub fn bad(msg: impl Into<String>) -> AppError {
    AppError::BadRequest(msg.into())
}
