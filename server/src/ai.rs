//! Assistente di EasyFlow: preferenze e chiave di Claude di ogni persona, e inoltro delle richieste a Claude.
//!
//! Il ciclo dell'assistente (strumenti sui dati, conferme) gira nel client, così funziona anche a server spento con la
//! copia locale. Quando il server risponde, il client manda qui le richieste a Claude: il server aggiunge la chiave
//! personale (cifrata, mai restituita) e inoltra il flusso così com'è. Nessun contenuto finisce nei log.

use std::time::Duration;

use axum::{
    body::{Body, Bytes},
    extract::State,
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    api::now,
    auth::CurrentUser,
    error::{bad, AppError, AppResult},
    zammad::{seal, server_key, unseal},
    AppState,
};

const MAX_PREFS: usize = 8000;

fn api_base() -> String {
    crate::env("ANTHROPIC_API").ok().filter(|v| !v.is_empty()).unwrap_or_else(|| "https://api.anthropic.com".into())
}

fn http() -> &'static reqwest::Client {
    static C: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    C.get_or_init(|| {
        reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(15))
            .user_agent("EasyFlow")
            .build()
            .expect("client HTTP")
    })
}

fn personal(u: &CurrentUser) -> AppResult<()> {
    if u.api_key || u.display {
        return Err(bad("L'assistente si usa dall'app, con il proprio accesso"));
    }
    Ok(())
}

async fn row(s: &AppState, user: i64) -> AppResult<Option<(Option<Vec<u8>>, String, String)>> {
    Ok(sqlx::query_as("SELECT key_enc, key_hint, prefs FROM user_ai WHERE user_id = ?").bind(user).fetch_optional(&s.db).await?)
}

/// Stato per la persona: se c'è la chiave (solo le ultime cifre) e le preferenze.
pub async fn get_ai(State(s): State<AppState>, u: CurrentUser) -> AppResult<Json<Value>> {
    personal(&u)?;
    let r = row(&s, u.id).await?;
    let (has_key, hint, prefs) = match r {
        Some((k, hint, prefs)) => (k.is_some(), hint, serde_json::from_str::<Value>(&prefs).unwrap_or(json!({}))),
        None => (false, String::new(), json!({})),
    };
    Ok(Json(json!({ "has_key": has_key, "key_hint": if has_key { hint } else { String::new() }, "prefs": prefs })))
}

pub async fn put_prefs(State(s): State<AppState>, u: CurrentUser, Json(prefs): Json<Value>) -> AppResult<Json<Value>> {
    personal(&u)?;
    let text = prefs.to_string();
    if !prefs.is_object() || text.len() > MAX_PREFS {
        return Err(bad("Preferenze dell'assistente non valide"));
    }
    sqlx::query(
        "INSERT INTO user_ai (user_id, prefs, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET prefs = excluded.prefs, updated_at = excluded.updated_at",
    )
    .bind(u.id)
    .bind(&text)
    .bind(now())
    .execute(&s.db)
    .await?;
    get_ai(State(s), u).await
}

#[derive(Deserialize)]
pub struct KeyBody {
    key: String,
}

/// Forma di una chiave API di Claude: stesso controllo del client (`aiKeyError` in web/src/lib/ai/prefs.ts).
pub(crate) fn check_key(key: &str) -> AppResult<()> {
    if !key.starts_with("sk-ant-") || key.len() < 30 || key.len() > 300 || !key.chars().all(|c| c.is_ascii_graphic()) {
        return Err(bad("Chiave di Claude non valida: deve iniziare con sk-ant- (Claude Console → API keys)"));
    }
    Ok(())
}

/// Prova la chiave con una richiesta che non costa nulla (elenco dei modelli).
async fn verify(key: &str) -> AppResult<()> {
    let res = http()
        .get(format!("{}/v1/models?limit=1", api_base()))
        .header("x-api-key", key)
        .header("anthropic-version", "2023-06-01")
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(|_| bad("Claude non risponde: riprova tra poco"))?;
    match res.status().as_u16() {
        200 => Ok(()),
        401 | 403 => Err(bad("Claude ha rifiutato la chiave: controlla di averla copiata tutta e che sia attiva")),
        c => Err(bad(format!("Claude ha risposto con un errore ({c}): riprova tra poco"))),
    }
}

pub async fn put_key(State(s): State<AppState>, u: CurrentUser, Json(b): Json<KeyBody>) -> AppResult<Json<Value>> {
    personal(&u)?;
    let key = b.key.trim().to_string();
    check_key(&key)?;
    verify(&key).await?;
    let sealed = seal(&server_key(&s.files_dir)?, &key)?;
    let hint: String = key.chars().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect();
    sqlx::query(
        "INSERT INTO user_ai (user_id, key_enc, key_hint, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET key_enc = excluded.key_enc, key_hint = excluded.key_hint, updated_at = excluded.updated_at",
    )
    .bind(u.id)
    .bind(sealed)
    .bind(hint)
    .bind(now())
    .execute(&s.db)
    .await?;
    get_ai(State(s), u).await
}

pub async fn delete_key(State(s): State<AppState>, u: CurrentUser) -> AppResult<Json<Value>> {
    personal(&u)?;
    sqlx::query("UPDATE user_ai SET key_enc = NULL, key_hint = '', updated_at = ? WHERE user_id = ?")
        .bind(now())
        .bind(u.id)
        .execute(&s.db)
        .await?;
    get_ai(State(s), u).await
}

/// `POST /api/ai/v1/messages`: inoltra la richiesta a Claude con la chiave della persona e restituisce la risposta
/// (anche in streaming) senza leggerla. Passano solo le intestazioni `anthropic-version` e `anthropic-beta`.
pub async fn messages(State(s): State<AppState>, u: CurrentUser, h: HeaderMap, body: Bytes) -> AppResult<Response> {
    personal(&u)?;
    let key = match row(&s, u.id).await? {
        Some((Some(sealed), _, _)) => {
            unseal(&server_key(&s.files_dir)?, &sealed).ok_or_else(|| bad("Chiave di Claude non leggibile: inseriscila di nuovo"))?
        }
        _ => return Err(bad("Inserisci prima la tua chiave di Claude (Impostazioni → Assistente)")),
    };
    if serde_json::from_slice::<Value>(&body).map(|v| !v.is_object()).unwrap_or(true) {
        return Err(bad("Richiesta all'assistente non valida"));
    }
    let header_of = |name: &str| h.get(name).and_then(|v| v.to_str().ok()).map(str::to_string);
    let mut req = http()
        .post(format!("{}/v1/messages", api_base()))
        .header("x-api-key", key)
        .header("anthropic-version", header_of("anthropic-version").unwrap_or_else(|| "2023-06-01".into()))
        .header(header::CONTENT_TYPE, "application/json")
        .body(body);
    if let Some(b) = header_of("anthropic-beta") {
        req = req.header("anthropic-beta", b);
    }
    let res = req.send().await.map_err(|_| AppError::Conflict("Claude non risponde: controlla la connessione del server".into()))?;
    let status = StatusCode::from_u16(res.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let ctype = res.headers().get(header::CONTENT_TYPE).cloned();
    let mut out = Response::builder().status(status).header(header::CACHE_CONTROL, "no-store").header("x-accel-buffering", "no");
    if let Some(c) = ctype {
        out = out.header(header::CONTENT_TYPE, c);
    }
    if let Some(id) = res.headers().get("request-id").cloned() {
        out = out.header("request-id", id);
    }
    Ok(out.body(Body::from_stream(res.bytes_stream())).map_err(|e| AppError::Internal(e.into()))?.into_response())
}

// ---------------------------------------------------------------- conversazioni e giornata, uguali su ogni dispositivo

/// Una conversazione intera, con le foto allegate (ridotte dall'app).
pub const MAX_CHAT: usize = 24 * 1024 * 1024;

fn chat_id(id: &str) -> AppResult<()> {
    if id.is_empty() || id.len() > 80 || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err(bad("Conversazione non valida"));
    }
    Ok(())
}

/// `GET /api/ai/chats`: elenco leggero (senza i messaggi), anche quelle tolte, per allineare i dispositivi.
pub async fn list_chats(State(s): State<AppState>, u: CurrentUser) -> AppResult<Json<Value>> {
    personal(&u)?;
    let rows: Vec<(String, String, String, bool)> =
        sqlx::query_as("SELECT id, title, updated, deleted FROM ai_chats WHERE user_id = ? ORDER BY updated DESC")
            .bind(u.id)
            .fetch_all(&s.db)
            .await?;
    Ok(Json(json!(rows
        .into_iter()
        .map(|(id, title, updated, deleted)| json!({ "id": id, "title": title, "updated": updated, "deleted": deleted }))
        .collect::<Vec<_>>())))
}

pub async fn get_chat(
    State(s): State<AppState>,
    u: CurrentUser,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> AppResult<Json<Value>> {
    personal(&u)?;
    chat_id(&id)?;
    let data: Option<String> = sqlx::query_scalar("SELECT data FROM ai_chats WHERE user_id = ? AND id = ? AND deleted = 0")
        .bind(u.id)
        .bind(&id)
        .fetch_optional(&s.db)
        .await?;
    let data = data.ok_or(AppError::NotFound)?;
    Ok(Json(serde_json::from_str(&data).unwrap_or(json!({}))))
}

/// `PUT /api/ai/chats/{id}`: la conversazione intera. Se sul server ce n'è una versione più recente resta quella
/// (risposta `stale: true`): il client la riprende.
pub async fn put_chat(
    State(s): State<AppState>,
    u: CurrentUser,
    axum::extract::Path(id): axum::extract::Path<String>,
    body: Bytes,
) -> AppResult<Json<Value>> {
    personal(&u)?;
    chat_id(&id)?;
    if body.len() > MAX_CHAT {
        return Err(bad("Conversazione troppo lunga: iniziane una nuova"));
    }
    let v: Value = serde_json::from_slice(&body).map_err(|_| bad("Conversazione non valida"))?;
    let updated =
        v["updated"].as_str().filter(|t| t.len() <= 40 && !t.is_empty()).ok_or_else(|| bad("Conversazione non valida"))?.to_string();
    if v["id"].as_str() != Some(id.as_str()) || !v["messages"].is_array() {
        return Err(bad("Conversazione non valida"));
    }
    let title: String = v["title"].as_str().unwrap_or("").chars().take(200).collect();
    let r = sqlx::query(
        "INSERT INTO ai_chats (user_id, id, title, updated, deleted, data) VALUES (?, ?, ?, ?, 0, ?)
         ON CONFLICT(user_id, id) DO UPDATE SET title = excluded.title, updated = excluded.updated, deleted = 0, data = excluded.data
         WHERE excluded.updated >= ai_chats.updated AND ai_chats.deleted = 0",
    )
    .bind(u.id)
    .bind(&id)
    .bind(title)
    .bind(updated)
    .bind(String::from_utf8_lossy(&body).into_owned())
    .execute(&s.db)
    .await?;
    Ok(Json(json!({ "ok": true, "stale": r.rows_affected() == 0 })))
}

/// `DELETE /api/ai/chats/{id}`: resta il segno, così sparisce anche dagli altri dispositivi.
pub async fn delete_chat(
    State(s): State<AppState>,
    u: CurrentUser,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> AppResult<Json<Value>> {
    personal(&u)?;
    chat_id(&id)?;
    let t = now();
    sqlx::query(
        "INSERT INTO ai_chats (user_id, id, title, updated, deleted, data) VALUES (?, ?, '', ?, 1, '{}')
         ON CONFLICT(user_id, id) DO UPDATE SET title = '', updated = excluded.updated, deleted = 1, data = '{}'",
    )
    .bind(u.id)
    .bind(&id)
    .bind(&t)
    .execute(&s.db)
    .await?;
    Ok(Json(json!({ "ok": true })))
}

/// `GET /api/ai/plan`: la giornata consigliata più recente (una al giorno per persona, non per dispositivo).
pub async fn get_plan(State(s): State<AppState>, u: CurrentUser) -> AppResult<Json<Value>> {
    personal(&u)?;
    let p: Option<Option<String>> =
        sqlx::query_scalar("SELECT plan FROM user_ai WHERE user_id = ?").bind(u.id).fetch_optional(&s.db).await?;
    Ok(Json(p.flatten().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null)))
}

pub async fn put_plan(State(s): State<AppState>, u: CurrentUser, body: Bytes) -> AppResult<Json<Value>> {
    personal(&u)?;
    if body.len() > MAX_CHAT {
        return Err(bad("Giornata troppo lunga"));
    }
    let v: Value = serde_json::from_slice(&body).map_err(|_| bad("Giornata non valida"))?;
    if !v["day"].is_string() || !v["text"].is_string() {
        return Err(bad("Giornata non valida"));
    }
    sqlx::query(
        "INSERT INTO user_ai (user_id, plan, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET plan = excluded.plan",
    )
    .bind(u.id)
    .bind(v.to_string())
    .bind(now())
    .execute(&s.db)
    .await?;
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------- consumi del piano

/// I limiti del piano di Claude dall'evento `rate_limit_event` che Claude Code manda a ogni turno (`rate_limit_info`:
/// `unifiedWindows` con `utilization` 0–1 e `resetsAt` in secondi): `{ windows: { five_hour: { pct, resets } … } }`,
/// percentuali 0–100. Solo le finestre con numeri sensati.
pub fn limits_from(info: &Value) -> Option<Value> {
    let w = info.get("unifiedWindows")?.as_object()?;
    let mut out = serde_json::Map::new();
    for (k, x) in w.iter().take(8) {
        if k.is_empty() || k.len() > 30 || !k.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_') {
            continue;
        }
        let (Some(u), Some(r)) = (x.get("utilization").and_then(Value::as_f64), x.get("resetsAt").and_then(Value::as_i64)) else {
            continue;
        };
        if !(0.0..=2.0).contains(&u) || r <= 0 {
            continue;
        }
        out.insert(k.clone(), json!({ "pct": ((u * 100.0).min(100.0) * 10.0).round() / 10.0, "resets": r }));
    }
    (!out.is_empty()).then(|| json!({ "windows": out }))
}

/// Il consumo di un turno (`steps`, `read`, `out`, `context`, `window`): solo numeri interi sensati.
pub fn usage_from(u: &Value, keys: [&str; 5]) -> Value {
    let n = |k: &str| u.get(k).and_then(Value::as_u64).filter(|n| *n < 1_000_000_000_000);
    if n(keys[0]).unwrap_or(0) == 0 {
        return Value::Null;
    }
    json!({
        "steps": n(keys[0]), "read": n(keys[1]).unwrap_or(0), "out": n(keys[2]).unwrap_or(0),
        "context": n(keys[3]).unwrap_or(0), "window": n(keys[4]).unwrap_or(0),
    })
}

pub async fn save_limits(s: &AppState, user: i64, limits: &Value) -> AppResult<Value> {
    let v = json!({ "windows": limits["windows"], "at": now() });
    sqlx::query(
        "INSERT INTO user_ai (user_id, limits, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET limits = excluded.limits",
    )
    .bind(user)
    .bind(v.to_string())
    .bind(now())
    .execute(&s.db)
    .await?;
    Ok(v)
}

/// `GET /api/ai/limits`: i limiti del piano dell'ultimo turno di Claude Code (`null` se nessuno).
pub async fn get_limits(State(s): State<AppState>, u: CurrentUser) -> AppResult<Json<Value>> {
    personal(&u)?;
    let v: Option<Option<String>> =
        sqlx::query_scalar("SELECT limits FROM user_ai WHERE user_id = ?").bind(u.id).fetch_optional(&s.db).await?;
    Ok(Json(v.flatten().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null)))
}

/// `PUT /api/ai/limits`: dall'app desktop dopo un turno di Claude Code sul PC (`rate_limit_info` così com'è).
pub async fn put_limits(State(s): State<AppState>, u: CurrentUser, Json(info): Json<Value>) -> AppResult<Json<Value>> {
    personal(&u)?;
    let l = limits_from(&info).ok_or_else(|| bad("Limiti non validi"))?;
    Ok(Json(save_limits(&s, u.id, &l).await?))
}

#[cfg(test)]
mod limits_tests {
    use super::*;

    #[test]
    fn from_turn() {
        let info = json!({ "status": "allowed", "unifiedWindows": {
            "five_hour": { "utilization": 0.26, "resetsAt": 1797214800, "status": "allowed" },
            "seven_day": { "utilization": 0.4412, "resetsAt": 1797422400 },
            "bad key": { "utilization": 0.1, "resetsAt": 1 },
            "seven_day_opus": { "utilization": 7, "resetsAt": 1 },
        }});
        let l = limits_from(&info).unwrap();
        assert_eq!(l["windows"]["five_hour"], json!({ "pct": 26.0, "resets": 1797214800 }));
        assert_eq!(l["windows"]["seven_day"]["pct"], json!(44.1));
        assert_eq!(l["windows"].as_object().unwrap().len(), 2);
        assert!(limits_from(&json!({ "unifiedWindows": {} })).is_none());
        let u = usage_from(
            &json!({ "passi": 3, "letti": 90000, "scritti": 500, "contesto": 31000, "finestra": 1000000 }),
            ["passi", "letti", "scritti", "contesto", "finestra"],
        );
        assert_eq!(u, json!({ "steps": 3, "read": 90000, "out": 500, "context": 31000, "window": 1000000 }));
        assert!(usage_from(&json!({ "passi": 0 }), ["passi", "letti", "scritti", "contesto", "finestra"]).is_null());
    }
}
