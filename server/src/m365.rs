//! Microsoft 365: il calendario di Outlook e Microsoft To Do, nei due sensi, con l'account aziendale di ognuno.
//!
//! - L'amministratore registra EasyFlow in Entra ID (tenant, id dell'applicazione, segreto) e lo scrive in
//!   Impostazioni → Integrazioni. Il segreto resta sul server, cifrato con la chiave del server (`zammad::seal`).
//! - Ognuno collega il proprio account (accesso Microsoft con codice + PKCE, permessi delegati `Calendars.ReadWrite`,
//!   `Tasks.ReadWrite`, `offline_access`): il server tiene solo il token di aggiornamento, cifrato.
//! - Ogni 2 minuti, per ogni account:
//!   - **Calendario**: i lavori di cui si è responsabili o collaboratori, aperti e con una data, diventano eventi
//!     (categoria «EasyFlow»). Spostando un evento in Outlook si spostano date e ore del lavoro; cambiando il lavoro
//!     si aggiorna l'evento. Lavoro annullato, senza date o non più proprio → evento tolto; lavoro completato → evento
//!     lasciato com'è.
//!   - **To Do**: nell'elenco «EasyFlow» le proprie cose da fare (stato «Da fare», responsabile) e i lavori della
//!     propria giornata (importanti): scelti per oggi, nel proprio calendario di oggi, rimasti dai giorni scorsi.
//!     Microsoft non lascia ad altre app la «La mia giornata» di To Do: la giornata di EasyFlow è l'elenco «EasyFlow».
//!   - Nel titolo di eventi e attività c'è davanti il cliente, se c'è («Talenti: cambio pc»). Spuntata in To Do → completata in EasyFlow; titolo e scadenza nei due
//!     sensi; un'attività nuova scritta nell'elenco diventa una cosa da fare.
//!   - Se cambiano tutte e due le parti tra un controllo e l'altro vale EasyFlow.
//!   - Quello che l'utente toglie da Outlook o To Do non torna finché il lavoro non cambia.

use std::{
    path::{Path as FsPath, PathBuf},
    time::Duration,
};

use axum::{
    extract::{Query, State},
    http::HeaderMap,
    response::{Html, IntoResponse, Response},
    Json,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use chrono::{Duration as CDuration, NaiveDate, NaiveDateTime, NaiveTime};
use rand_core::{OsRng, RngCore};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use sqlx::SqlitePool;

use crate::{
    api::now,
    auth::CurrentUser,
    error::{bad, AppError, AppResult},
    zammad::{seal, server_key, unseal},
    AppState,
};

/// Fuso dei lavori (ore locali italiane), nel nome che usa Microsoft.
const TZ: &str = "W. Europe Standard Time";
const SCOPES: &str = "offline_access User.Read Calendars.ReadWrite Tasks.ReadWrite";
/// Lettura della posta per l'assistente: chiesta al collegamento solo se l'amministratore l'ha attivata
/// (impostazione `m365_mail`), perché richiede il permesso `Mail.Read` anche in Entra ID.
const MAIL_SCOPE: &str = "offline_access Mail.Read";

async fn connect_scopes(db: &SqlitePool) -> AppResult<String> {
    let mail = crate::zammad::setting(db, "m365_mail").await?.is_some_and(|v| v == "1");
    Ok(if mail { format!("{SCOPES} Mail.Read") } else { SCOPES.to_string() })
}
const CATEGORY: &str = "EasyFlow";
const LIST_NAME: &str = "EasyFlow";
const EVERY: Duration = Duration::from_secs(120);

fn login_base() -> String {
    crate::env("M365_LOGIN").ok().filter(|v| !v.is_empty()).unwrap_or_else(|| "https://login.microsoftonline.com".into())
}

fn graph_base() -> String {
    crate::env("M365_GRAPH").ok().filter(|v| !v.is_empty()).unwrap_or_else(|| "https://graph.microsoft.com/v1.0".into())
}

fn http() -> &'static reqwest::Client {
    static C: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    C.get_or_init(|| {
        reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(30))
            .user_agent("EasyFlow")
            .build()
            .expect("client HTTP")
    })
}

fn random(n: usize) -> String {
    let mut b = vec![0u8; n];
    OsRng.fill_bytes(&mut b);
    URL_SAFE_NO_PAD.encode(b)
}

fn key_of(s: &AppState) -> AppResult<[u8; 32]> {
    Ok(server_key(&s.files_dir)?)
}

// ---------------------------------------------------------------- app registrata (amministratore)

struct App {
    tenant: String,
    client_id: String,
    secret: String,
}

async fn app(db: &SqlitePool, files_dir: &FsPath) -> AppResult<Option<App>> {
    let row: Option<(String, String, Option<Vec<u8>>)> =
        sqlx::query_as("SELECT tenant, client_id, secret FROM m365_app WHERE id = 1").fetch_optional(db).await?;
    let Some((tenant, client_id, Some(secret))) = row else { return Ok(None) };
    let key = server_key(files_dir)?;
    let Some(secret) = unseal(&key, &secret) else { return Ok(None) };
    Ok(Some(App { tenant, client_id, secret }))
}

/// Tenant: id (GUID) o dominio (`azienda.onmicrosoft.com`, `azienda.it`).
pub(crate) fn check_tenant(t: &str) -> bool {
    let t = t.trim();
    !t.is_empty() && t.len() <= 100 && t.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.') && !t.starts_with('.')
}

pub(crate) fn check_guid(t: &str) -> bool {
    let t = t.trim();
    t.len() == 36 && t.chars().enumerate().all(|(i, c)| if [8, 13, 18, 23].contains(&i) { c == '-' } else { c.is_ascii_hexdigit() })
}

#[derive(Deserialize)]
pub struct AppBody {
    tenant: String,
    client_id: String,
    /// Vuoto: resta quello salvato.
    #[serde(default)]
    secret: String,
}

fn require_admin(u: &CurrentUser) -> AppResult<()> {
    if u.role != "admin" || u.api_key || u.display {
        return Err(AppError::Forbidden);
    }
    Ok(())
}

fn redirect_uri(h: &HeaderMap) -> String {
    format!("{}/api/m365/callback", crate::oauth::base_url(h))
}

/// Cosa vede l'amministratore: tenant, id dell'app, se c'è il segreto (mai il segreto) e l'indirizzo di ritorno da
/// copiare in Entra ID.
pub async fn get_app(State(s): State<AppState>, u: CurrentUser, h: HeaderMap) -> AppResult<Json<Value>> {
    require_admin(&u)?;
    let row: Option<(String, String, Option<Vec<u8>>, String)> =
        sqlx::query_as("SELECT tenant, client_id, secret, updated_at FROM m365_app WHERE id = 1").fetch_optional(&s.db).await?;
    let connected: i64 = sqlx::query_scalar("SELECT count(*) FROM m365_accounts").fetch_one(&s.db).await?;
    Ok(Json(json!({
        "tenant": row.as_ref().map(|r| r.0.clone()),
        "client_id": row.as_ref().map(|r| r.1.clone()),
        "has_secret": row.as_ref().is_some_and(|r| r.2.is_some()),
        "updated_at": row.as_ref().map(|r| r.3.clone()),
        "redirect_uri": redirect_uri(&h),
        "connected": connected,
    })))
}

pub async fn put_app(State(s): State<AppState>, u: CurrentUser, Json(b): Json<AppBody>) -> AppResult<Json<Value>> {
    require_admin(&u)?;
    let (tenant, client) = (b.tenant.trim().to_lowercase(), b.client_id.trim().to_lowercase());
    if !check_tenant(&tenant) {
        return Err(bad("Tenant non valido: l'«ID della directory (tenant)» o il dominio, es. azienda.onmicrosoft.com"));
    }
    if !check_guid(&client) {
        return Err(bad("ID dell'applicazione non valido: è un codice come 1a2b3c4d-…, in «Panoramica» dell'app"));
    }
    let secret = b.secret.trim();
    if !secret.is_empty() && (secret.len() < 20 || secret.len() > 200 || secret.chars().any(char::is_whitespace)) {
        return Err(bad("Segreto non valido: copia il «Valore» del segreto client (non l'ID del segreto)"));
    }
    let sealed = if secret.is_empty() { None } else { Some(seal(&key_of(&s)?, secret)?) };
    let old: Option<(String, String)> = sqlx::query_as("SELECT tenant, client_id FROM m365_app WHERE id = 1").fetch_optional(&s.db).await?;
    sqlx::query(
        "INSERT INTO m365_app (id, tenant, client_id, secret, updated_at) VALUES (1, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET tenant = excluded.tenant, client_id = excluded.client_id,
            secret = COALESCE(excluded.secret, m365_app.secret), updated_at = excluded.updated_at",
    )
    .bind(&tenant)
    .bind(&client)
    .bind(sealed)
    .bind(now())
    .execute(&s.db)
    .await?;
    // Un'altra app o un altro tenant: gli account collegati non valgono più.
    if old.is_some_and(|(t, c)| t != tenant || c != client) {
        sqlx::query("DELETE FROM m365_accounts").execute(&s.db).await?;
        sqlx::query("DELETE FROM m365_links").execute(&s.db).await?;
    }
    Ok(Json(json!({ "ok": true })))
}

pub async fn delete_app(State(s): State<AppState>, u: CurrentUser) -> AppResult<Json<Value>> {
    require_admin(&u)?;
    sqlx::query("DELETE FROM m365_app").execute(&s.db).await?;
    sqlx::query("DELETE FROM m365_accounts").execute(&s.db).await?;
    sqlx::query("DELETE FROM m365_links").execute(&s.db).await?;
    sqlx::query("DELETE FROM m365_logins").execute(&s.db).await?;
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------- accesso di ognuno

fn personal(u: &CurrentUser) -> AppResult<()> {
    if u.api_key || u.display {
        return Err(bad("Microsoft 365 si collega dall'app, con il proprio accesso"));
    }
    Ok(())
}

#[derive(Serialize)]
pub struct Status {
    configured: bool,
    connected: bool,
    account: Option<String>,
    calendar: bool,
    todo: bool,
    synced_at: Option<String>,
    error: Option<String>,
    events: i64,
    tasks: i64,
}

async fn status_of(db: &SqlitePool, files_dir: &FsPath, user: i64) -> AppResult<Status> {
    let configured = app(db, files_dir).await?.is_some();
    let row: Option<(String, bool, bool, Option<String>, Option<String>)> =
        sqlx::query_as("SELECT account, calendar, todo, synced_at, error FROM m365_accounts WHERE user_id = ?")
            .bind(user)
            .fetch_optional(db)
            .await?;
    let count = |kind: &'static str| async move {
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM m365_links WHERE user_id = ? AND kind = ? AND remote_id IS NOT NULL")
            .bind(user)
            .bind(kind)
            .fetch_one(db)
            .await
    };
    let (events, tasks) = (count("event").await?, count("task").await?);
    Ok(match row {
        Some((account, calendar, todo, synced_at, error)) => {
            Status { configured, connected: true, account: Some(account), calendar, todo, synced_at, error, events, tasks }
        }
        None => {
            Status { configured, connected: false, account: None, calendar: true, todo: true, synced_at: None, error: None, events, tasks }
        }
    })
}

pub async fn status(State(s): State<AppState>, u: CurrentUser) -> AppResult<Json<Status>> {
    personal(&u)?;
    Ok(Json(status_of(&s.db, &s.files_dir, u.id).await?))
}

/// «Collega»: l'indirizzo dell'accesso Microsoft (la pagina lo apre in una nuova finestra).
pub async fn connect(State(s): State<AppState>, u: CurrentUser, h: HeaderMap) -> AppResult<Json<Value>> {
    personal(&u)?;
    let Some(a) = app(&s.db, &s.files_dir).await? else {
        return Err(bad("L'amministratore non ha ancora registrato EasyFlow in Microsoft 365 (Impostazioni → Integrazioni)"));
    };
    sqlx::query("DELETE FROM m365_logins WHERE created_at < ? OR user_id = ?")
        .bind((chrono::Utc::now() - CDuration::minutes(15)).format("%Y-%m-%dT%H:%M:%SZ").to_string())
        .bind(u.id)
        .execute(&s.db)
        .await?;
    let state = random(24);
    let verifier = random(48);
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let redirect = redirect_uri(&h);
    let scopes = connect_scopes(&s.db).await?;
    sqlx::query("INSERT INTO m365_logins (state, user_id, verifier, redirect_uri, app_url, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(&state)
        .bind(u.id)
        .bind(&verifier)
        .bind(&redirect)
        .bind(crate::oauth::base_url(&h))
        .bind(now())
        .execute(&s.db)
        .await?;
    let url = reqwest::Url::parse_with_params(
        &format!("{}/{}/oauth2/v2.0/authorize", login_base(), a.tenant),
        &[
            ("client_id", a.client_id.as_str()),
            ("response_type", "code"),
            ("redirect_uri", redirect.as_str()),
            ("response_mode", "query"),
            ("scope", scopes.as_str()),
            ("state", state.as_str()),
            ("code_challenge", challenge.as_str()),
            ("code_challenge_method", "S256"),
            ("prompt", "select_account"),
        ],
    )
    .map_err(|e| AppError::Internal(e.into()))?;
    Ok(Json(json!({ "url": url.as_str() })))
}

#[derive(Deserialize)]
pub struct CallbackQuery {
    code: Option<String>,
    state: Option<String>,
    error: Option<String>,
    error_description: Option<String>,
}

fn page(ok: bool, text: &str) -> Response {
    let esc = text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
    let (title, color) = if ok { ("Microsoft 365 collegato", "#1f7a4d") } else { ("Collegamento non riuscito", "#b3261e") };
    Html(format!(
        "<!doctype html><html lang=\"it\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width\">\
         <title>{title}</title><body style=\"font-family:system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1rem\">\
         <h1 style=\"color:{color};font-size:1.4rem\">{title}</h1><p>{esc}</p>\
         <p style=\"color:#666\">Puoi chiudere questa finestra e tornare a EasyFlow.</p>\
         <script>setTimeout(()=>window.close(),{})</script></body></html>",
        if ok { 2500 } else { 60000 }
    ))
    .into_response()
}

/// Ritorno da Microsoft (pagina pubblica: chi è lo dice `state`, legato all'utente che ha premuto «Collega»).
pub async fn callback(State(s): State<AppState>, Query(q): Query<CallbackQuery>) -> Response {
    match finish(&s, q).await {
        Ok(account) => page(true, &format!("Collegato come {account}. Calendario e To Do si sincronizzano entro un paio di minuti.")),
        Err(e) => page(false, &e),
    }
}

async fn finish(s: &AppState, q: CallbackQuery) -> Result<String, String> {
    let state = q.state.unwrap_or_default();
    let row: Option<(i64, String, String, String, String)> =
        sqlx::query_as("SELECT user_id, verifier, redirect_uri, app_url, created_at FROM m365_logins WHERE state = ?")
            .bind(&state)
            .fetch_optional(&s.db)
            .await
            .map_err(|e| e.to_string())?;
    let _ = sqlx::query("DELETE FROM m365_logins WHERE state = ?").bind(&state).execute(&s.db).await;
    let Some((user, verifier, redirect, app_url, created)) = row else {
        return Err("Richiesta scaduta o già usata: riprova da EasyFlow (Impostazioni → I tuoi collegamenti).".into());
    };
    if chrono::DateTime::parse_from_rfc3339(&created)
        .map(|c| chrono::Utc::now() - c.with_timezone(&chrono::Utc) > CDuration::minutes(15))
        .unwrap_or(true)
    {
        return Err("Richiesta scaduta: riprova da EasyFlow.".into());
    }
    if let Some(e) = q.error {
        let d = q.error_description.unwrap_or_default();
        return Err(if e == "access_denied" {
            "Accesso annullato o permessi non concessi. Se Microsoft chiede l'approvazione di un amministratore, l'amministratore deve concedere il consenso per l'organizzazione all'app EasyFlow in Entra ID.".into()
        } else {
            format!("Microsoft ha risposto: {}", d.lines().next().unwrap_or(&e))
        });
    }
    let code = q.code.filter(|c| !c.is_empty()).ok_or("Manca il codice di accesso")?;
    let a = app(&s.db, &s.files_dir).await.map_err(|e| e.message())?.ok_or("Microsoft 365 non è più configurato")?;
    let scopes = connect_scopes(&s.db).await.map_err(|e| e.message())?;
    let tok = token_request(
        &a,
        &[
            ("grant_type", "authorization_code"),
            ("code", &code),
            ("redirect_uri", &redirect),
            ("code_verifier", &verifier),
            ("scope", &scopes),
        ],
    )
    .await?;
    let refresh = tok.refresh.ok_or("Microsoft non ha dato il token di aggiornamento (permesso offline_access mancante)")?;
    let me = Graph { token: tok.access, base: graph_base() }.get("/me?$select=displayName,mail,userPrincipalName").await?;
    let mail = me["mail"].as_str().or(me["userPrincipalName"].as_str()).unwrap_or_default();
    let account = match me["displayName"].as_str() {
        Some(n) if !mail.is_empty() => format!("{n} ({mail})"),
        Some(n) => n.to_string(),
        None => mail.to_string(),
    };
    let key = key_of(s).map_err(|e| e.message())?;
    let sealed = seal(&key, &refresh).map_err(|e| e.to_string())?;
    let previous: Option<String> = sqlx::query_scalar("SELECT account FROM m365_accounts WHERE user_id = ?")
        .bind(user)
        .fetch_optional(&s.db)
        .await
        .map_err(|e| e.to_string())?;
    if previous.is_some_and(|p| p != account) {
        // Un altro account Microsoft: i collegamenti di prima riguardano l'altro calendario.
        let _ = sqlx::query("DELETE FROM m365_links WHERE user_id = ?").bind(user).execute(&s.db).await;
    }
    sqlx::query(
        "INSERT INTO m365_accounts (user_id, refresh_token, account, app_url, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET refresh_token = excluded.refresh_token, account = excluded.account,
            app_url = excluded.app_url, error = NULL, todo_list_id = CASE WHEN m365_accounts.account = excluded.account THEN m365_accounts.todo_list_id END",
    )
    .bind(user)
    .bind(sealed)
    .bind(&account)
    .bind(&app_url)
    .bind(now())
    .execute(&s.db)
    .await
    .map_err(|e| e.to_string())?;
    let (db, dir) = (s.db.clone(), s.files_dir.clone());
    tokio::spawn(async move {
        let _ = sync_user(&db, &dir, user).await;
    });
    Ok(account)
}

struct Tokens {
    access: String,
    refresh: Option<String>,
}

async fn token_request(a: &App, form: &[(&str, &str)]) -> Result<Tokens, String> {
    let mut all: Vec<(&str, &str)> = vec![("client_id", &a.client_id), ("client_secret", &a.secret)];
    all.extend_from_slice(form);
    let r = http()
        .post(format!("{}/{}/oauth2/v2.0/token", login_base(), a.tenant))
        .form(&all)
        .send()
        .await
        .map_err(|_| "Microsoft non risponde: riprova tra poco".to_string())?;
    let ok = r.status().is_success();
    let v: Value = r.json().await.unwrap_or(Value::Null);
    if !ok {
        let code = v["error"].as_str().unwrap_or_default();
        let desc = v["error_description"].as_str().unwrap_or_default();
        return Err(match code {
            "invalid_client" => "Segreto dell'app non valido o scaduto: l'amministratore deve crearne uno nuovo in Entra ID".into(),
            "invalid_grant" => "Accesso a Microsoft 365 scaduto o revocato: ricollega l'account".into(),
            "unauthorized_client" => "App non autorizzata nel tenant: controlla tenant e ID dell'applicazione".into(),
            _ => format!("Microsoft ha rifiutato l'accesso: {}", desc.lines().next().unwrap_or(code)),
        });
    }
    let access = v["access_token"].as_str().ok_or("Risposta di Microsoft senza token")?.to_string();
    Ok(Tokens { access, refresh: v["refresh_token"].as_str().map(str::to_string) })
}

pub async fn disconnect(State(s): State<AppState>, u: CurrentUser) -> AppResult<Json<Status>> {
    personal(&u)?;
    sqlx::query("DELETE FROM m365_accounts WHERE user_id = ?").bind(u.id).execute(&s.db).await?;
    sqlx::query("DELETE FROM m365_links WHERE user_id = ?").bind(u.id).execute(&s.db).await?;
    Ok(Json(status_of(&s.db, &s.files_dir, u.id).await?))
}

#[derive(Deserialize)]
pub struct Options {
    calendar: Option<bool>,
    todo: Option<bool>,
}

pub async fn options(State(s): State<AppState>, u: CurrentUser, Json(b): Json<Options>) -> AppResult<Json<Status>> {
    personal(&u)?;
    if let Some(c) = b.calendar {
        sqlx::query("UPDATE m365_accounts SET calendar = ? WHERE user_id = ?").bind(c).bind(u.id).execute(&s.db).await?;
    }
    if let Some(t) = b.todo {
        sqlx::query("UPDATE m365_accounts SET todo = ? WHERE user_id = ?").bind(t).bind(u.id).execute(&s.db).await?;
    }
    Ok(Json(status_of(&s.db, &s.files_dir, u.id).await?))
}

pub async fn sync_now(State(s): State<AppState>, u: CurrentUser) -> AppResult<Json<Status>> {
    personal(&u)?;
    // L'esito (anche un errore) finisce nello stato dell'account.
    let _ = sync_user(&s.db, &s.files_dir, u.id).await;
    Ok(Json(status_of(&s.db, &s.files_dir, u.id).await?))
}

// ---------------------------------------------------------------- Microsoft Graph

struct Graph {
    token: String,
    base: String,
}

#[derive(Debug)]
enum GErr {
    Gone,
    Other(String),
}

impl From<GErr> for String {
    fn from(e: GErr) -> String {
        match e {
            GErr::Gone => "non trovato".into(),
            GErr::Other(m) => m,
        }
    }
}

impl Graph {
    async fn call(&self, method: Method, path: &str, body: Option<&Value>) -> Result<Value, GErr> {
        // Le pagine successive arrivano come indirizzi completi: solo dallo stesso Graph.
        let url = if path.starts_with("https://") || path.starts_with("http://") {
            if !path.starts_with(&self.base) {
                return Err(GErr::Other("indirizzo di Microsoft Graph inatteso".into()));
            }
            path.to_string()
        } else {
            format!("{}{path}", self.base)
        };
        let mut r = http()
            .request(method, url)
            .bearer_auth(&self.token)
            .header("Prefer", format!("outlook.timezone=\"{TZ}\""))
            .header("Accept", "application/json");
        if let Some(b) = body {
            r = r.json(b);
        }
        let resp = r.send().await.map_err(|_| GErr::Other("Microsoft 365 non risponde".into()))?;
        let st = resp.status();
        let text = resp.text().await.unwrap_or_default();
        if st.as_u16() == 404 || st.as_u16() == 410 {
            return Err(GErr::Gone);
        }
        if !st.is_success() {
            let v: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
            let msg = v.pointer("/error/message").and_then(Value::as_str).unwrap_or_default();
            let code = v.pointer("/error/code").and_then(Value::as_str).unwrap_or_default();
            let msg = if code.is_empty() { msg.to_string() } else { format!("{code} {msg}").trim().to_string() };
            return Err(GErr::Other(match st.as_u16() {
                401 => "Accesso a Microsoft 365 scaduto: ricollega l'account".into(),
                403 => "Permessi mancanti in Microsoft 365 (calendario o attività): ricollega l'account e accetta i permessi".into(),
                c => format!(
                    "Microsoft 365 ha risposto con un errore ({c}){}",
                    if msg.is_empty() { String::new() } else { format!(": {msg}") }
                ),
            }));
        }
        if text.trim().is_empty() {
            return Ok(Value::Null);
        }
        serde_json::from_str(&text).map_err(|_| GErr::Other("risposta di Microsoft 365 non valida".into()))
    }

    async fn get(&self, path: &str) -> Result<Value, String> {
        Ok(self.call(Method::GET, path, None).await?)
    }

    /// La prima richiesta che Graph accetta: le successive sono forme più semplici della stessa lettura, per i tenant o
    /// le cassette che rifiutano filtri e ordinamenti (400). Se falliscono tutte, l'errore della prima.
    async fn get_first(&self, paths: &[String]) -> Result<Value, String> {
        let mut first = None;
        for p in paths {
            match self.get(p).await {
                Ok(v) => return Ok(v),
                Err(e) => {
                    tracing::warn!("Microsoft Graph {}: {e}", p.split('?').next().unwrap_or_default());
                    first.get_or_insert(e);
                }
            }
        }
        Err(first.unwrap_or_default())
    }

    /// Tutte le pagine di un elenco (`value` + `@odata.nextLink`), al massimo 20 pagine.
    async fn all(&self, path: &str) -> Result<Vec<Value>, String> {
        let mut out = Vec::new();
        let mut next = Some(path.to_string());
        for _ in 0..20 {
            let Some(p) = next.take() else { break };
            let v = self.get(&p).await?;
            out.extend(v["value"].as_array().cloned().unwrap_or_default());
            next = v["@odata.nextLink"].as_str().map(str::to_string);
        }
        Ok(out)
    }
}

// ---------------------------------------------------------------- lavori ↔ eventi e attività

#[derive(sqlx::FromRow, Clone, Debug)]
pub(crate) struct Item {
    pub id: i64,
    pub title: String,
    pub description: String,
    pub status: String,
    pub priority: String,
    pub start_date: Option<String>,
    pub due_date: Option<String>,
    pub start_time: Option<String>,
    pub due_time: Option<String>,
    pub estimate_hours: Option<f64>,
    pub customer: Option<String>,
    /// Nella propria giornata di oggi (solo per To Do).
    #[sqlx(default)]
    pub my_day: bool,
}

const ITEM_COLS: &str = "w.id, w.title, w.description, w.status, w.priority, w.start_date, w.due_date, w.start_time, w.due_time,
    w.estimate_hours, c.name AS customer";

fn fp(parts: &[&str]) -> String {
    let mut h = Sha256::new();
    for p in parts {
        h.update(p.as_bytes());
        h.update([0]);
    }
    h.finalize().iter().take(12).map(|b| format!("{b:02x}")).collect()
}

fn o(s: &Option<String>) -> &str {
    s.as_deref().unwrap_or("")
}

/// Cambia quando cambia il modo di scrivere eventi e attività: tutti vengono riscritti una volta.
const FORMAT: &str = "2";

/// Il titolo in Outlook e To Do: «Cliente: titolo», se c'è un cliente e il titolo non comincia già con il suo nome.
pub(crate) fn remote_title(i: &Item) -> String {
    match prefix(i) {
        Some(c) => format!("{c}: {}", i.title),
        None => i.title.clone(),
    }
}

fn prefix(i: &Item) -> Option<&str> {
    let c = i.customer.as_deref().map(str::trim).filter(|c| !c.is_empty())?;
    (!i.title.to_lowercase().starts_with(&c.to_lowercase())).then_some(c)
}

/// Il titolo del lavoro da quello scritto in Outlook o To Do (senza il cliente davanti, o dietro come prima).
pub(crate) fn local_title(i: &Item, remote: &str) -> String {
    let remote = remote.trim();
    if remote == remote_title(i) {
        return i.title.clone();
    }
    let bare = match prefix(i) {
        Some(c) => remote.strip_prefix(&format!("{c}:")).or_else(|| remote.strip_suffix(&format!(" · {c}"))).unwrap_or(remote),
        None => remote,
    };
    bare.trim().to_string()
}

pub(crate) fn event_fp(i: &Item) -> String {
    fp(&[FORMAT, &i.title, o(&i.customer), o(&i.start_date), o(&i.due_date), o(&i.start_time), o(&i.due_time), &i.description])
}

pub(crate) fn task_fp(i: &Item) -> String {
    fp(&[FORMAT, &i.title, o(&i.customer), o(&i.due_date), &i.status, &i.priority, if i.my_day { "1" } else { "0" }, &i.description])
}

fn date(s: &str) -> Option<NaiveDate> {
    NaiveDate::parse_from_str(s.get(..10)?, "%Y-%m-%d").ok()
}

fn hm(s: &str) -> Option<NaiveTime> {
    NaiveTime::parse_from_str(s.get(..5)?, "%H:%M").ok()
}

fn ms_dt(d: NaiveDateTime) -> Value {
    json!({ "dateTime": d.format("%Y-%m-%dT%H:%M:%S").to_string(), "timeZone": TZ })
}

/// Inizio, fine e «tutto il giorno» dell'evento di un lavoro. Con un'ora: dall'inizio alla fine (o un'ora, o la stima,
/// se manca la fine); solo con l'ora di scadenza: mezz'ora che finisce alla scadenza. Senza ore: giorni interi
/// (la fine di Outlook è esclusa).
pub(crate) fn event_span(i: &Item) -> Option<(NaiveDateTime, NaiveDateTime, bool)> {
    let s = i.start_date.as_deref().and_then(date);
    let d = i.due_date.as_deref().and_then(date);
    let first = s.or(d)?;
    let last = d.or(s)?.max(first);
    let st = i.start_time.as_deref().and_then(hm);
    let dt = i.due_time.as_deref().and_then(hm);
    match (st, dt) {
        (None, None) => Some((first.and_time(NaiveTime::MIN), (last + CDuration::days(1)).and_time(NaiveTime::MIN), true)),
        (Some(a), b) => {
            let start = first.and_time(a);
            let default = CDuration::minutes(((i.estimate_hours.unwrap_or(1.0).clamp(0.25, 8.0)) * 60.0) as i64);
            let end = b.map(|b| last.and_time(b)).filter(|e| *e > start).unwrap_or(start + default);
            Some((start, end, false))
        }
        (None, Some(b)) => {
            let end = last.and_time(b);
            Some((end - CDuration::minutes(30), end, false))
        }
    }
}

fn event_body(i: &Item, app_url: &str) -> Value {
    let (start, end, all_day) = event_span(i).expect("lavoro con una data");
    let subject = remote_title(i);
    let mut text = String::new();
    if !i.description.trim().is_empty() {
        text.push_str(i.description.trim());
        text.push_str("\n\n");
    }
    text.push_str(&format!("EasyFlow · EF-{} · {app_url}/lavori/{}", i.id, i.id));
    json!({
        "subject": subject,
        "body": { "contentType": "text", "content": text },
        "start": ms_dt(start),
        "end": ms_dt(end),
        "isAllDay": all_day,
        "showAs": if all_day { "free" } else { "busy" },
        "isReminderOn": !all_day,
        "categories": [CATEGORY],
    })
}

fn parse_ms(v: &Value) -> Option<NaiveDateTime> {
    let s = v["dateTime"].as_str()?;
    NaiveDateTime::parse_from_str(s.get(..19)?, "%Y-%m-%dT%H:%M:%S").ok()
}

/// Le modifiche da riportare sul lavoro per un evento spostato o rinominato in Outlook (vuoto: niente da cambiare).
pub(crate) fn event_patch(i: &Item, ev: &Value) -> serde_json::Map<String, Value> {
    let mut p = serde_json::Map::new();
    let (Some(start), Some(end)) = (parse_ms(&ev["start"]), parse_ms(&ev["end"])) else { return p };
    let all_day = ev["isAllDay"].as_bool() == Some(true);
    let fmt_d = |d: NaiveDate| d.format("%Y-%m-%d").to_string();
    let fmt_t = |t: NaiveTime| t.format("%H:%M").to_string();
    let (mut sd, mut dd, st, mut dt): (Option<String>, Option<String>, Option<String>, Option<String>);
    if all_day {
        let last = (end - CDuration::days(1)).date().max(start.date());
        sd = Some(fmt_d(start.date()));
        dd = Some(fmt_d(last));
        st = None;
        dt = None;
        // Un lavoro con la sola scadenza resta con la sola scadenza se l'evento dura un giorno.
        if i.start_date.is_none() && start.date() == last {
            sd = None;
        }
        if i.due_date.is_none() && start.date() == last {
            dd = None;
            sd = Some(fmt_d(start.date()));
        }
    } else if i.start_time.is_none() && i.due_time.is_some() {
        // Scadenza con l'ora: conta la fine dell'evento.
        sd = i.start_date.clone();
        dd = Some(fmt_d(end.date()));
        st = None;
        dt = Some(fmt_t(end.time()));
        if sd.as_deref().and_then(date).is_some_and(|s| s > end.date()) {
            sd = Some(fmt_d(end.date()));
        }
    } else {
        sd = Some(fmt_d(start.date()));
        st = Some(fmt_t(start.time()));
        dd = Some(fmt_d(end.date()));
        dt = Some(fmt_t(end.time()));
        // Senza fine nel lavoro e durata di default: la fine non si aggiunge.
        if i.due_time.is_none() {
            let span = event_span(i);
            if span.is_some_and(|(a, b, _)| b - a == end - start) {
                dt = None;
                if i.due_date.is_none() {
                    dd = None;
                }
            }
        }
    }
    for (k, new, old) in
        [("start_date", sd, &i.start_date), ("due_date", dd, &i.due_date), ("start_time", st, &i.start_time), ("due_time", dt, &i.due_time)]
    {
        if new != *old {
            p.insert(k.into(), new.map(Value::String).unwrap_or(Value::Null));
        }
    }
    let bare = local_title(i, ev["subject"].as_str().unwrap_or_default());
    if !bare.is_empty() && bare != i.title && bare.chars().count() <= 300 {
        p.insert("title".into(), bare.into());
    }
    p
}

fn task_body(i: &Item, app_url: &str) -> Value {
    let mut text = String::new();
    if let Some(c) = i.customer.as_deref().filter(|c| !c.is_empty()) {
        text.push_str(&format!("Cliente: {c}\n"));
    }
    if !i.description.trim().is_empty() {
        text.push_str(i.description.trim());
        text.push('\n');
    }
    let mut t = json!({
        "title": remote_title(i),
        "importance": if i.my_day || matches!(i.priority.as_str(), "urgent" | "high") { "high" } else { "normal" },
        "status": if i.status == "done" { "completed" } else { "notStarted" },
        "body": { "contentType": "text", "content": text.trim() },
        "dueDateTime": Value::Null,
    });
    if let Some(d) = i.due_date.as_deref().and_then(date) {
        t["dueDateTime"] = ms_dt(d.and_time(NaiveTime::MIN));
    }
    if !app_url.is_empty() {
        t["linkedResources"] = json!([{ "webUrl": format!("{app_url}/lavori/{}", i.id), "applicationName": "EasyFlow", "displayName": format!("EF-{}", i.id), "externalId": i.id.to_string() }]);
    }
    t
}

/// La data di scadenza di un'attività di To Do. To Do salva le date alla mezzanotte in UTC o nel fuso dell'utente:
/// un orario del pomeriggio è la mezzanotte del giorno dopo vista da un fuso più avanti.
pub(crate) fn task_due(t: &Value) -> Option<String> {
    let d = parse_ms(&t["dueDateTime"])?;
    let day = if chrono::Timelike::hour(&d.time()) >= 12 { d.date() + CDuration::days(1) } else { d.date() };
    Some(day.format("%Y-%m-%d").to_string())
}

pub(crate) fn task_patch(i: &Item, t: &Value) -> serde_json::Map<String, Value> {
    let mut p = serde_json::Map::new();
    let title = local_title(i, t["title"].as_str().unwrap_or_default());
    if !title.is_empty() && title != i.title && title.chars().count() <= 300 {
        p.insert("title".into(), title.into());
    }
    let due = task_due(t);
    if due != i.due_date {
        p.insert("due_date".into(), due.map(Value::String).unwrap_or(Value::Null));
        if i.due_date.is_some() && t["dueDateTime"].is_null() {
            p.insert("due_time".into(), Value::Null);
        }
    }
    if t["status"].as_str() == Some("completed") && !matches!(i.status.as_str(), "done" | "cancelled") {
        p.insert("status".into(), "done".into());
    }
    p
}

// ---------------------------------------------------------------- sincronizzazione

async fn graph_for(db: &SqlitePool, files_dir: &FsPath, user: i64) -> Result<Graph, String> {
    graph_scoped(db, files_dir, user, SCOPES).await
}

async fn graph_scoped(db: &SqlitePool, files_dir: &FsPath, user: i64, scopes: &str) -> Result<Graph, String> {
    let a = app(db, files_dir).await.map_err(|e| e.message())?.ok_or("Microsoft 365 non è configurato")?;
    let key = server_key(files_dir).map_err(|e| e.to_string())?;
    let sealed: Vec<u8> = sqlx::query_scalar("SELECT refresh_token FROM m365_accounts WHERE user_id = ?")
        .bind(user)
        .fetch_one(db)
        .await
        .map_err(|e| e.to_string())?;
    let refresh = unseal(&key, &sealed).ok_or("Token non leggibile (chiave del server cambiata): ricollega l'account")?;
    let tok = token_request(&a, &[("grant_type", "refresh_token"), ("refresh_token", &refresh), ("scope", scopes)]).await?;
    if let Some(r) = tok.refresh.filter(|r| *r != refresh) {
        let sealed = seal(&key, &r).map_err(|e| e.to_string())?;
        sqlx::query("UPDATE m365_accounts SET refresh_token = ? WHERE user_id = ?")
            .bind(sealed)
            .bind(user)
            .execute(db)
            .await
            .map_err(|e| e.to_string())?;
    }
    Ok(Graph { token: tok.access, base: graph_base() })
}

/// Un controllo completo per una persona; l'esito resta nello stato dell'account.
pub async fn sync_user(db: &SqlitePool, files_dir: &FsPath, user: i64) -> Result<(), String> {
    let r = sync_inner(db, files_dir, user).await;
    let _ = sqlx::query("UPDATE m365_accounts SET synced_at = ?, error = ? WHERE user_id = ?")
        .bind(now())
        .bind(r.as_ref().err())
        .bind(user)
        .execute(db)
        .await;
    if let Err(e) = &r {
        tracing::warn!(user, "Microsoft 365: {e}");
    }
    r
}

async fn sync_inner(db: &SqlitePool, files_dir: &FsPath, user: i64) -> Result<(), String> {
    let row: Option<(bool, bool, String)> = sqlx::query_as("SELECT calendar, todo, app_url FROM m365_accounts WHERE user_id = ?")
        .bind(user)
        .fetch_optional(db)
        .await
        .map_err(|e| e.to_string())?;
    let Some((calendar, todo, app_url)) = row else { return Ok(()) };
    if !calendar && !todo {
        return Ok(());
    }
    let g = graph_for(db, files_dir, user).await?;
    let role: String = sqlx::query_scalar("SELECT role FROM users WHERE id = ? AND active = 1")
        .bind(user)
        .fetch_optional(db)
        .await
        .map_err(|e| e.to_string())?
        .ok_or("utente disattivato")?;
    let who = CurrentUser { id: user, role, api_key: false, display: false, display_id: None };
    let st = AppState { db: db.clone(), secure_cookies: false, files_dir: files_dir.to_path_buf() };
    if calendar {
        sync_calendar(&st, &who, &g, &app_url).await?;
    }
    if todo {
        sync_todo(&st, &who, &g, &app_url).await?;
    }
    Ok(())
}

async fn link_rows(db: &SqlitePool, user: i64, kind: &str) -> Result<Vec<(i64, Option<String>, String, String)>, String> {
    sqlx::query_as("SELECT work_item_id, remote_id, item_fp, remote_mod FROM m365_links WHERE user_id = ? AND kind = ?")
        .bind(user)
        .bind(kind)
        .fetch_all(db)
        .await
        .map_err(|e| e.to_string())
}

async fn save_link(
    db: &SqlitePool,
    user: i64,
    kind: &str,
    item: i64,
    remote: Option<&str>,
    item_fp: &str,
    remote_mod: &str,
) -> Result<(), String> {
    sqlx::query(
        "INSERT INTO m365_links (user_id, kind, work_item_id, remote_id, item_fp, remote_mod) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, kind, work_item_id) DO UPDATE SET remote_id = excluded.remote_id, item_fp = excluded.item_fp, remote_mod = excluded.remote_mod",
    )
    .bind(user)
    .bind(kind)
    .bind(item)
    .bind(remote)
    .bind(item_fp)
    .bind(remote_mod)
    .execute(db)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

async fn drop_link(db: &SqlitePool, user: i64, kind: &str, item: i64) -> Result<(), String> {
    sqlx::query("DELETE FROM m365_links WHERE user_id = ? AND kind = ? AND work_item_id = ?")
        .bind(user)
        .bind(kind)
        .bind(item)
        .execute(db)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

async fn load(db: &SqlitePool, id: i64) -> Result<Option<Item>, String> {
    sqlx::query_as(&format!("SELECT {ITEM_COLS} FROM work_items w LEFT JOIN customers c ON c.id = w.customer_id WHERE w.id = ?"))
        .bind(id)
        .fetch_optional(db)
        .await
        .map_err(|e| e.to_string())
}

/// Applica al lavoro le modifiche arrivate da Microsoft, con le stesse regole delle modifiche fatte nell'app.
async fn apply(st: &AppState, who: &CurrentUser, id: i64, patch: serde_json::Map<String, Value>) -> Result<(), String> {
    if patch.is_empty() {
        return Ok(());
    }
    crate::api::update_work_item(axum::extract::State(st.clone()), who.clone(), axum::extract::Path(id), Json(Value::Object(patch)))
        .await
        .map(|_| ())
        .map_err(|e| format!("lavoro EF-{id} non aggiornato: {}", e.message()))
}

fn modified(v: &Value) -> String {
    v["lastModifiedDateTime"].as_str().unwrap_or_default().to_string()
}

async fn sync_calendar(st: &AppState, who: &CurrentUser, g: &Graph, app_url: &str) -> Result<(), String> {
    let db = &st.db;
    let user = who.id;
    let from = (chrono::Local::now().date_naive() - CDuration::days(30)).format("%Y-%m-%d").to_string();
    let wanted: Vec<Item> = sqlx::query_as(&format!(
        "SELECT {ITEM_COLS} FROM work_items w LEFT JOIN customers c ON c.id = w.customer_id
         WHERE (w.owner_id = ? OR w.id IN (SELECT work_item_id FROM collaborators WHERE user_id = ?))
           AND w.status NOT IN ('done', 'cancelled') AND (w.start_date IS NOT NULL OR w.due_date IS NOT NULL)
           AND COALESCE(w.due_date, w.start_date) >= ?"
    ))
    .bind(user)
    .bind(user)
    .bind(&from)
    .fetch_all(db)
    .await
    .map_err(|e| e.to_string())?;
    let events = g
        .all(&format!(
            "/me/events?$filter=categories/any(c:c%20eq%20'{CATEGORY}')&$select=id,subject,start,end,isAllDay,lastModifiedDateTime,bodyPreview&$top=100"
        ))
        .await?;
    let by_id = |id: &str| events.iter().find(|e| e["id"].as_str() == Some(id));
    let links = link_rows(db, user, "event").await?;

    for (item_id, remote, item_fp, remote_mod) in &links {
        let item = wanted.iter().find(|i| i.id == *item_id);
        let Some(item) = item else {
            // Non più nel calendario: completato → l'evento resta; altrimenti si toglie.
            let status: Option<String> = sqlx::query_scalar("SELECT status FROM work_items WHERE id = ?")
                .bind(item_id)
                .fetch_optional(db)
                .await
                .map_err(|e| e.to_string())?;
            if let (Some(r), true) = (remote, status.as_deref() != Some("done")) {
                match g.call(Method::DELETE, &format!("/me/events/{r}"), None).await {
                    Ok(_) | Err(GErr::Gone) => {}
                    Err(GErr::Other(e)) => return Err(e),
                }
            }
            drop_link(db, user, "event", *item_id).await?;
            continue;
        };
        let now_fp = event_fp(item);
        let Some(r) = remote else {
            // Tolto in Outlook: torna solo se il lavoro cambia.
            if now_fp != *item_fp {
                create_event(g, db, user, item, app_url).await?;
            }
            continue;
        };
        let Some(ev) = by_id(r) else {
            save_link(db, user, "event", item.id, None, &now_fp, "").await?;
            continue;
        };
        if now_fp != *item_fp {
            let v = g.call(Method::PATCH, &format!("/me/events/{r}"), Some(&event_body(item, app_url))).await.map_err(String::from)?;
            save_link(db, user, "event", item.id, Some(r), &now_fp, &modified(&v)).await?;
        } else if modified(ev) != *remote_mod {
            apply(st, who, item.id, event_patch(item, ev)).await?;
            let fresh = load(db, item.id).await?.unwrap_or_else(|| item.clone());
            save_link(db, user, "event", item.id, Some(r), &event_fp(&fresh), &modified(ev)).await?;
        }
    }
    for item in wanted.iter().filter(|i| !links.iter().any(|l| l.0 == i.id)) {
        create_event(g, db, user, item, app_url).await?;
    }
    // Eventi di lavori eliminati in EasyFlow (riconosciuti dalla riga «EasyFlow · EF-n» che EasyFlow scrive).
    let known: Vec<String> = link_rows(db, user, "event").await?.into_iter().filter_map(|l| l.1).collect();
    for ev in &events {
        let id = ev["id"].as_str().unwrap_or_default();
        if !known.iter().any(|k| k == id) && ev["bodyPreview"].as_str().unwrap_or_default().contains("EasyFlow · EF-") {
            let _ = g.call(Method::DELETE, &format!("/me/events/{id}"), None).await;
        }
    }
    Ok(())
}

async fn create_event(g: &Graph, db: &SqlitePool, user: i64, item: &Item, app_url: &str) -> Result<(), String> {
    let v = g.call(Method::POST, "/me/events", Some(&event_body(item, app_url))).await.map_err(String::from)?;
    let id = v["id"].as_str().ok_or("evento creato senza id")?;
    save_link(db, user, "event", item.id, Some(id), &event_fp(item), &modified(&v)).await
}

async fn todo_list(g: &Graph, db: &SqlitePool, user: i64) -> Result<String, String> {
    let saved: Option<String> = sqlx::query_scalar("SELECT todo_list_id FROM m365_accounts WHERE user_id = ?")
        .bind(user)
        .fetch_optional(db)
        .await
        .map_err(|e| e.to_string())?
        .flatten();
    if let Some(id) = saved {
        match g.call(Method::GET, &format!("/me/todo/lists/{id}"), None).await {
            Ok(_) => return Ok(id),
            Err(GErr::Gone) => {
                // Elenco eliminato in To Do: se ne crea un altro e le attività ripartono.
                sqlx::query("DELETE FROM m365_links WHERE user_id = ? AND kind = 'task'")
                    .bind(user)
                    .execute(db)
                    .await
                    .map_err(|e| e.to_string())?;
            }
            Err(GErr::Other(e)) => return Err(e),
        }
    }
    let lists = g.all("/me/todo/lists").await?;
    let id = match lists.iter().find(|l| l["displayName"].as_str() == Some(LIST_NAME)).and_then(|l| l["id"].as_str()) {
        Some(id) => id.to_string(),
        None => {
            let v = g.call(Method::POST, "/me/todo/lists", Some(&json!({ "displayName": LIST_NAME }))).await.map_err(String::from)?;
            v["id"].as_str().ok_or("elenco creato senza id")?.to_string()
        }
    };
    sqlx::query("UPDATE m365_accounts SET todo_list_id = ? WHERE user_id = ?")
        .bind(&id)
        .bind(user)
        .execute(db)
        .await
        .map_err(|e| e.to_string())?;
    Ok(id)
}

fn external_id(t: &Value) -> Option<i64> {
    t["linkedResources"]
        .as_array()?
        .iter()
        .find(|r| r["applicationName"].as_str() == Some("EasyFlow"))
        .and_then(|r| r["externalId"].as_str()?.parse().ok())
}

async fn sync_todo(st: &AppState, who: &CurrentUser, g: &Graph, app_url: &str) -> Result<(), String> {
    let db = &st.db;
    let user = who.id;
    let list = todo_list(g, db, user).await?;
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    // La giornata: scelti con il sole (oggi o nei giorni scorsi, ancora aperti) e i propri lavori nel calendario di oggi.
    let wanted: Vec<Item> = sqlx::query_as(&format!(
        "WITH g AS (
           SELECT work_item_id AS id FROM my_day WHERE user_id = ?1 AND day <= ?2
           UNION
           SELECT w.id FROM work_items w
            WHERE (w.owner_id = ?1 OR w.id IN (SELECT work_item_id FROM collaborators WHERE user_id = ?1))
              AND COALESCE(w.start_date, w.due_date) <= ?2 AND COALESCE(w.due_date, w.start_date) >= ?2)
         SELECT {ITEM_COLS}, w.id IN (SELECT id FROM g) AS my_day
         FROM work_items w LEFT JOIN customers c ON c.id = w.customer_id
         WHERE w.status NOT IN ('done', 'cancelled')
           AND ((w.status = 'inbox' AND w.owner_id = ?1) OR w.id IN (SELECT id FROM g))"
    ))
    .bind(user)
    .bind(&today)
    .fetch_all(db)
    .await
    .map_err(|e| e.to_string())?;
    let tasks = g.all(&format!("/me/todo/lists/{list}/tasks?$expand=linkedResources&$top=100")).await?;
    let by_id = |id: &str| tasks.iter().find(|t| t["id"].as_str() == Some(id));
    let links = link_rows(db, user, "task").await?;
    let base = format!("/me/todo/lists/{list}/tasks");

    for (item_id, remote, item_fp, remote_mod) in &links {
        let Some(item) = wanted.iter().find(|i| i.id == *item_id) else {
            // Uscito dall'elenco: completato → spuntato in To Do; altrimenti tolto.
            let fresh = load(db, *item_id).await?;
            if let Some(r) = remote {
                let done = fresh.as_ref().is_some_and(|f| f.status == "done");
                let res = if done {
                    if by_id(r).is_some_and(|t| t["status"].as_str() == Some("completed")) {
                        Ok(Value::Null)
                    } else {
                        g.call(Method::PATCH, &format!("{base}/{r}"), Some(&json!({ "status": "completed" }))).await
                    }
                } else {
                    g.call(Method::DELETE, &format!("{base}/{r}"), None).await
                };
                match res {
                    Ok(_) | Err(GErr::Gone) => {}
                    Err(GErr::Other(e)) => return Err(e),
                }
            }
            drop_link(db, user, "task", *item_id).await?;
            continue;
        };
        let now_fp = task_fp(item);
        let Some(r) = remote else {
            if now_fp != *item_fp {
                create_task(g, db, user, &base, item, app_url).await?;
            }
            continue;
        };
        let Some(t) = by_id(r) else {
            // Eliminata in To Do: se era della giornata, esce dalla giornata.
            if item.my_day {
                sqlx::query("DELETE FROM my_day WHERE user_id = ? AND work_item_id = ?")
                    .bind(user)
                    .bind(item.id)
                    .execute(db)
                    .await
                    .map_err(|e| e.to_string())?;
            }
            save_link(db, user, "task", item.id, None, &now_fp, "").await?;
            continue;
        };
        if now_fp != *item_fp {
            let v = g.call(Method::PATCH, &format!("{base}/{r}"), Some(&task_body(item, ""))).await.map_err(String::from)?;
            save_link(db, user, "task", item.id, Some(r), &now_fp, &modified(&v)).await?;
        } else if modified(t) != *remote_mod {
            apply(st, who, item.id, task_patch(item, t)).await?;
            let fresh = load(db, item.id).await?.map(|mut f| {
                f.my_day = item.my_day;
                f
            });
            match fresh {
                Some(f) if !matches!(f.status.as_str(), "done" | "cancelled") => {
                    save_link(db, user, "task", item.id, Some(r), &task_fp(&f), &modified(t)).await?
                }
                _ => drop_link(db, user, "task", item.id).await?,
            }
        }
    }
    for item in wanted.iter().filter(|i| !links.iter().any(|l| l.0 == i.id)) {
        create_task(g, db, user, &base, item, app_url).await?;
    }
    // Attività scritte direttamente nell'elenco «EasyFlow» → nuove cose da fare; quelle di lavori eliminati → tolte.
    let known: Vec<String> = link_rows(db, user, "task").await?.into_iter().filter_map(|l| l.1).collect();
    for t in &tasks {
        let id = t["id"].as_str().unwrap_or_default();
        if id.is_empty() || known.iter().any(|k| k == id) {
            continue;
        }
        if external_id(t).is_some() {
            if t["status"].as_str() != Some("completed") {
                let _ = g.call(Method::DELETE, &format!("{base}/{id}"), None).await;
            }
            continue;
        }
        if t["status"].as_str() == Some("completed") {
            continue;
        }
        let title = t["title"].as_str().unwrap_or_default().trim();
        if title.is_empty() {
            continue;
        }
        let fields = json!({
            "title": title.chars().take(300).collect::<String>(),
            "status": "inbox",
            "owner_id": user,
            "due_date": task_due(t),
            "description": t.pointer("/body/content").and_then(Value::as_str).filter(|_| t.pointer("/body/contentType").and_then(Value::as_str) == Some("text")).unwrap_or_default().trim(),
        });
        let created = crate::api::create_work_item(
            axum::extract::State(st.clone()),
            who.clone(),
            Json(serde_json::from_value(fields).map_err(|e| e.to_string())?),
        )
        .await
        .map_err(|e| e.message())?
        .0;
        let item = load(db, created.id).await?.ok_or("cosa da fare non trovata")?;
        // L'attività prende il collegamento al lavoro, così non si importa due volte.
        let v = g.call(Method::PATCH, &format!("{base}/{id}"), Some(&task_body(&item, app_url))).await.map_err(String::from)?;
        save_link(db, user, "task", item.id, Some(id), &task_fp(&item), &modified(&v)).await?;
    }
    Ok(())
}

async fn create_task(g: &Graph, db: &SqlitePool, user: i64, base: &str, item: &Item, app_url: &str) -> Result<(), String> {
    let v = g.call(Method::POST, base, Some(&task_body(item, app_url))).await.map_err(String::from)?;
    let id = v["id"].as_str().ok_or("attività creata senza id")?;
    save_link(db, user, "task", item.id, Some(id), &task_fp(item), &modified(&v)).await
}

/// Ogni 2 minuti, una persona dopo l'altra.
pub fn spawn(db: SqlitePool, files_dir: PathBuf) {
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(20)).await;
        loop {
            let users: Vec<i64> = sqlx::query_scalar("SELECT user_id FROM m365_accounts WHERE calendar = 1 OR todo = 1")
                .fetch_all(&db)
                .await
                .unwrap_or_default();
            for u in users {
                let _ = sync_user(&db, &files_dir, u).await;
            }
            tokio::time::sleep(EVERY).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(sd: Option<&str>, dd: Option<&str>, st: Option<&str>, dt: Option<&str>) -> Item {
        Item {
            id: 7,
            title: "Server".into(),
            description: String::new(),
            status: "planned".into(),
            priority: "normal".into(),
            start_date: sd.map(Into::into),
            due_date: dd.map(Into::into),
            start_time: st.map(Into::into),
            due_time: dt.map(Into::into),
            estimate_hours: None,
            customer: Some("Bianchi".into()),
            my_day: false,
        }
    }

    fn ev(start: &str, end: &str, all_day: bool, subject: &str) -> Value {
        json!({ "start": { "dateTime": format!("{start}.0000000") }, "end": { "dateTime": format!("{end}.0000000") }, "isAllDay": all_day, "subject": subject })
    }

    #[test]
    fn identificativi() {
        assert!(check_guid("1a2b3c4d-1111-2222-3333-444455556666"));
        assert!(!check_guid("1a2b3c4d11112222333344445555666677"));
        assert!(check_tenant("azienda.onmicrosoft.com"));
        assert!(!check_tenant("azienda/../x"));
    }

    #[test]
    fn eventi_dai_lavori() {
        let d = |s: &str| NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M").unwrap();
        assert_eq!(
            event_span(&item(Some("2026-12-10"), Some("2026-12-11"), None, None)),
            Some((d("2026-12-10 00:00"), d("2026-12-12 00:00"), true))
        );
        assert_eq!(event_span(&item(None, Some("2026-12-10"), None, None)), Some((d("2026-12-10 00:00"), d("2026-12-11 00:00"), true)));
        assert_eq!(
            event_span(&item(Some("2026-12-10"), None, Some("09:00"), None)),
            Some((d("2026-12-10 09:00"), d("2026-12-10 10:00"), false))
        );
        assert_eq!(
            event_span(&item(Some("2026-12-10"), Some("2026-12-10"), Some("09:00"), Some("12:30"))),
            Some((d("2026-12-10 09:00"), d("2026-12-10 12:30"), false))
        );
        assert_eq!(
            event_span(&item(None, Some("2026-12-10"), None, Some("15:00"))),
            Some((d("2026-12-10 14:30"), d("2026-12-10 15:00"), false))
        );
        assert_eq!(event_span(&item(None, None, None, None)), None);
        let b = event_body(&item(None, Some("2026-12-10"), None, None), "https://ef.test");
        assert_eq!(b["subject"], "Bianchi: Server");
        // Il cliente davanti si toglie dal titolo che torna; anche quello scritto dietro, come prima.
        let i = item(None, Some("2026-12-10"), None, None);
        assert_eq!(local_title(&i, "Bianchi: Server"), "Server");
        assert_eq!(local_title(&i, "Bianchi: Server nuovo"), "Server nuovo");
        assert_eq!(local_title(&i, "Server nuovo · Bianchi"), "Server nuovo");
        let mut same = i.clone();
        same.title = "Bianchi server".into();
        assert_eq!((remote_title(&same), local_title(&same, "Bianchi server")), ("Bianchi server".into(), "Bianchi server".into()));
        assert!(b["body"]["content"].as_str().unwrap().contains("EasyFlow · EF-7 · https://ef.test/lavori/7"));
    }

    #[test]
    fn eventi_spostati_in_outlook() {
        // Solo scadenza, spostata di un giorno: resta solo scadenza.
        let i = item(None, Some("2026-12-10"), None, None);
        let p = event_patch(&i, &ev("2026-12-11T00:00:00", "2026-12-12T00:00:00", true, "Server · Bianchi"));
        assert_eq!(Value::Object(p), json!({ "due_date": "2026-12-11" }));
        // Intervento con ora spostato: nuove date e ore; durata di default → nessuna ora di fine.
        let i = item(Some("2026-12-10"), None, Some("09:00"), None);
        let p = event_patch(&i, &ev("2026-12-11T14:00:00", "2026-12-11T15:00:00", false, "Server · Bianchi"));
        assert_eq!(Value::Object(p), json!({ "start_date": "2026-12-11", "start_time": "14:00" }));
        // Allungato: compare la fine.
        let p = event_patch(&i, &ev("2026-12-10T09:00:00", "2026-12-10T11:00:00", false, "Server nuovo · Bianchi"));
        assert_eq!(Value::Object(p), json!({ "due_date": "2026-12-10", "due_time": "11:00", "title": "Server nuovo" }));
        // Niente di cambiato.
        let i = item(Some("2026-12-10"), Some("2026-12-11"), None, None);
        assert!(event_patch(&i, &ev("2026-12-10T00:00:00", "2026-12-12T00:00:00", true, "Server · Bianchi")).is_empty());
        // Scadenza con ora.
        let i = item(None, Some("2026-12-10"), None, Some("15:00"));
        let p = event_patch(&i, &ev("2026-12-10T16:30:00", "2026-12-10T17:00:00", false, "Server · Bianchi"));
        assert_eq!(Value::Object(p), json!({ "due_time": "17:00" }));
    }

    #[test]
    fn attivita_di_to_do() {
        let mut i = item(None, Some("2026-12-10"), None, None);
        i.status = "inbox".into();
        let t = task_body(&i, "https://ef.test");
        assert_eq!(t["importance"], "normal");
        assert_eq!(t["dueDateTime"]["dateTime"], "2026-12-10T00:00:00");
        assert_eq!(external_id(&json!({ "linkedResources": t["linkedResources"] })), Some(7));
        i.my_day = true;
        assert_eq!(task_body(&i, "")["importance"], "high");
        // Data salvata da To Do come mezzanotte italiana in UTC.
        assert_eq!(
            task_due(&json!({ "dueDateTime": { "dateTime": "2026-12-10T23:00:00.0000000", "timeZone": "UTC" } })),
            Some("2026-12-11".into())
        );
        let p = task_patch(
            &i,
            &json!({ "title": "Server", "status": "completed", "dueDateTime": { "dateTime": "2026-12-12T00:00:00.0000000" } }),
        );
        assert_eq!(Value::Object(p), json!({ "due_date": "2026-12-12", "status": "done" }));
        let p = task_patch(&i, &json!({ "title": "Server da rifare", "status": "notStarted", "dueDateTime": null }));
        assert_eq!(Value::Object(p), json!({ "title": "Server da rifare", "due_date": null, "due_time": null }));
    }
}

// ---------------------------------------------------------------- contesto per l'assistente

#[derive(Deserialize)]
pub struct ContextQuery {
    /// Giorni di calendario da oggi (1-14).
    days: Option<i64>,
}

fn text_of(v: &Value, key: &str, max: usize) -> String {
    v[key].as_str().unwrap_or_default().chars().take(max).collect()
}

/// Calendario, posta da leggere e attività di To Do della persona, in forma compatta per l'assistente. Ogni parte che non
/// si può leggere porta il suo errore e non blocca le altre. Nulla viene salvato sul server.
pub async fn context(State(s): State<AppState>, u: CurrentUser, Query(q): Query<ContextQuery>) -> AppResult<Json<Value>> {
    personal(&u)?;
    let connected: Option<i64> =
        sqlx::query_scalar("SELECT user_id FROM m365_accounts WHERE user_id = ?").bind(u.id).fetch_optional(&s.db).await?;
    if connected.is_none() {
        return Err(bad("Microsoft 365 non è collegato (Impostazioni → I tuoi collegamenti)"));
    }
    let days = q.days.unwrap_or(1).clamp(1, 14);
    let mut out = serde_json::Map::new();
    match graph_for(&s.db, &s.files_dir, u.id).await {
        Ok(g) => {
            let today = chrono::Local::now().date_naive();
            let (from, to) = (today.format("%Y-%m-%dT00:00:00"), (today + CDuration::days(days)).format("%Y-%m-%dT00:00:00"));
            let paths = [
                format!(
                    "/me/calendarView?startDateTime={from}&endDateTime={to}&$top=100&$orderby=start/dateTime\
                     &$select=subject,start,end,isAllDay,location,categories,showAs,isCancelled,organizer"
                ),
                format!("/me/calendarView?startDateTime={from}&endDateTime={to}&$top=100"),
            ];
            match g.get_first(&paths).await {
                Ok(v) => {
                    let mut list: Vec<Value> = v["value"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter(|e| !e["isCancelled"].as_bool().unwrap_or(false))
                        .map(|e| {
                            json!({
                                "titolo": text_of(e, "subject", 200),
                                "inizio": e.pointer("/start/dateTime").and_then(Value::as_str).map(|t| t.chars().take(16).collect::<String>()),
                                "fine": e.pointer("/end/dateTime").and_then(Value::as_str).map(|t| t.chars().take(16).collect::<String>()),
                                "tutto_il_giorno": e["isAllDay"].as_bool().unwrap_or(false),
                                "luogo": e.pointer("/location/displayName").and_then(Value::as_str).unwrap_or_default(),
                                "da_easyflow": e["categories"].as_array().is_some_and(|c| c.iter().any(|c| c.as_str() == Some(CATEGORY))),
                                "disponibilita": text_of(e, "showAs", 20),
                            })
                        })
                        .collect();
                    list.sort_by(|a, b| a["inizio"].as_str().cmp(&b["inizio"].as_str()));
                    out.insert("calendario".into(), Value::Array(list));
                }
                Err(e) => {
                    out.insert("calendario_errore".into(), format!("Calendario: {e}").into());
                }
            }
            let mut tasks = Vec::new();
            // Senza $select: come la sincronizzazione, l'unica forma provata su tutti i tenant.
            match g.all("/me/todo/lists").await {
                Ok(lists) => {
                    for l in lists.iter().take(15) {
                        let Some(id) = l["id"].as_str() else { continue };
                        let paths = [
                            format!("/me/todo/lists/{id}/tasks?$filter=status ne 'completed'&$top=50&$select=title,importance,dueDateTime,status"),
                            format!("/me/todo/lists/{id}/tasks?$top=100"),
                        ];
                        if let Ok(v) = g.get_first(&paths).await {
                            let open = v["value"].as_array().into_iter().flatten().filter(|t| t["status"].as_str() != Some("completed"));
                            for t in open.take(50) {
                                tasks.push(json!({
                                    "elenco": text_of(l, "displayName", 80),
                                    "titolo": text_of(t, "title", 200),
                                    "importante": t["importance"].as_str() == Some("high"),
                                    "scadenza": task_due(t),
                                }));
                            }
                        }
                    }
                    out.insert("todo".into(), Value::Array(tasks));
                }
                Err(e) => {
                    tracing::warn!("Microsoft Graph /me/todo/lists: {e}");
                    out.insert("todo_errore".into(), format!("To Do: {e}").into());
                }
            }
        }
        Err(e) => {
            out.insert("errore".into(), e.into());
        }
    }
    if crate::zammad::setting(&s.db, "m365_mail").await?.is_some_and(|v| v == "1") {
        match graph_scoped(&s.db, &s.files_dir, u.id, MAIL_SCOPE).await {
            Ok(g) => {
                // Graph rifiuta $filter + $orderby (400 «restriction or sort order is too complex») se il campo dell'ordine
                // non compare per primo anche nel filtro.
                // Ultima forma: le più recenti senza filtro (l'elenco esce già dal più nuovo), le lette si tolgono qui.
                let sel = "$select=subject,from,receivedDateTime,bodyPreview,importance,flag,isRead";
                let paths = [
                    format!(
                        "/me/mailFolders/inbox/messages?$filter=receivedDateTime ge 2000-01-01T00:00:00Z and isRead eq false\
                         &$top=25&$orderby=receivedDateTime desc&{sel}"
                    ),
                    format!("/me/mailFolders/inbox/messages?$filter=isRead eq false&$top=25&{sel}"),
                    format!("/me/mailFolders/inbox/messages?$top=50&{sel}"),
                ];
                match g.get_first(&paths).await {
                    Ok(v) => {
                        let mut list: Vec<(String, Value)> = v["value"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .filter(|m| !m["isRead"].as_bool().unwrap_or(false))
                            .map(|m| {
                                let at = m["receivedDateTime"].as_str().unwrap_or_default().to_string();
                                (at, m)
                            })
                            .map(|(at, m)| {
                                (
                                    at,
                                    json!({
                                        "oggetto": text_of(m, "subject", 200),
                                        "da": m.pointer("/from/emailAddress/name").and_then(Value::as_str).unwrap_or_default(),
                                        "ricevuta": m["receivedDateTime"].as_str().map(|t| t.chars().take(16).collect::<String>()),
                                        "anteprima": text_of(m, "bodyPreview", 300),
                                        "importante": m["importance"].as_str() == Some("high"),
                                        "contrassegnata": m.pointer("/flag/flagStatus").and_then(Value::as_str) == Some("flagged"),
                                    }),
                                )
                            })
                            .collect();
                        list.sort_by(|a, b| b.0.cmp(&a.0));
                        out.insert("email_da_leggere".into(), Value::Array(list.into_iter().take(25).map(|(_, m)| m).collect()));
                    }
                    Err(e) => {
                        out.insert("email_errore".into(), format!("Email: {e}").into());
                    }
                }
            }
            Err(_) => {
                out.insert(
                    "email_errore".into(),
                    "Per leggere le email ricollega Microsoft 365 e accetta il permesso di lettura della posta".into(),
                );
            }
        }
    }
    Ok(Json(Value::Object(out)))
}
