//! Allegati dei lavori: elenco, caricamento, scaricamento ed eliminazione.
//!
//! Il file si carica con il corpo della richiesta così com'è (niente multipart): nome nell'header
//! `X-File-Name` (codificato come URL) e tipo in `Content-Type`. Si scarica con lo stesso accesso delle API,
//! quindi anche dall'app desktop e dagli schermi in ufficio (in sola lettura).

use axum::{
    body::Bytes,
    extract::{Path, State},
    http::{header, HeaderMap, HeaderValue},
    response::{IntoResponse, Response},
    Json,
};
use serde::Serialize;
use serde_json::{json, Value};
use sqlx::FromRow;

use crate::{
    api::now,
    auth::CurrentUser,
    error::{bad, AppError, AppResult},
    AppState,
};

/// Dimensione massima di un allegato.
pub const MAX_BYTES: usize = 25 * 1024 * 1024;

#[derive(Serialize, FromRow)]
pub struct Attachment {
    id: i64,
    work_item_id: i64,
    name: String,
    mime: String,
    size: i64,
    uploaded_by: Option<i64>,
    uploaded_by_name: Option<String>,
    created_at: String,
}

const SELECT: &str = "SELECT a.id, a.work_item_id, a.name, a.mime, a.size, a.uploaded_by, u.name AS uploaded_by_name, a.created_at
    FROM attachments a LEFT JOIN users u ON u.id = a.uploaded_by";

pub async fn list(State(s): State<AppState>, _u: CurrentUser, Path(item): Path<i64>) -> AppResult<Json<Vec<Attachment>>> {
    Ok(Json(
        sqlx::query_as(&format!("{SELECT} WHERE a.work_item_id = ? ORDER BY a.id DESC"))
            .bind(item)
            .fetch_all(&s.db)
            .await?,
    ))
}

/// Nome sicuro da mostrare e da usare nel download: niente percorsi né caratteri di controllo.
fn clean_name(raw: &str) -> String {
    let base = raw.rsplit(['/', '\\']).next().unwrap_or("").trim();
    let name: String = base.chars().filter(|c| !c.is_control() && !matches!(c, '"' | '<' | '>' | ':' | '|' | '?' | '*')).take(150).collect();
    if name.trim().is_empty() { "allegato".into() } else { name }
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(b) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(b);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub async fn upload(
    State(s): State<AppState>,
    u: CurrentUser,
    Path(item): Path<i64>,
    headers: HeaderMap,
    body: Bytes,
) -> AppResult<Json<Attachment>> {
    let exists: Option<i64> = sqlx::query_scalar("SELECT id FROM work_items WHERE id = ?").bind(item).fetch_optional(&s.db).await?;
    exists.ok_or(AppError::NotFound)?;
    if body.is_empty() {
        return Err(bad("Il file è vuoto"));
    }
    if body.len() > MAX_BYTES {
        return Err(bad(format!("Il file supera il limite di {} MB", MAX_BYTES / 1024 / 1024)));
    }
    let name = clean_name(&percent_decode(headers.get("x-file-name").and_then(|v| v.to_str().ok()).unwrap_or("allegato")));
    let mime = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|m| m.split(';').next().unwrap_or("").trim().to_lowercase())
        .filter(|m| !m.is_empty() && m.len() <= 100 && m.contains('/'))
        .unwrap_or_else(|| mime_guess::from_path(&name).first_or_octet_stream().to_string());
    let stored = uuid::Uuid::new_v4().simple().to_string();
    tokio::fs::create_dir_all(&s.files_dir).await.map_err(|e| AppError::Internal(e.into()))?;
    tokio::fs::write(s.files_dir.join(&stored), &body).await.map_err(|e| AppError::Internal(e.into()))?;
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO attachments (work_item_id, name, mime, size, stored, uploaded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id",
    )
    .bind(item)
    .bind(&name)
    .bind(&mime)
    .bind(body.len() as i64)
    .bind(&stored)
    .bind(u.id)
    .bind(now())
    .fetch_one(&s.db)
    .await?;
    Ok(Json(sqlx::query_as(&format!("{SELECT} WHERE a.id = ?")).bind(id).fetch_one(&s.db).await?))
}

/// Tipi mostrati direttamente nel browser; tutto il resto si scarica (un HTML caricato non viene mai eseguito).
fn inline_ok(mime: &str) -> bool {
    matches!(mime, "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "application/pdf" | "text/plain")
}

pub async fn download(State(s): State<AppState>, _u: CurrentUser, Path(id): Path<i64>) -> AppResult<Response> {
    let row: Option<(String, String, String)> =
        sqlx::query_as("SELECT name, mime, stored FROM attachments WHERE id = ?").bind(id).fetch_optional(&s.db).await?;
    let (name, mime, stored) = row.ok_or(AppError::NotFound)?;
    let data = tokio::fs::read(s.files_dir.join(&stored)).await.map_err(|_| AppError::NotFound)?;
    let ascii: String = name.chars().map(|c| if c.is_ascii_alphanumeric() || ".-_ ".contains(c) { c } else { '_' }).collect();
    let encoded: String = name.bytes().map(|b| if b.is_ascii_alphanumeric() || b".-_".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect();
    let disposition = format!("{}; filename=\"{ascii}\"; filename*=UTF-8''{encoded}", if inline_ok(&mime) { "inline" } else { "attachment" });
    let content_type = if inline_ok(&mime) { mime } else { "application/octet-stream".into() };
    let mut res = data.into_response();
    let h = res.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_str(&content_type).unwrap_or(HeaderValue::from_static("application/octet-stream")));
    h.insert(header::CONTENT_DISPOSITION, HeaderValue::from_str(&disposition).unwrap_or(HeaderValue::from_static("attachment")));
    h.insert("x-content-type-options", HeaderValue::from_static("nosniff"));
    h.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static("sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'"));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, max-age=3600"));
    Ok(res)
}

pub async fn delete(State(s): State<AppState>, u: CurrentUser, Path(id): Path<i64>) -> AppResult<Json<Value>> {
    let row: Option<(String, Option<i64>)> =
        sqlx::query_as("SELECT stored, uploaded_by FROM attachments WHERE id = ?").bind(id).fetch_optional(&s.db).await?;
    let (stored, by) = row.ok_or(AppError::NotFound)?;
    // Un membro elimina solo i propri allegati; pianificatori e amministratori tutti.
    if u.role == "member" && by != Some(u.id) {
        return Err(AppError::Forbidden);
    }
    sqlx::query("DELETE FROM attachments WHERE id = ?").bind(id).execute(&s.db).await?;
    let _ = tokio::fs::remove_file(s.files_dir.join(stored)).await;
    Ok(Json(json!({ "ok": true })))
}

/// File di un lavoro da cancellare dal disco (prima di eliminare il lavoro: le righe spariscono a cascata).
pub async fn files_of_item(s: &AppState, item: i64) -> AppResult<Vec<String>> {
    Ok(sqlx::query_scalar("SELECT stored FROM attachments WHERE work_item_id = ?").bind(item).fetch_all(&s.db).await?)
}

pub async fn remove_files(s: &AppState, stored: Vec<String>) {
    for f in stored {
        let _ = tokio::fs::remove_file(s.files_dir.join(f)).await;
    }
}
