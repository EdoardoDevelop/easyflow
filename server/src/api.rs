//! API REST JSON sotto `/api`.

use std::collections::BTreeMap;

use axum::{
    extract::{Path, Query, State},
    http::{header, HeaderMap},
    response::IntoResponse,
    routing::{get, patch, post, put},
    Json, Router,
};
use chrono::{NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{FromRow, QueryBuilder, Sqlite, SqlitePool};

use crate::{
    auth::{self, CurrentUser},
    demo,
    error::{bad, AppError, AppResult},
    AppState,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/setup", get(setup_status).post(setup))
        .route("/auth/login", post(login))
        .route("/auth/logout", post(logout))
        .route("/auth/me", get(me))
        .route("/users", get(list_users).post(create_user))
        .route("/users/{id}", patch(update_user))
        .route("/users/{id}/otp-reset", post(reset_otp))
        .route("/customers", get(crate::customers::list).post(crate::customers::create))
        .route("/customers/{id}", patch(crate::customers::update).delete(crate::customers::delete))
        .route("/categories", get(crate::categories::list).post(crate::categories::create))
        .route("/categories/{id}", patch(crate::categories::update).delete(crate::categories::delete))
        .route("/projects", get(list_projects).post(create_project))
        .route("/projects/{id}", get(get_project).patch(update_project).delete(delete_project))
        .route("/projects/{id}/milestones", post(create_milestone))
        .route("/milestones/{id}", patch(update_milestone).delete(delete_milestone))
        .route("/work-items", get(list_work_items).post(create_work_item))
        .route("/work-items/{id}", get(get_work_item).patch(update_work_item).delete(delete_work_item))
        .route("/work-items/{id}/tasks", post(create_task))
        .route("/work-items/{id}/comments", post(create_comment))
        .route("/work-items/{id}/collaborators", put(set_collaborators))
        .route("/my-day", get(list_my_day))
        .route("/my-day/{id}", put(add_my_day).delete(remove_my_day))
        .route("/views", get(list_views).put(put_views))
        .route("/push/key", get(crate::push::key))
        .route("/push/subscriptions", post(crate::push::subscribe))
        .route("/push/unsubscribe", post(crate::push::unsubscribe))
        .route("/zammad/status", get(crate::zammad::status))
        .route("/zammad/token", get(crate::zammad::device_token).put(crate::zammad::put_token).delete(crate::zammad::delete_token))
        .route("/zammad/tickets", get(crate::zammad::search))
        .route("/zammad/import", post(crate::zammad::import))
        .route("/zammad/contacts", get(crate::zammad::contacts))
        .route("/zammad/groups", get(crate::zammad::groups))
        .route("/zammad/items/{id}", get(crate::zammad::get_link).delete(crate::zammad::unlink))
        .route("/zammad/items/{id}/link", post(crate::zammad::link))
        .route("/zammad/items/{id}/ticket", post(crate::zammad::create_ticket))
        .route("/zammad/desk/overviews", get(crate::zammad_desk::overviews))
        .route("/zammad/desk/overviews/{link}", get(crate::zammad_desk::overview))
        .route("/zammad/desk/search", get(crate::zammad_desk::find))
        .route("/zammad/desk/form", get(crate::zammad_desk::form))
        .route("/zammad/desk/text-modules", get(crate::zammad_desk::text_modules))
        .route("/zammad/desk/signature", get(crate::zammad_desk::group_signature))
        .route(
            "/signature",
            get(crate::zammad_desk::get_signature)
                .put(crate::zammad_desk::put_signature)
                .layer(axum::extract::DefaultBodyLimit::max(crate::zammad_desk::MAX_SIGNATURE * 4 / 3 + 65536)),
        )
        .route("/zammad/desk/customers", post(crate::zammad_desk::create_customer))
        .route(
            "/zammad/desk/tickets",
            post(crate::zammad_desk::create).layer(axum::extract::DefaultBodyLimit::max(crate::zammad_desk::MAX_UPLOAD * 4 / 3 + 65536)),
        )
        .route("/zammad/desk/tickets/{id}", get(crate::zammad_desk::get_ticket).put(crate::zammad_desk::update_ticket))
        .route(
            "/zammad/desk/tickets/{id}/articles",
            post(crate::zammad_desk::add_article)
                .layer(axum::extract::DefaultBodyLimit::max(crate::zammad_desk::MAX_UPLOAD * 4 / 3 + 65536)),
        )
        .route("/zammad/desk/tickets/{id}/tags", post(crate::zammad_desk::tag))
        .route("/zammad/desk/tickets/{id}/merge", post(crate::zammad_desk::merge))
        .route("/zammad/desk/tickets/{id}/history", get(crate::zammad_desk::history))
        .route("/zammad/desk/attachments/{ticket}/{article}/{file}", get(crate::zammad_desk::attachment))
        .route("/version", get(crate::update::version))
        .route("/server-update", get(crate::update::get))
        .route("/server-update/check", post(crate::update::check))
        .route("/server-update/request", post(crate::update::request).delete(crate::update::cancel))
        .route("/server-update/config", put(crate::update::config))
        .route("/m365/app", get(crate::m365::get_app).put(crate::m365::put_app).delete(crate::m365::delete_app))
        .route("/m365/status", get(crate::m365::status))
        .route("/m365/connect", post(crate::m365::connect))
        .route("/m365/callback", get(crate::m365::callback))
        .route("/m365/options", put(crate::m365::options))
        .route("/m365/context", get(crate::m365::context))
        .route("/ai", get(crate::ai::get_ai))
        .route("/ai/prefs", put(crate::ai::put_prefs))
        .route("/ai/key", put(crate::ai::put_key).delete(crate::ai::delete_key))
        .route("/ai/chats", get(crate::ai::list_chats))
        .route(
            "/ai/chats/{id}",
            get(crate::ai::get_chat)
                .put(crate::ai::put_chat)
                .delete(crate::ai::delete_chat)
                .layer(axum::extract::DefaultBodyLimit::max(crate::ai::MAX_CHAT + 1024 * 1024)),
        )
        .route("/ai/limits", get(crate::ai::get_limits).put(crate::ai::put_limits))
        .route("/ai/plan", get(crate::ai::get_plan).put(crate::ai::put_plan).layer(axum::extract::DefaultBodyLimit::max(5 * 1024 * 1024)))
        .route("/ai/server-engines", get(crate::agente::status))
        .route("/ai/server-engines/claude_code", put(crate::agente::put_claude).delete(crate::agente::delete_claude))
        .route("/ai/server-engines/agy/login", post(crate::agente::agy_login))
        .route("/ai/server-engines/agy/code", post(crate::agente::agy_code))
        .route("/ai/server-engines/agy/models", get(crate::agente::agy_models))
        .route("/ai/server-engines/{engine}", axum::routing::delete(crate::agente::delete_engine))
        // Con le foto allegate (fino a 8, ridotte dall'app).
        .route("/ai/turn", post(crate::agente::turn).layer(axum::extract::DefaultBodyLimit::max(16 * 1024 * 1024)))
        .route("/ai/turn/tool", post(crate::agente::tool_result).layer(axum::extract::DefaultBodyLimit::max(2 * 1024 * 1024)))
        .route("/ai/mcp", post(crate::agente::mcp))
        // Ogni passo rimanda la conversazione intera, foto comprese.
        .route("/ai/v1/messages", post(crate::ai::messages).layer(axum::extract::DefaultBodyLimit::max(30 * 1024 * 1024)))
        .route("/m365/sync", post(crate::m365::sync_now))
        .route("/m365/connection", axum::routing::delete(crate::m365::disconnect))
        .route("/tasks", get(list_tasks))
        .route("/tasks/{id}", patch(update_task).delete(delete_task))
        .route("/time-entries", get(list_time).post(create_time))
        .route("/time-entries/{id}", patch(update_time).delete(delete_time))
        .route("/activity", get(list_activity))
        .route("/settings", get(get_settings).put(put_settings))
        .route("/sync", get(crate::sync::pull))
        .route("/tokens", get(crate::tokens::list).post(crate::tokens::create))
        .route("/tokens/{id}", axum::routing::delete(crate::tokens::delete))
        .route(
            "/work-items/{id}/attachments",
            get(crate::attachments::list)
                .post(crate::attachments::upload)
                .layer(axum::extract::DefaultBodyLimit::max(crate::attachments::MAX_BYTES + 1024)),
        )
        .route("/attachments/{id}", get(crate::attachments::download).delete(crate::attachments::delete))
        .route("/displays", get(crate::tokens::list_displays).post(crate::tokens::create_display))
        .route("/displays/{id}", axum::routing::delete(crate::tokens::delete_display))
        .route("/displays/{id}/config", put(crate::tokens::set_display_config))
        .route("/displays/{id}/reload", post(crate::tokens::reload_display))
}

// ---------------------------------------------------------------- helper

pub fn now() -> String {
    Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

/// Sovrappone i campi di una richiesta PATCH al record corrente.
pub(crate) fn merge_json(base: &mut Value, patch: Value) -> AppResult<()> {
    merge(base, patch)
}

fn merge(base: &mut Value, patch: Value) -> AppResult<()> {
    match (base, patch) {
        (Value::Object(b), Value::Object(p)) => {
            for (k, v) in p {
                b.insert(k, v);
            }
            Ok(())
        }
        _ => Err(bad("Il corpo della richiesta deve essere un oggetto JSON")),
    }
}

/// Data di calendario `AAAA-MM-GG` che esiste davvero (niente 31 febbraio, anni bisestili corretti).
/// La stessa regola è in `isValidDate` di `web/src/lib/local/replica.ts`: i casi di prova comuni sono in
/// `server/tests/fixtures/validation.json`.
pub fn valid_date(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 10
        && b.iter().enumerate().all(|(i, c)| if i == 4 || i == 7 { *c == b'-' } else { c.is_ascii_digit() })
        && NaiveDate::parse_from_str(s, "%Y-%m-%d").is_ok()
}

/// Ora `H:MM`, `HH:MM` o `HH:MM:SS` normalizzata in `HH:MM`; `None` se non valida (stessa regola di `normTime` nel client).
pub fn parse_time(t: &str) -> Option<String> {
    let parts: Vec<&str> = t.split(':').collect();
    let num = |p: &str, min: usize, max: usize| (min..=max).contains(&p.len()) && p.bytes().all(|c| c.is_ascii_digit());
    let ok = match parts.as_slice() {
        [h, m] => num(h, 1, 2) && num(m, 2, 2),
        [h, m, sec] => num(h, 1, 2) && num(m, 2, 2) && num(sec, 2, 2) && sec.parse::<u32>().ok()? <= 59,
        _ => false,
    };
    let (h, m): (u32, u32) = (parts.first()?.parse().ok()?, parts.get(1)?.parse().ok()?);
    (ok && h <= 23 && m <= 59).then(|| format!("{h:02}:{m:02}"))
}

fn check_date(d: &Option<String>, field: &str) -> AppResult<()> {
    match d {
        Some(s) if !valid_date(s) => Err(bad(format!("Data di {field} non valida"))),
        _ => Ok(()),
    }
}

/// Ora facoltativa "HH:MM" (accetta anche "9:30" e "09:30:00"); vuota = nessuna ora.
fn norm_time(t: Option<String>, field: &str) -> AppResult<Option<String>> {
    let Some(t) = t.map(|t| t.trim().to_string()).filter(|t| !t.is_empty()) else {
        return Ok(None);
    };
    parse_time(&t).map(Some).ok_or_else(|| bad(format!("Ora di {field} non valida")))
}

/// Testo breve facoltativo (host, riferimenti): spazi tolti, vuoto = nessuno, al massimo 200 caratteri.
/// Stessa regola di `shortText` nel client.
fn short_text(v: Option<String>, field: &str) -> AppResult<Option<String>> {
    let v = v.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    if v.as_ref().is_some_and(|s| s.chars().count() > 200) {
        return Err(bad(format!("Il campo {field} è troppo lungo (max 200 caratteri)")));
    }
    Ok(v)
}

fn check_range(start: &Option<String>, end: &Option<String>) -> AppResult<()> {
    if let (Some(s), Some(e)) = (start, end) {
        if e < s {
            return Err(bad("La data di fine non può precedere quella di inizio"));
        }
    }
    Ok(())
}

fn one_of(v: &str, allowed: &[&str], field: &str) -> AppResult<()> {
    if allowed.contains(&v) {
        Ok(())
    } else {
        Err(bad(format!("Valore non valido per {field}: {v}")))
    }
}

fn not_empty(v: &str, field: &str) -> AppResult<()> {
    if v.trim().is_empty() {
        Err(bad(format!("Il campo {field} è obbligatorio")))
    } else {
        Ok(())
    }
}

pub async fn log_activity(
    db: &SqlitePool,
    actor: Option<i64>,
    work_item: Option<i64>,
    project: Option<i64>,
    action: &str,
    detail: &str,
) -> AppResult<()> {
    sqlx::query("INSERT INTO activity (actor_id, work_item_id, project_id, action, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(actor)
        .bind(work_item)
        .bind(project)
        .bind(action)
        .bind(detail)
        .bind(now())
        .execute(db)
        .await?;
    Ok(())
}

pub const STATUSES: &[&str] = &["inbox", "planned", "in_progress", "waiting", "blocked", "done", "cancelled"];
pub const PRIORITIES: &[&str] = &["urgent", "high", "normal", "low"];
pub const ROLES: &[&str] = &["admin", "planner", "member"];
pub const PROJECT_STATUSES: &[&str] = &["planned", "active", "on_hold", "done"];

// ---------------------------------------------------------------- setup & auth

#[derive(Serialize, FromRow)]
pub struct User {
    pub id: i64,
    pub name: String,
    pub email: String,
    pub role: String,
    pub title: String,
    pub capacity_hours: f64,
    pub active: bool,
    /// Chiave della tavolozza delle persone (vuoto = automatico).
    pub color: String,
    /// Verifica in due passaggi configurata.
    pub otp: bool,
}

pub(crate) const USER_COLS: &str = "id, name, email, role, title, capacity_hours, active, color, (totp_secret IS NOT NULL) AS otp";

/// Colori ammessi per le persone: gli stessi di `PERSON_COLORS` in web/src/lib/labels.ts.
const PERSON_COLORS: &[&str] = &["", "blue", "violet", "teal", "amber", "pink", "cyan", "green", "red", "orange", "slate"];

pub(crate) async fn load_user(db: &SqlitePool, id: i64) -> AppResult<User> {
    sqlx::query_as(&format!("SELECT {USER_COLS} FROM users WHERE id = ?")).bind(id).fetch_optional(db).await?.ok_or(AppError::NotFound)
}

async fn user_count(db: &SqlitePool) -> AppResult<i64> {
    Ok(sqlx::query_scalar("SELECT COUNT(*) FROM users").fetch_one(db).await?)
}

async fn setup_status(State(s): State<AppState>) -> AppResult<Json<Value>> {
    Ok(Json(json!({ "needs_setup": user_count(&s.db).await? == 0 })))
}

#[derive(Deserialize)]
struct SetupBody {
    name: String,
    email: String,
    password: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    team_name: Option<String>,
    #[serde(default)]
    demo: bool,
}

async fn setup(State(s): State<AppState>, Json(b): Json<SetupBody>) -> AppResult<impl IntoResponse> {
    if user_count(&s.db).await? > 0 {
        return Err(AppError::Conflict("Il workspace è già configurato".into()));
    }
    not_empty(&b.name, "nome")?;
    if !b.email.contains('@') {
        return Err(bad("Email non valida"));
    }
    auth::validate_password(&b.password)?;
    let hash = auth::hash_password(&b.password)?;
    let id: i64 =
        sqlx::query_scalar("INSERT INTO users (name, email, role, title, password_hash) VALUES (?, ?, 'admin', ?, ?) RETURNING id")
            .bind(b.name.trim())
            .bind(b.email.trim())
            .bind(b.title.trim())
            .bind(hash)
            .fetch_one(&s.db)
            .await?;
    if let Some(team) = b.team_name.filter(|t| !t.trim().is_empty()) {
        sqlx::query("UPDATE settings SET value = ? WHERE key = 'team_name'").bind(team.trim()).execute(&s.db).await?;
    }
    if b.demo {
        demo::seed(&s.db, id).await?;
    }
    // Niente sessione senza il secondo passaggio: si configura subito la verifica, poi si accede con il codice.
    second_factor(&s, id, b.email.trim(), None).await.map(Json)
}

/// Secondo passaggio dell'accesso: `Null` se il codice è giusto, altrimenti la risposta da dare al posto della
/// sessione (serve il codice, oppure la verifica è da configurare con il codice QR).
async fn second_factor(s: &AppState, id: i64, email: &str, code: Option<&str>) -> AppResult<Value> {
    use crate::otp::Outcome;
    match crate::otp::check(s, id, code, true).await? {
        Outcome::Passed => Ok(Value::Null),
        Outcome::Required => Ok(json!({ "otp": "required" })),
        Outcome::Setup { secret } => {
            let uri = crate::otp::uri(&secret, email);
            Ok(json!({ "otp": "setup", "secret": secret, "qr": crate::otp::qr_svg(&uri), "uri": uri }))
        }
        Outcome::NotConfigured => Err(AppError::Unauthorized),
        Outcome::Wrong => Err(bad("Codice non valido: controlla l'app di autenticazione e riprova")),
        Outcome::Blocked => Err(bad("Troppi codici sbagliati: riprova tra un quarto d'ora")),
    }
}

#[derive(Deserialize)]
struct LoginBody {
    email: String,
    password: String,
    /// Codice a 6 cifre della verifica in due passaggi (secondo invio, con la stessa password).
    #[serde(default)]
    code: Option<String>,
}

async fn login(State(s): State<AppState>, Json(b): Json<LoginBody>) -> AppResult<axum::response::Response> {
    let row: Option<(i64, String, bool)> =
        sqlx::query_as("SELECT id, password_hash, active FROM users WHERE email = ?").bind(b.email.trim()).fetch_optional(&s.db).await?;
    let (id, hash, active) = row.ok_or(AppError::Unauthorized)?;
    if !active || !auth::verify_password(&b.password, &hash) {
        return Err(AppError::Unauthorized);
    }
    let pending = second_factor(&s, id, b.email.trim(), b.code.as_deref()).await?;
    if !pending.is_null() {
        return Ok(Json(pending).into_response());
    }
    sqlx::query("DELETE FROM mutations WHERE created_at < datetime('now', '-30 days')").execute(&s.db).await?;
    sqlx::query("DELETE FROM sessions WHERE expires_at < ?").bind(Utc::now().to_rfc3339()).execute(&s.db).await?;
    let token = auth::create_session(&s, id).await?;
    let cookie = auth::session_cookie(&s, &token, auth::SESSION_DAYS * 86400);
    let user = load_user(&s.db, id).await?;
    Ok(([(header::SET_COOKIE, cookie)], Json(json!({ "user": user, "token": token }))).into_response())
}

async fn logout(State(s): State<AppState>, headers: HeaderMap) -> AppResult<impl IntoResponse> {
    let token = auth::token_from_headers(&headers);
    if let Some(t) = token {
        sqlx::query("DELETE FROM sessions WHERE token = ?").bind(t).execute(&s.db).await?;
    }
    Ok(([(header::SET_COOKIE, auth::session_cookie(&s, "", 0))], Json(json!({ "ok": true }))))
}

async fn me(State(s): State<AppState>, u: CurrentUser) -> AppResult<Json<User>> {
    // Gli schermi in ufficio non sono persone: niente profilo (e quindi niente collegamento MCP).
    if u.display {
        return Err(AppError::Forbidden);
    }
    Ok(Json(load_user(&s.db, u.id).await?))
}

// ---------------------------------------------------------------- users

async fn list_users(State(s): State<AppState>, _u: CurrentUser) -> AppResult<Json<Vec<User>>> {
    Ok(Json(sqlx::query_as(&format!("SELECT {USER_COLS} FROM users ORDER BY active DESC, id")).fetch_all(&s.db).await?))
}

#[derive(Deserialize, Serialize)]
struct UserFields {
    name: String,
    email: String,
    #[serde(default = "default_member")]
    role: String,
    #[serde(default)]
    title: String,
    #[serde(default = "default_capacity")]
    capacity_hours: f64,
    #[serde(default = "default_true")]
    active: bool,
    #[serde(default)]
    color: String,
    #[serde(default, skip_serializing)]
    password: Option<String>,
}
fn default_member() -> String {
    "member".into()
}
fn default_capacity() -> f64 {
    40.0
}
fn default_true() -> bool {
    true
}

fn validate_user(f: &UserFields) -> AppResult<()> {
    not_empty(&f.name, "nome")?;
    if !f.email.contains('@') {
        return Err(bad("Email non valida"));
    }
    one_of(&f.role, ROLES, "ruolo")?;
    if !(0.0..=80.0).contains(&f.capacity_hours) {
        return Err(bad("Capacità settimanale non valida"));
    }
    if !PERSON_COLORS.contains(&f.color.as_str()) {
        return Err(bad("Colore non valido"));
    }
    if let Some(p) = &f.password {
        auth::validate_password(p)?;
    }
    Ok(())
}

async fn create_user(State(s): State<AppState>, u: CurrentUser, Json(f): Json<UserFields>) -> AppResult<Json<User>> {
    u.require_admin()?;
    validate_user(&f)?;
    let hash = match &f.password {
        Some(p) => auth::hash_password(p)?,
        None => auth::unusable_hash(),
    };
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO users (name, email, role, title, capacity_hours, active, color, password_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
    )
    .bind(f.name.trim())
    .bind(f.email.trim())
    .bind(&f.role)
    .bind(f.title.trim())
    .bind(f.capacity_hours)
    .bind(f.active)
    .bind(&f.color)
    .bind(hash)
    .fetch_one(&s.db)
    .await?;
    Ok(Json(load_user(&s.db, id).await?))
}

async fn update_user(State(s): State<AppState>, u: CurrentUser, Path(id): Path<i64>, Json(patch): Json<Value>) -> AppResult<Json<User>> {
    let is_admin = u.role == "admin";
    if !is_admin && u.id != id {
        return Err(AppError::Forbidden);
    }
    let current = load_user(&s.db, id).await?;
    let mut v = serde_json::to_value(&current)?;
    merge(&mut v, patch)?;
    let f: UserFields = serde_json::from_value(v)?;
    validate_user(&f)?;
    if !is_admin && (f.role != current.role || f.active != current.active || f.capacity_hours != current.capacity_hours) {
        return Err(AppError::Forbidden);
    }
    if u.id == id && (f.role != "admin" && current.role == "admin" || !f.active) {
        return Err(bad("Non puoi togliere a te stesso il ruolo di amministratore o disattivarti"));
    }
    sqlx::query("UPDATE users SET name = ?, email = ?, role = ?, title = ?, capacity_hours = ?, active = ?, color = ? WHERE id = ?")
        .bind(f.name.trim())
        .bind(f.email.trim())
        .bind(&f.role)
        .bind(f.title.trim())
        .bind(f.capacity_hours)
        .bind(f.active)
        .bind(&f.color)
        .bind(id)
        .execute(&s.db)
        .await?;
    if let Some(p) = &f.password {
        sqlx::query("UPDATE users SET password_hash = ? WHERE id = ?").bind(auth::hash_password(p)?).bind(id).execute(&s.db).await?;
    }
    if !f.active {
        sqlx::query("DELETE FROM sessions WHERE user_id = ?").bind(id).execute(&s.db).await?;
    }
    Ok(Json(load_user(&s.db, id).await?))
}

/// L'amministratore toglie la verifica in due passaggi a una persona (telefono perso o cambiato): la persona esce da
/// tutti i dispositivi e al prossimo accesso la configura di nuovo.
async fn reset_otp(State(s): State<AppState>, u: CurrentUser, Path(id): Path<i64>) -> AppResult<Json<User>> {
    u.require_admin()?;
    load_user(&s.db, id).await?;
    crate::otp::reset(&s, id).await?;
    tracing::warn!("verifica in due passaggi azzerata per l'utente {id} dall'amministratore {}", u.id);
    Ok(Json(load_user(&s.db, id).await?))
}

// ---------------------------------------------------------------- projects

#[derive(Serialize, FromRow)]
pub(crate) struct Project {
    id: i64,
    name: String,
    description: String,
    customer_id: Option<i64>,
    owner_id: Option<i64>,
    status: String,
    start_date: Option<String>,
    end_date: Option<String>,
    created_at: String,
    open_items: i64,
    done_items: i64,
    total_items: i64,
    estimate_hours: f64,
    actual_hours: f64,
}

pub(crate) const PROJECT_SELECT: &str = "SELECT p.*,
    (SELECT COUNT(*) FROM work_items w WHERE w.project_id = p.id AND w.status NOT IN ('done','cancelled')) AS open_items,
    (SELECT COUNT(*) FROM work_items w WHERE w.project_id = p.id AND w.status = 'done') AS done_items,
    (SELECT COUNT(*) FROM work_items w WHERE w.project_id = p.id AND w.status != 'cancelled') AS total_items,
    (SELECT CAST(COALESCE(SUM(w.estimate_hours), 0) AS REAL) FROM work_items w WHERE w.project_id = p.id AND w.status != 'cancelled') AS estimate_hours,
    (SELECT CAST(COALESCE(SUM(t.hours), 0) AS REAL) FROM time_entries t JOIN work_items w ON w.id = t.work_item_id WHERE w.project_id = p.id) AS actual_hours
    FROM projects p";

async fn load_project(db: &SqlitePool, id: i64) -> AppResult<Project> {
    sqlx::query_as(&format!("{PROJECT_SELECT} WHERE p.id = ?")).bind(id).fetch_optional(db).await?.ok_or(AppError::NotFound)
}

async fn list_projects(State(s): State<AppState>, _u: CurrentUser) -> AppResult<Json<Vec<Project>>> {
    Ok(Json(
        sqlx::query_as(&format!(
            "{PROJECT_SELECT} ORDER BY CASE p.status WHEN 'active' THEN 0 WHEN 'planned' THEN 1 WHEN 'on_hold' THEN 2 ELSE 3 END, p.name"
        ))
        .fetch_all(&s.db)
        .await?,
    ))
}

#[derive(Deserialize)]
struct ProjectFields {
    name: String,
    #[serde(default)]
    description: String,
    customer_id: Option<i64>,
    owner_id: Option<i64>,
    #[serde(default = "default_planned")]
    status: String,
    start_date: Option<String>,
    end_date: Option<String>,
}
fn default_planned() -> String {
    "planned".into()
}

fn validate_project(f: &ProjectFields) -> AppResult<()> {
    not_empty(&f.name, "nome progetto")?;
    one_of(&f.status, PROJECT_STATUSES, "stato progetto")?;
    check_date(&f.start_date, "inizio")?;
    check_date(&f.end_date, "fine")?;
    check_range(&f.start_date, &f.end_date)
}

async fn create_project(State(s): State<AppState>, u: CurrentUser, Json(f): Json<ProjectFields>) -> AppResult<Json<Project>> {
    validate_project(&f)?;
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO projects (name, description, customer_id, owner_id, status, start_date, end_date, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
    )
    .bind(f.name.trim())
    .bind(f.description.trim())
    .bind(f.customer_id)
    .bind(f.owner_id)
    .bind(&f.status)
    .bind(&f.start_date)
    .bind(&f.end_date)
    .bind(now())
    .fetch_one(&s.db)
    .await?;
    log_activity(&s.db, Some(u.id), None, Some(id), "project_created", "").await?;
    Ok(Json(load_project(&s.db, id).await?))
}

#[derive(Serialize, FromRow)]
pub(crate) struct Milestone {
    id: i64,
    project_id: i64,
    title: String,
    date: String,
    done: bool,
}

async fn get_project(State(s): State<AppState>, _u: CurrentUser, Path(id): Path<i64>) -> AppResult<Json<Value>> {
    let p = load_project(&s.db, id).await?;
    let ms: Vec<Milestone> =
        sqlx::query_as("SELECT * FROM milestones WHERE project_id = ? ORDER BY date").bind(id).fetch_all(&s.db).await?;
    let mut v = serde_json::to_value(p)?;
    v["milestones"] = serde_json::to_value(ms)?;
    Ok(Json(v))
}

async fn update_project(
    State(s): State<AppState>,
    u: CurrentUser,
    Path(id): Path<i64>,
    Json(patch): Json<Value>,
) -> AppResult<Json<Project>> {
    let current = load_project(&s.db, id).await?;
    let old_status = current.status.clone();
    let mut v = serde_json::to_value(current)?;
    merge(&mut v, patch)?;
    let f: ProjectFields = serde_json::from_value(v)?;
    validate_project(&f)?;
    sqlx::query(
        "UPDATE projects SET name = ?, description = ?, customer_id = ?, owner_id = ?, status = ?, start_date = ?, end_date = ? WHERE id = ?",
    )
    .bind(f.name.trim())
    .bind(f.description.trim())
    .bind(f.customer_id)
    .bind(f.owner_id)
    .bind(&f.status)
    .bind(&f.start_date)
    .bind(&f.end_date)
    .bind(id)
    .execute(&s.db)
    .await?;
    if old_status != f.status {
        log_activity(&s.db, Some(u.id), None, Some(id), "project_status", &f.status).await?;
    }
    Ok(Json(load_project(&s.db, id).await?))
}

async fn delete_project(State(s): State<AppState>, u: CurrentUser, Path(id): Path<i64>) -> AppResult<Json<Value>> {
    if u.role == "member" {
        return Err(AppError::Forbidden);
    }
    let r = sqlx::query("DELETE FROM projects WHERE id = ?").bind(id).execute(&s.db).await?;
    if r.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize, Serialize)]
struct MilestoneFields {
    title: String,
    date: String,
    #[serde(default)]
    done: bool,
}

async fn create_milestone(
    State(s): State<AppState>,
    _u: CurrentUser,
    Path(project_id): Path<i64>,
    Json(f): Json<MilestoneFields>,
) -> AppResult<Json<Milestone>> {
    not_empty(&f.title, "titolo")?;
    check_date(&Some(f.date.clone()), "data")?;
    let m = sqlx::query_as("INSERT INTO milestones (project_id, title, date, done) VALUES (?, ?, ?, ?) RETURNING *")
        .bind(project_id)
        .bind(f.title.trim())
        .bind(&f.date)
        .bind(f.done)
        .fetch_one(&s.db)
        .await?;
    Ok(Json(m))
}

async fn update_milestone(
    State(s): State<AppState>,
    _u: CurrentUser,
    Path(id): Path<i64>,
    Json(patch): Json<Value>,
) -> AppResult<Json<Milestone>> {
    let cur: Milestone =
        sqlx::query_as("SELECT * FROM milestones WHERE id = ?").bind(id).fetch_optional(&s.db).await?.ok_or(AppError::NotFound)?;
    let mut v = serde_json::to_value(cur)?;
    merge(&mut v, patch)?;
    let f: MilestoneFields = serde_json::from_value(v)?;
    not_empty(&f.title, "titolo")?;
    check_date(&Some(f.date.clone()), "data")?;
    let m = sqlx::query_as("UPDATE milestones SET title = ?, date = ?, done = ? WHERE id = ? RETURNING *")
        .bind(f.title.trim())
        .bind(&f.date)
        .bind(f.done)
        .bind(id)
        .fetch_one(&s.db)
        .await?;
    Ok(Json(m))
}

async fn delete_milestone(State(s): State<AppState>, _u: CurrentUser, Path(id): Path<i64>) -> AppResult<Json<Value>> {
    sqlx::query("DELETE FROM milestones WHERE id = ?").bind(id).execute(&s.db).await?;
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------- work items

#[derive(Serialize, FromRow)]
pub(crate) struct WorkItem {
    pub(crate) id: i64,
    title: String,
    description: String,
    category: String,
    status: String,
    priority: String,
    owner_id: Option<i64>,
    project_id: Option<i64>,
    customer_id: Option<i64>,
    start_date: Option<String>,
    due_date: Option<String>,
    start_time: Option<String>,
    due_time: Option<String>,
    host: Option<String>,
    external_ref: Option<String>,
    estimate_hours: Option<f64>,
    tags: sqlx::types::Json<Vec<String>>,
    recurrence: Option<sqlx::types::Json<crate::recurrence::Recurrence>>,
    recurrence_prev_id: Option<i64>,
    created_by: Option<i64>,
    created_at: String,
    updated_at: String,
    completed_at: Option<String>,
    actual_hours: f64,
    tasks_total: i64,
    tasks_done: i64,
    collaborators: sqlx::types::Json<Vec<i64>>,
}

pub(crate) const WI_SELECT: &str = "SELECT w.*,
    (SELECT CAST(COALESCE(SUM(t.hours), 0) AS REAL) FROM time_entries t WHERE t.work_item_id = w.id) AS actual_hours,
    (SELECT COUNT(*) FROM tasks k WHERE k.work_item_id = w.id) AS tasks_total,
    (SELECT COUNT(*) FROM tasks k WHERE k.work_item_id = w.id AND k.done = 1) AS tasks_done,
    (SELECT json_group_array(c.user_id) FROM (SELECT user_id FROM collaborators WHERE work_item_id = w.id ORDER BY user_id) c) AS collaborators
    FROM work_items w";

async fn load_item(db: &SqlitePool, id: i64) -> AppResult<WorkItem> {
    sqlx::query_as(&format!("{WI_SELECT} WHERE w.id = ?")).bind(id).fetch_optional(db).await?.ok_or(AppError::NotFound)
}

#[derive(Deserialize)]
struct ItemQuery {
    /// `active` (predefinito), `archive` (completati/annullati) o `all`.
    scope: Option<String>,
    project_id: Option<i64>,
}

async fn list_work_items(State(s): State<AppState>, _u: CurrentUser, Query(q): Query<ItemQuery>) -> AppResult<Json<Vec<WorkItem>>> {
    let mut qb: QueryBuilder<Sqlite> = QueryBuilder::new(WI_SELECT);
    qb.push(" WHERE 1 = 1");
    match q.scope.as_deref().unwrap_or("active") {
        "archive" => {
            qb.push(" AND w.status IN ('done','cancelled')");
        }
        "all" => {}
        _ => {
            qb.push(" AND w.status NOT IN ('done','cancelled')");
        }
    }
    if let Some(p) = q.project_id {
        qb.push(" AND w.project_id = ").push_bind(p);
    }
    qb.push(" ORDER BY w.id DESC");
    Ok(Json(qb.build_query_as().fetch_all(&s.db).await?))
}

#[derive(Deserialize)]
pub(crate) struct WorkItemFields {
    title: String,
    #[serde(default)]
    description: String,
    #[serde(default = "default_internal")]
    category: String,
    #[serde(default = "default_inbox")]
    status: String,
    #[serde(default = "default_normal")]
    priority: String,
    owner_id: Option<i64>,
    project_id: Option<i64>,
    customer_id: Option<i64>,
    start_date: Option<String>,
    due_date: Option<String>,
    #[serde(default)]
    start_time: Option<String>,
    #[serde(default)]
    due_time: Option<String>,
    #[serde(default)]
    host: Option<String>,
    #[serde(default)]
    external_ref: Option<String>,
    estimate_hours: Option<f64>,
    #[serde(default)]
    tags: Vec<String>,
    /// Regola di ripetizione (vedi `recurrence.rs`); `null` = lavoro singolo.
    #[serde(default)]
    recurrence: Option<crate::recurrence::Recurrence>,
}
fn default_internal() -> String {
    "internal".into()
}
fn default_inbox() -> String {
    "inbox".into()
}
fn default_normal() -> String {
    "normal".into()
}

fn validate_item(f: &mut WorkItemFields) -> AppResult<()> {
    not_empty(&f.title, "titolo")?;
    not_empty(&f.category, "categoria")?;
    one_of(&f.status, STATUSES, "stato")?;
    one_of(&f.priority, PRIORITIES, "priorità")?;
    check_date(&f.start_date, "inizio")?;
    check_date(&f.due_date, "scadenza")?;
    check_range(&f.start_date, &f.due_date)?;
    // L'ora vale solo insieme alla sua data: togliendo la data si toglie anche l'ora.
    f.start_time = norm_time(f.start_time.take().filter(|_| f.start_date.is_some()), "inizio")?;
    f.due_time = norm_time(f.due_time.take().filter(|_| f.due_date.is_some()), "scadenza")?;
    if let (Some(sd), Some(dd), Some(st), Some(dt)) = (&f.start_date, &f.due_date, &f.start_time, &f.due_time) {
        if sd == dd && dt < st {
            return Err(bad("L'ora di scadenza non può precedere quella di inizio"));
        }
    }
    if let Some(h) = f.estimate_hours {
        if !(0.0..=10000.0).contains(&h) {
            return Err(bad("Stima ore non valida"));
        }
    }
    f.host = short_text(f.host.take(), "host / asset")?;
    f.external_ref = short_text(f.external_ref.take(), "riferimento esterno")?;
    f.recurrence = crate::recurrence::normalize(f.recurrence.take(), f.due_date.as_deref().or(f.start_date.as_deref()))?;
    f.tags = f
        .tags
        .iter()
        .map(|t| t.trim().to_lowercase())
        .filter(|t| !t.is_empty())
        .collect::<std::collections::BTreeSet<_>>()
        .into_iter()
        .collect();
    Ok(())
}

async fn project_customer(db: &SqlitePool, project_id: Option<i64>) -> AppResult<Option<i64>> {
    Ok(match project_id {
        Some(p) => sqlx::query_scalar("SELECT customer_id FROM projects WHERE id = ?").bind(p).fetch_optional(db).await?.flatten(),
        None => None,
    })
}

pub(crate) async fn create_work_item(
    State(s): State<AppState>,
    u: CurrentUser,
    Json(mut f): Json<WorkItemFields>,
) -> AppResult<Json<WorkItem>> {
    validate_item(&mut f)?;
    crate::categories::check(&s.db, &f.category).await?;
    if f.customer_id.is_none() {
        f.customer_id = project_customer(&s.db, f.project_id).await?;
    }
    let ts = now();
    let completed = matches!(f.status.as_str(), "done" | "cancelled").then(|| ts.clone());
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO work_items (title, description, category, status, priority, owner_id, project_id, customer_id,
            start_date, due_date, start_time, due_time, host, external_ref, estimate_hours, tags, recurrence, created_by, created_at, updated_at, completed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
    )
    .bind(f.title.trim())
    .bind(f.description.trim())
    .bind(&f.category)
    .bind(&f.status)
    .bind(&f.priority)
    .bind(f.owner_id)
    .bind(f.project_id)
    .bind(f.customer_id)
    .bind(&f.start_date)
    .bind(&f.due_date)
    .bind(&f.start_time)
    .bind(&f.due_time)
    .bind(&f.host)
    .bind(&f.external_ref)
    .bind(f.estimate_hours)
    .bind(sqlx::types::Json(&f.tags))
    .bind(f.recurrence.as_ref().map(sqlx::types::Json))
    .bind(u.id)
    .bind(&ts)
    .bind(&ts)
    .bind(completed)
    .fetch_one(&s.db)
    .await?;
    log_activity(&s.db, Some(u.id), Some(id), f.project_id, "created", &f.status).await?;
    Ok(Json(load_item(&s.db, id).await?))
}

pub(crate) async fn update_work_item(
    State(s): State<AppState>,
    u: CurrentUser,
    Path(id): Path<i64>,
    Json(patch): Json<Value>,
) -> AppResult<Json<WorkItem>> {
    let current = load_item(&s.db, id).await?;
    let (old_status, old_owner, old_project, old_completed) =
        (current.status.clone(), current.owner_id, current.project_id, current.completed_at.clone());
    let mut v = serde_json::to_value(current)?;
    merge(&mut v, patch)?;
    let mut f: WorkItemFields = serde_json::from_value(v)?;
    validate_item(&mut f)?;
    crate::categories::check(&s.db, &f.category).await?;
    if f.project_id != old_project && f.project_id.is_some() && f.customer_id.is_none() {
        f.customer_id = project_customer(&s.db, f.project_id).await?;
    }
    let closed = matches!(f.status.as_str(), "done" | "cancelled");
    let completed = if closed { old_completed.or_else(|| Some(now())) } else { None };
    sqlx::query(
        "UPDATE work_items SET title = ?, description = ?, category = ?, status = ?, priority = ?, owner_id = ?,
            project_id = ?, customer_id = ?, start_date = ?, due_date = ?, start_time = ?, due_time = ?,
            host = ?, external_ref = ?, estimate_hours = ?, tags = ?, recurrence = ?,
            updated_at = ?, completed_at = ? WHERE id = ?",
    )
    .bind(f.title.trim())
    .bind(f.description.trim())
    .bind(&f.category)
    .bind(&f.status)
    .bind(&f.priority)
    .bind(f.owner_id)
    .bind(f.project_id)
    .bind(f.customer_id)
    .bind(&f.start_date)
    .bind(&f.due_date)
    .bind(&f.start_time)
    .bind(&f.due_time)
    .bind(&f.host)
    .bind(&f.external_ref)
    .bind(f.estimate_hours)
    .bind(sqlx::types::Json(&f.tags))
    .bind(f.recurrence.as_ref().map(sqlx::types::Json))
    .bind(now())
    .bind(completed)
    .bind(id)
    .execute(&s.db)
    .await?;
    if old_owner != f.owner_id {
        // Il nuovo responsabile non resta anche tra i collaboratori.
        if let Some(o) = f.owner_id {
            sqlx::query("DELETE FROM collaborators WHERE work_item_id = ? AND user_id = ?").bind(id).bind(o).execute(&s.db).await?;
        }
    }
    if old_status != f.status {
        log_activity(&s.db, Some(u.id), Some(id), f.project_id, "status", &f.status).await?;
    } else if old_owner != f.owner_id {
        log_activity(&s.db, Some(u.id), Some(id), f.project_id, "assigned", &f.owner_id.map(|o| o.to_string()).unwrap_or_default()).await?;
    } else {
        log_activity(&s.db, Some(u.id), Some(id), f.project_id, "updated", "").await?;
    }
    // Lavoro ricorrente appena chiuso: il server crea la prossima occorrenza.
    if closed && !matches!(old_status.as_str(), "done" | "cancelled") && f.recurrence.is_some() {
        crate::recurrence::spawn_next(&s.db, id, u.id, &chrono::Local::now().format("%Y-%m-%d").to_string()).await?;
    }
    Ok(Json(load_item(&s.db, id).await?))
}

async fn delete_work_item(State(s): State<AppState>, u: CurrentUser, Path(id): Path<i64>) -> AppResult<Json<Value>> {
    let creator: Option<Option<i64>> =
        sqlx::query_scalar("SELECT created_by FROM work_items WHERE id = ?").bind(id).fetch_optional(&s.db).await?;
    let creator = creator.ok_or(AppError::NotFound)?;
    if u.role == "member" && creator != Some(u.id) {
        return Err(AppError::Forbidden);
    }
    let files = crate::attachments::files_of_item(&s, id).await?;
    sqlx::query("DELETE FROM work_items WHERE id = ?").bind(id).execute(&s.db).await?;
    crate::attachments::remove_files(&s, files).await;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Serialize, FromRow)]
pub(crate) struct Comment {
    id: i64,
    work_item_id: i64,
    author_id: Option<i64>,
    author_name: Option<String>,
    body: String,
    created_at: String,
}

async fn get_work_item(State(s): State<AppState>, _u: CurrentUser, Path(id): Path<i64>) -> AppResult<Json<Value>> {
    let item = load_item(&s.db, id).await?;
    let tasks: Vec<Task> =
        sqlx::query_as("SELECT * FROM tasks WHERE work_item_id = ? ORDER BY position, id").bind(id).fetch_all(&s.db).await?;
    let comments: Vec<Comment> = sqlx::query_as(
        "SELECT c.id, c.work_item_id, c.author_id, u.name AS author_name, c.body, c.created_at
         FROM comments c LEFT JOIN users u ON u.id = c.author_id WHERE c.work_item_id = ? ORDER BY c.created_at",
    )
    .bind(id)
    .fetch_all(&s.db)
    .await?;
    let time: Vec<TimeEntry> =
        sqlx::query_as("SELECT * FROM time_entries WHERE work_item_id = ? ORDER BY date DESC, id DESC").bind(id).fetch_all(&s.db).await?;
    let collaborators: Vec<i64> =
        sqlx::query_scalar("SELECT user_id FROM collaborators WHERE work_item_id = ?").bind(id).fetch_all(&s.db).await?;
    let mut v = serde_json::to_value(item)?;
    v["tasks"] = serde_json::to_value(tasks)?;
    v["comments"] = serde_json::to_value(comments)?;
    v["time_entries"] = serde_json::to_value(time)?;
    v["collaborators"] = serde_json::to_value(collaborators)?;
    Ok(Json(v))
}

#[derive(Deserialize)]
struct CommentBody {
    body: String,
}

async fn create_comment(
    State(s): State<AppState>,
    u: CurrentUser,
    Path(id): Path<i64>,
    Json(b): Json<CommentBody>,
) -> AppResult<Json<Comment>> {
    not_empty(&b.body, "commento")?;
    let item = load_item(&s.db, id).await?;
    let cid: i64 = sqlx::query_scalar("INSERT INTO comments (work_item_id, author_id, body, created_at) VALUES (?, ?, ?, ?) RETURNING id")
        .bind(id)
        .bind(u.id)
        .bind(b.body.trim())
        .bind(now())
        .fetch_one(&s.db)
        .await?;
    log_activity(&s.db, Some(u.id), Some(id), item.project_id, "commented", "").await?;
    // Chi è menzionato («@Nome») riceve un avviso anche se il lavoro non è suo.
    let people: Vec<(i64, String)> = sqlx::query_as("SELECT id, name FROM users WHERE active = 1").fetch_all(&s.db).await?;
    for who in crate::mentions::mentioned(&b.body, &people) {
        if who != u.id {
            log_activity(&s.db, Some(u.id), Some(id), item.project_id, "mentioned", &who.to_string()).await?;
        }
    }
    let c = sqlx::query_as(
        "SELECT c.id, c.work_item_id, c.author_id, u.name AS author_name, c.body, c.created_at
         FROM comments c LEFT JOIN users u ON u.id = c.author_id WHERE c.id = ?",
    )
    .bind(cid)
    .fetch_one(&s.db)
    .await?;
    Ok(Json(c))
}

async fn set_collaborators(
    State(s): State<AppState>,
    _u: CurrentUser,
    Path(id): Path<i64>,
    Json(ids): Json<Vec<i64>>,
) -> AppResult<Json<Vec<i64>>> {
    let item = load_item(&s.db, id).await?;
    // Solo persone esistenti, senza doppioni e senza il responsabile (che è già coinvolto).
    let known: Vec<i64> = sqlx::query_scalar("SELECT id FROM users").fetch_all(&s.db).await?;
    let ids: Vec<i64> = ids
        .into_iter()
        .filter(|u| known.contains(u) && Some(*u) != item.owner_id)
        .collect::<std::collections::BTreeSet<_>>()
        .into_iter()
        .collect();
    let mut tx = s.db.begin().await?;
    sqlx::query("DELETE FROM collaborators WHERE work_item_id = ?").bind(id).execute(&mut *tx).await?;
    for uid in &ids {
        sqlx::query("INSERT OR IGNORE INTO collaborators (work_item_id, user_id) VALUES (?, ?)")
            .bind(id)
            .bind(uid)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(Json(ids))
}

// ---------------------------------------------------------------- la mia giornata

#[derive(Serialize, FromRow)]
pub struct MyDayEntry {
    pub work_item_id: i64,
    pub day: String,
}

/// Lavori scelti dalla persona per la sua giornata (anche di giorni passati: il client propone di riprenderli).
pub async fn my_day(db: &SqlitePool, user: i64) -> AppResult<Vec<MyDayEntry>> {
    Ok(sqlx::query_as("SELECT work_item_id, day FROM my_day WHERE user_id = ? ORDER BY day, work_item_id").bind(user).fetch_all(db).await?)
}

async fn list_my_day(State(s): State<AppState>, u: CurrentUser) -> AppResult<Json<Vec<MyDayEntry>>> {
    Ok(Json(my_day(&s.db, u.id).await?))
}

#[derive(Deserialize)]
struct MyDayBody {
    day: String,
}

async fn add_my_day(
    State(s): State<AppState>,
    u: CurrentUser,
    Path(id): Path<i64>,
    Json(b): Json<MyDayBody>,
) -> AppResult<Json<MyDayEntry>> {
    if !valid_date(&b.day) {
        return Err(bad("data non valida"));
    }
    load_item(&s.db, id).await?;
    sqlx::query(
        "INSERT INTO my_day (user_id, work_item_id, day) VALUES (?, ?, ?)
         ON CONFLICT (user_id, work_item_id) DO UPDATE SET day = excluded.day WHERE day <> excluded.day",
    )
    .bind(u.id)
    .bind(id)
    .bind(&b.day)
    .execute(&s.db)
    .await?;
    Ok(Json(MyDayEntry { work_item_id: id, day: b.day }))
}

async fn remove_my_day(State(s): State<AppState>, u: CurrentUser, Path(id): Path<i64>) -> AppResult<Json<Value>> {
    sqlx::query("DELETE FROM my_day WHERE user_id = ? AND work_item_id = ?").bind(u.id).bind(id).execute(&s.db).await?;
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------- viste salvate

/// Al massimo tante viste per persona, nomi e filtri di lunghezza ragionevole.
const MAX_VIEWS: usize = 50;
const MAX_VIEW_NAME: usize = 60;
const MAX_VIEW_QS: usize = 1000;

#[derive(Serialize, Deserialize, FromRow)]
pub struct SavedView {
    pub name: String,
    pub qs: String,
}

/// Viste salvate della persona, nell'ordine in cui le ha messe.
pub async fn saved_views(db: &SqlitePool, user: i64) -> AppResult<Vec<SavedView>> {
    Ok(sqlx::query_as("SELECT name, qs FROM saved_views WHERE user_id = ? ORDER BY position, name").bind(user).fetch_all(db).await?)
}

async fn list_views(State(s): State<AppState>, u: CurrentUser) -> AppResult<Json<Vec<SavedView>>> {
    Ok(Json(saved_views(&s.db, u.id).await?))
}

/// Controlla e pulisce l'elenco: nomi senza spazi in più, non vuoti e senza doppioni (contano maiuscole e minuscole
/// come uguali). Stessa regola di `cleanViews` nella copia locale del client.
fn clean_views(list: Vec<SavedView>) -> AppResult<Vec<SavedView>> {
    if list.len() > MAX_VIEWS {
        return Err(bad(format!("Al massimo {MAX_VIEWS} viste salvate")));
    }
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::with_capacity(list.len());
    for v in list {
        let name = v.name.trim().to_string();
        if name.is_empty() {
            return Err(bad("Il nome della vista è obbligatorio"));
        }
        if name.chars().count() > MAX_VIEW_NAME || v.qs.chars().count() > MAX_VIEW_QS {
            return Err(bad("Nome o filtri della vista troppo lunghi"));
        }
        if !seen.insert(name.to_lowercase()) {
            return Err(bad(format!("Esiste già una vista «{name}»")));
        }
        out.push(SavedView { name, qs: v.qs });
    }
    Ok(out)
}

/// Sostituisce tutte le viste della persona con l'elenco ricevuto (aggiunta, rinomina, eliminazione e ordine).
async fn put_views(State(s): State<AppState>, u: CurrentUser, Json(list): Json<Vec<SavedView>>) -> AppResult<Json<Vec<SavedView>>> {
    let list = clean_views(list)?;
    let mut tx = s.db.begin().await?;
    sqlx::query("DELETE FROM saved_views WHERE user_id = ?").bind(u.id).execute(&mut *tx).await?;
    for (i, v) in list.iter().enumerate() {
        sqlx::query("INSERT INTO saved_views (user_id, position, name, qs) VALUES (?, ?, ?, ?)")
            .bind(u.id)
            .bind(i as i64)
            .bind(&v.name)
            .bind(&v.qs)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(Json(list))
}

// ---------------------------------------------------------------- tasks

#[derive(Serialize, FromRow)]
pub(crate) struct Task {
    id: i64,
    work_item_id: i64,
    title: String,
    assignee_id: Option<i64>,
    done: bool,
    start_date: Option<String>,
    duration_days: Option<i64>,
    progress: i64,
    predecessor_id: Option<i64>,
    is_milestone: bool,
    position: i64,
}

#[derive(Deserialize)]
struct TaskFields {
    title: String,
    assignee_id: Option<i64>,
    #[serde(default)]
    done: bool,
    start_date: Option<String>,
    duration_days: Option<i64>,
    #[serde(default)]
    progress: i64,
    predecessor_id: Option<i64>,
    #[serde(default)]
    is_milestone: bool,
    position: Option<i64>,
}

fn validate_task(f: &mut TaskFields) -> AppResult<()> {
    not_empty(&f.title, "titolo attività")?;
    check_date(&f.start_date, "inizio")?;
    if let Some(d) = f.duration_days {
        if !(0..=3650).contains(&d) {
            return Err(bad("Durata non valida"));
        }
    }
    f.progress = f.progress.clamp(0, 100);
    if f.done {
        f.progress = 100;
    } else if f.progress == 100 {
        f.done = true;
    }
    if f.is_milestone {
        f.duration_days = Some(0);
    }
    Ok(())
}

/// Fine di un'attività: inizio + durata − 1 (milestone e durata 0 finiscono il giorno d'inizio).
/// Stessa regola di `taskEnd` nel client.
fn task_end(start: NaiveDate, duration: Option<i64>) -> NaiveDate {
    start + chrono::Duration::days((duration.unwrap_or(1) - 1).max(0))
}

fn parse_day(s: &str) -> Option<NaiveDate> {
    NaiveDate::parse_from_str(s, "%Y-%m-%d").ok()
}

/// Controlla il predecessore scelto per un'attività (`task_id` è `None` per una nuova attività):
/// deve esistere, appartenere allo stesso lavoro o allo stesso progetto e non creare un ciclo.
/// Stesse regole di `checkPredecessor` in `web/src/lib/local/replica.ts`.
async fn check_predecessor(db: &SqlitePool, task_id: Option<i64>, item_id: i64, pred: Option<i64>) -> AppResult<()> {
    let Some(pred) = pred else { return Ok(()) };
    if Some(pred) == task_id {
        return Err(bad("Un'attività non può precedere sé stessa"));
    }
    let row: Option<(i64, Option<i64>)> =
        sqlx::query_as("SELECT k.work_item_id, w.project_id FROM tasks k JOIN work_items w ON w.id = k.work_item_id WHERE k.id = ?")
            .bind(pred)
            .fetch_optional(db)
            .await?;
    let Some((pred_item, pred_project)) = row else {
        return Err(bad("Il predecessore indicato non esiste"));
    };
    if pred_item != item_id {
        let project: Option<i64> = sqlx::query_scalar("SELECT project_id FROM work_items WHERE id = ?").bind(item_id).fetch_one(db).await?;
        if project.is_none() || project != pred_project {
            return Err(bad("Il predecessore deve essere un'attività dello stesso lavoro o dello stesso progetto"));
        }
    }
    // Risalendo la catena dei predecessori non si deve tornare a questa attività.
    if let Some(me) = task_id {
        let mut cur = Some(pred);
        let mut steps = 0;
        while let Some(c) = cur {
            if c == me {
                return Err(bad("Dipendenza circolare: questa attività verrebbe a precedere sé stessa"));
            }
            steps += 1;
            if steps > 10_000 {
                break;
            }
            cur = sqlx::query_scalar("SELECT predecessor_id FROM tasks WHERE id = ?").bind(c).fetch_optional(db).await?.flatten();
        }
    }
    Ok(())
}

/// Quando la fine di un'attività si sposta di `delta` giorni, le attività che la seguono (non completate e con
/// una data d'inizio) si spostano dello stesso numero di giorni; se così inizierebbero prima della fine del
/// predecessore, partono il giorno dopo. Lo spostamento si propaga a catena.
/// Stessa regola di `reschedule` in `web/src/lib/local/replica.ts`.
async fn reschedule(tx: &mut sqlx::SqliteConnection, id: i64, delta: i64) -> AppResult<()> {
    let mut stack = vec![(id, delta)];
    let mut seen = std::collections::HashSet::from([id]);
    while let Some((pred, d)) = stack.pop() {
        let (start, duration): (Option<String>, Option<i64>) =
            sqlx::query_as("SELECT start_date, duration_days FROM tasks WHERE id = ?").bind(pred).fetch_one(&mut *tx).await?;
        let Some(pred_end) = start.as_deref().and_then(parse_day).map(|s| task_end(s, duration)) else { continue };
        let next: Vec<(i64, String)> =
            sqlx::query_as("SELECT id, start_date FROM tasks WHERE predecessor_id = ? AND done = 0 AND start_date IS NOT NULL ORDER BY id")
                .bind(pred)
                .fetch_all(&mut *tx)
                .await?;
        for (sid, sstart) in next {
            let Some(st) = parse_day(&sstart) else { continue };
            if !seen.insert(sid) {
                continue;
            }
            let new_start = (st + chrono::Duration::days(d)).max(pred_end + chrono::Duration::days(1));
            let shift = (new_start - st).num_days();
            if shift != 0 {
                sqlx::query("UPDATE tasks SET start_date = ? WHERE id = ?")
                    .bind(new_start.format("%Y-%m-%d").to_string())
                    .bind(sid)
                    .execute(&mut *tx)
                    .await?;
                stack.push((sid, shift));
            }
        }
    }
    Ok(())
}

#[derive(Deserialize)]
struct TaskQuery {
    project_id: Option<i64>,
}

async fn list_tasks(State(s): State<AppState>, _u: CurrentUser, Query(q): Query<TaskQuery>) -> AppResult<Json<Vec<Task>>> {
    let mut qb: QueryBuilder<Sqlite> =
        QueryBuilder::new("SELECT k.* FROM tasks k JOIN work_items w ON w.id = k.work_item_id WHERE w.status != 'cancelled'");
    if let Some(p) = q.project_id {
        qb.push(" AND w.project_id = ").push_bind(p);
    }
    qb.push(" ORDER BY k.work_item_id, k.position, k.id");
    Ok(Json(qb.build_query_as().fetch_all(&s.db).await?))
}

async fn create_task(
    State(s): State<AppState>,
    _u: CurrentUser,
    Path(item_id): Path<i64>,
    Json(mut f): Json<TaskFields>,
) -> AppResult<Json<Task>> {
    validate_task(&mut f)?;
    load_item(&s.db, item_id).await?;
    check_predecessor(&s.db, None, item_id, f.predecessor_id).await?;
    let pos = match f.position {
        Some(p) => p,
        None => {
            sqlx::query_scalar::<_, i64>("SELECT COALESCE(MAX(position), 0) + 1 FROM tasks WHERE work_item_id = ?")
                .bind(item_id)
                .fetch_one(&s.db)
                .await?
        }
    };
    let t = sqlx::query_as(
        "INSERT INTO tasks (work_item_id, title, assignee_id, done, start_date, duration_days, progress, predecessor_id, is_milestone, position)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *",
    )
    .bind(item_id)
    .bind(f.title.trim())
    .bind(f.assignee_id)
    .bind(f.done)
    .bind(&f.start_date)
    .bind(f.duration_days)
    .bind(f.progress)
    .bind(f.predecessor_id)
    .bind(f.is_milestone)
    .bind(pos)
    .fetch_one(&s.db)
    .await?;
    Ok(Json(t))
}

async fn update_task(State(s): State<AppState>, _u: CurrentUser, Path(id): Path<i64>, Json(patch): Json<Value>) -> AppResult<Json<Task>> {
    let cur: Task = sqlx::query_as("SELECT * FROM tasks WHERE id = ?").bind(id).fetch_optional(&s.db).await?.ok_or(AppError::NotFound)?;
    // Spuntare/togliere la spunta comanda anche l'avanzamento.
    let mut patch = patch;
    if let Some(done) = patch.get("done").and_then(Value::as_bool) {
        if patch.get("progress").is_none() {
            patch["progress"] = json!(if done { 100 } else { 0 });
        }
    }
    let (item_id, old_pred) = (cur.work_item_id, cur.predecessor_id);
    let old_end = cur.start_date.as_deref().and_then(parse_day).map(|d| task_end(d, cur.duration_days));
    let mut v = serde_json::to_value(cur)?;
    merge(&mut v, patch)?;
    let mut f: TaskFields = serde_json::from_value(v)?;
    validate_task(&mut f)?;
    // Il predecessore si controlla quando cambia (i dati già salvati restano modificabili).
    if f.predecessor_id != old_pred {
        check_predecessor(&s.db, Some(id), item_id, f.predecessor_id).await?;
    }
    let new_end = f.start_date.as_deref().and_then(parse_day).map(|d| task_end(d, f.duration_days));
    let mut tx = s.db.begin().await?;
    let t: Task = sqlx::query_as(
        "UPDATE tasks SET title = ?, assignee_id = ?, done = ?, start_date = ?, duration_days = ?, progress = ?,
            predecessor_id = ?, is_milestone = ?, position = COALESCE(?, position) WHERE id = ? RETURNING *",
    )
    .bind(f.title.trim())
    .bind(f.assignee_id)
    .bind(f.done)
    .bind(&f.start_date)
    .bind(f.duration_days)
    .bind(f.progress)
    .bind(f.predecessor_id)
    .bind(f.is_milestone)
    .bind(f.position)
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if let (Some(a), Some(b)) = (old_end, new_end) {
        let delta = (b - a).num_days();
        if delta != 0 {
            reschedule(&mut tx, id, delta).await?;
        }
    }
    tx.commit().await?;
    Ok(Json(t))
}

async fn delete_task(State(s): State<AppState>, _u: CurrentUser, Path(id): Path<i64>) -> AppResult<Json<Value>> {
    sqlx::query("DELETE FROM tasks WHERE id = ?").bind(id).execute(&s.db).await?;
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------- time entries

#[derive(Serialize, FromRow)]
pub(crate) struct TimeEntry {
    id: i64,
    work_item_id: i64,
    task_id: Option<i64>,
    user_id: i64,
    date: String,
    hours: f64,
    note: String,
    created_at: String,
}

#[derive(Deserialize)]
struct TimeQuery {
    user_id: Option<i64>,
    work_item_id: Option<i64>,
    from: Option<String>,
    to: Option<String>,
}

async fn list_time(State(s): State<AppState>, _u: CurrentUser, Query(q): Query<TimeQuery>) -> AppResult<Json<Vec<TimeEntry>>> {
    let mut qb: QueryBuilder<Sqlite> = QueryBuilder::new("SELECT * FROM time_entries WHERE 1 = 1");
    if let Some(u) = q.user_id {
        qb.push(" AND user_id = ").push_bind(u);
    }
    if let Some(w) = q.work_item_id {
        qb.push(" AND work_item_id = ").push_bind(w);
    }
    if let Some(f) = q.from {
        qb.push(" AND date >= ").push_bind(f);
    }
    if let Some(t) = q.to {
        qb.push(" AND date <= ").push_bind(t);
    }
    qb.push(" ORDER BY date, id");
    Ok(Json(qb.build_query_as().fetch_all(&s.db).await?))
}

#[derive(Deserialize)]
struct TimeFields {
    work_item_id: i64,
    task_id: Option<i64>,
    user_id: Option<i64>,
    date: String,
    hours: f64,
    #[serde(default)]
    note: String,
}

fn validate_time(f: &TimeFields, u: &CurrentUser) -> AppResult<i64> {
    check_date(&Some(f.date.clone()), "data")?;
    if !(f.hours > 0.0 && f.hours <= 24.0) {
        return Err(bad("Le ore devono essere tra 0 e 24"));
    }
    let user = f.user_id.unwrap_or(u.id);
    if user != u.id && u.role == "member" {
        return Err(AppError::Forbidden);
    }
    Ok(user)
}

async fn create_time(State(s): State<AppState>, u: CurrentUser, Json(f): Json<TimeFields>) -> AppResult<Json<TimeEntry>> {
    let user = validate_time(&f, &u)?;
    let item = load_item(&s.db, f.work_item_id).await?;
    let t = sqlx::query_as(
        "INSERT INTO time_entries (work_item_id, task_id, user_id, date, hours, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *",
    )
    .bind(f.work_item_id)
    .bind(f.task_id)
    .bind(user)
    .bind(&f.date)
    .bind(f.hours)
    .bind(f.note.trim())
    .bind(now())
    .fetch_one(&s.db)
    .await?;
    log_activity(&s.db, Some(user), Some(f.work_item_id), item.project_id, "logged", &format!("{}", f.hours)).await?;
    Ok(Json(t))
}

async fn load_time(db: &SqlitePool, id: i64) -> AppResult<TimeEntry> {
    sqlx::query_as("SELECT * FROM time_entries WHERE id = ?").bind(id).fetch_optional(db).await?.ok_or(AppError::NotFound)
}

async fn update_time(
    State(s): State<AppState>,
    u: CurrentUser,
    Path(id): Path<i64>,
    Json(patch): Json<Value>,
) -> AppResult<Json<TimeEntry>> {
    let cur = load_time(&s.db, id).await?;
    if cur.user_id != u.id && u.role == "member" {
        return Err(AppError::Forbidden);
    }
    let mut v = serde_json::to_value(cur)?;
    merge(&mut v, patch)?;
    let f: TimeFields = serde_json::from_value(v)?;
    let user = validate_time(&f, &u)?;
    let t = sqlx::query_as(
        "UPDATE time_entries SET work_item_id = ?, task_id = ?, user_id = ?, date = ?, hours = ?, note = ? WHERE id = ? RETURNING *",
    )
    .bind(f.work_item_id)
    .bind(f.task_id)
    .bind(user)
    .bind(&f.date)
    .bind(f.hours)
    .bind(f.note.trim())
    .bind(id)
    .fetch_one(&s.db)
    .await?;
    Ok(Json(t))
}

async fn delete_time(State(s): State<AppState>, u: CurrentUser, Path(id): Path<i64>) -> AppResult<Json<Value>> {
    let cur = load_time(&s.db, id).await?;
    if cur.user_id != u.id && u.role == "member" {
        return Err(AppError::Forbidden);
    }
    sqlx::query("DELETE FROM time_entries WHERE id = ?").bind(id).execute(&s.db).await?;
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------- activity

#[derive(Serialize, FromRow)]
pub(crate) struct Activity {
    id: i64,
    actor_id: Option<i64>,
    actor_name: Option<String>,
    work_item_id: Option<i64>,
    work_item_title: Option<String>,
    project_id: Option<i64>,
    action: String,
    detail: String,
    created_at: String,
}

#[derive(Deserialize)]
struct ActivityQuery {
    limit: Option<i64>,
    project_id: Option<i64>,
    work_item_id: Option<i64>,
}

async fn list_activity(State(s): State<AppState>, _u: CurrentUser, Query(q): Query<ActivityQuery>) -> AppResult<Json<Vec<Activity>>> {
    let mut qb: QueryBuilder<Sqlite> = QueryBuilder::new(
        "SELECT a.id, a.actor_id, u.name AS actor_name, a.work_item_id, w.title AS work_item_title,
                COALESCE(a.project_id, w.project_id) AS project_id, a.action, a.detail, a.created_at
         FROM activity a
         LEFT JOIN users u ON u.id = a.actor_id
         LEFT JOIN work_items w ON w.id = a.work_item_id
         WHERE 1 = 1",
    );
    if let Some(p) = q.project_id {
        qb.push(" AND (a.project_id = ").push_bind(p).push(" OR w.project_id = ").push_bind(p).push(")");
    }
    if let Some(w) = q.work_item_id {
        qb.push(" AND a.work_item_id = ").push_bind(w);
    }
    qb.push(" ORDER BY a.created_at DESC, a.id DESC LIMIT ").push_bind(q.limit.unwrap_or(20).clamp(1, 200));
    Ok(Json(qb.build_query_as().fetch_all(&s.db).await?))
}

// ---------------------------------------------------------------- settings

const SETTING_KEYS: &[&str] =
    &["team_name", "weekly_capacity", "billable_flag", "timesheet_approval", "display_config", "zammad_url", "zammad_group", "m365_mail"];

/// Configurazione degli schermi in ufficio: oggetto JSON di al massimo 8000 caratteri. I singoli valori li
/// normalizza lo schermo (`parseDisplayConfig` in web/src/lib/displayConfig.ts); stesso controllo di
/// `displayConfigError` nel client.
pub(crate) fn check_display_config(v: &str) -> AppResult<()> {
    if v.chars().count() > 8000 {
        return Err(bad("La configurazione degli schermi è troppo grande"));
    }
    match serde_json::from_str::<Value>(v) {
        Ok(Value::Object(_)) => Ok(()),
        _ => Err(bad("Configurazione degli schermi non valida")),
    }
}

async fn get_settings(State(s): State<AppState>, _u: CurrentUser) -> AppResult<Json<BTreeMap<String, String>>> {
    let rows: Vec<(String, String)> = sqlx::query_as("SELECT key, value FROM settings").fetch_all(&s.db).await?;
    Ok(Json(rows.into_iter().collect()))
}

async fn put_settings(
    State(s): State<AppState>,
    u: CurrentUser,
    Json(body): Json<BTreeMap<String, String>>,
) -> AppResult<Json<BTreeMap<String, String>>> {
    u.require_admin()?;
    for (k, v) in &body {
        one_of(k, SETTING_KEYS, "impostazione")?;
        if k == "display_config" {
            check_display_config(v.trim())?;
        }
        let value = if k == "zammad_url" { crate::zammad::check_url(v)? } else { v.trim().to_string() };
        sqlx::query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
            .bind(k)
            .bind(value)
            .execute(&s.db)
            .await?;
    }
    get_settings(State(s), u).await
}
