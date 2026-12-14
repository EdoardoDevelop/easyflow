//! Accesso OAuth 2.1 per i connettori di Claude (claude.ai, app desktop e smartphone).
//!
//! - metadati: `/.well-known/oauth-protected-resource` (RFC 9728) e
//!   `/.well-known/oauth-authorization-server` (RFC 8414);
//! - registrazione automatica dei client: `POST /oauth/register` (RFC 7591);
//! - pagina di accesso e consenso: `GET/POST /oauth/authorize` (codice + PKCE S256);
//! - token: `POST /oauth/token` (authorization_code e refresh_token, con rotazione).
//!
//! I token di accesso sono righe di `api_tokens` con scadenza: valgono come le chiavi
//! personali (stessi permessi dell'utente) e si revocano dalle Impostazioni.

use std::{
    collections::HashMap,
    sync::{Mutex, OnceLock},
    time::{Duration as StdDuration, Instant},
};

use axum::{
    body::Bytes,
    extract::{Form, Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{Html, IntoResponse, Response},
    Json,
};
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine,
};
use chrono::{Duration, Utc};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::{
    api::now,
    auth::{self, hash_token},
    AppState,
};

/// Durata di un token di accesso: poi il client usa il token di rinnovo.
const ACCESS_SECS: i64 = 3600;
/// Durata del codice di autorizzazione.
const CODE_SECS: i64 = 300;
const SCOPE: &str = "easyflow";
const REFRESH_PREFIX: &str = "efr_";
const MAX_CLIENTS: i64 = 2000;

// ---------------------------------------------------------------- indirizzi

/// Indirizzo pubblico del server: `EASYFLOW_PUBLIC_URL`, altrimenti ricavato dalla richiesta
/// (dietro Caddy arrivano `Host` originale e `X-Forwarded-Proto`).
pub fn base_url(h: &HeaderMap) -> String {
    if let Ok(u) = crate::env("PUBLIC_URL") {
        if !u.trim().is_empty() {
            return u.trim().trim_end_matches('/').to_string();
        }
    }
    let get = |k: &str| h.get(k).and_then(|v| v.to_str().ok()).map(|s| s.split(',').next().unwrap_or("").trim().to_string());
    let proto = get("x-forwarded-proto").filter(|p| p == "https" || p == "http").unwrap_or_else(|| "http".into());
    let host = get("x-forwarded-host")
        .or_else(|| get("host"))
        .filter(|h| !h.is_empty() && h.chars().all(|c| c.is_ascii_alphanumeric() || ".-:[]".contains(c)))
        .unwrap_or_else(|| "localhost".into());
    format!("{proto}://{host}")
}

pub fn resource_metadata_url(h: &HeaderMap) -> String {
    format!("{}/.well-known/oauth-protected-resource", base_url(h))
}

pub async fn protected_resource(headers: HeaderMap) -> Response {
    let base = base_url(&headers);
    no_store(Json(json!({
        "resource": format!("{base}/mcp"),
        "resource_name": "EasyFlow",
        "authorization_servers": [base],
        "bearer_methods_supported": ["header"],
        "scopes_supported": [SCOPE],
    })))
}

pub async fn authorization_server(headers: HeaderMap) -> Response {
    let base = base_url(&headers);
    no_store(Json(json!({
        "issuer": base,
        "authorization_endpoint": format!("{base}/oauth/authorize"),
        "token_endpoint": format!("{base}/oauth/token"),
        "registration_endpoint": format!("{base}/oauth/register"),
        "response_types_supported": ["code"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "code_challenge_methods_supported": ["S256"],
        "token_endpoint_auth_methods_supported": ["none", "client_secret_post", "client_secret_basic"],
        "scopes_supported": [SCOPE],
        "service_documentation": format!("{base}/impostazioni"),
    })))
}

fn no_store(r: impl IntoResponse) -> Response {
    let mut r = r.into_response();
    r.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    r
}

fn oauth_error(status: StatusCode, error: &str, description: &str) -> Response {
    no_store((status, Json(json!({ "error": error, "error_description": description }))))
}

fn new_secret(prefix: &str) -> String {
    format!("{prefix}{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple())
}

/// Codifica per i parametri di un URL.
fn enc(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

fn esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&#39;")
}

fn ts(d: chrono::DateTime<Utc>) -> String {
    d.format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

// ---------------------------------------------------------------- registrazione client

#[derive(Deserialize)]
struct RegisterBody {
    #[serde(default)]
    client_name: Option<String>,
    #[serde(default)]
    redirect_uris: Vec<String>,
    #[serde(default)]
    token_endpoint_auth_method: Option<String>,
}

/// Indirizzi di ritorno ammessi: HTTPS, oppure HTTP solo verso questo computer (app locali).
fn valid_redirect(u: &str) -> bool {
    if u.len() > 2000 || u.contains('#') || u.chars().any(|c| c.is_whitespace()) {
        return false;
    }
    if let Some(rest) = u.strip_prefix("https://") {
        return !rest.is_empty() && !rest.starts_with('/');
    }
    ["http://localhost", "http://127.0.0.1", "http://[::1]"].iter().any(|p| {
        u.strip_prefix(p).is_some_and(|rest| rest.is_empty() || rest.starts_with(':') || rest.starts_with('/'))
    })
}

pub async fn register(State(s): State<AppState>, body: Bytes) -> Response {
    let Ok(b) = serde_json::from_slice::<RegisterBody>(&body) else {
        return oauth_error(StatusCode::BAD_REQUEST, "invalid_client_metadata", "Richiesta di registrazione non valida");
    };
    if b.redirect_uris.is_empty() || b.redirect_uris.len() > 10 || !b.redirect_uris.iter().all(|u| valid_redirect(u)) {
        return oauth_error(StatusCode::BAD_REQUEST, "invalid_redirect_uri", "Indirizzi di ritorno non validi (serve HTTPS)");
    }
    // Pulizia: client mai usati da più di una settimana.
    let _ = sqlx::query(
        "DELETE FROM oauth_clients WHERE created_at < ?
         AND client_id NOT IN (SELECT client_id FROM api_tokens WHERE client_id IS NOT NULL)",
    )
    .bind(ts(Utc::now() - Duration::days(7)))
    .execute(&s.db)
    .await;
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM oauth_clients").fetch_one(&s.db).await.unwrap_or(0);
    if count >= MAX_CLIENTS {
        return oauth_error(StatusCode::SERVICE_UNAVAILABLE, "temporarily_unavailable", "Troppi client registrati");
    }
    let name: String = b
        .client_name
        .as_deref()
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .unwrap_or("Client MCP")
        .chars()
        .filter(|c| !c.is_control())
        .take(60)
        .collect();
    let method = match b.token_endpoint_auth_method.as_deref() {
        Some("client_secret_post") => "client_secret_post",
        Some("client_secret_basic") => "client_secret_basic",
        _ => "none",
    };
    let client_id = format!("efc_{}", uuid::Uuid::new_v4().simple());
    let secret = (method != "none").then(|| new_secret("efs_"));
    let created = Utc::now();
    let r = sqlx::query("INSERT INTO oauth_clients (client_id, secret_hash, name, redirect_uris, created_at) VALUES (?, ?, ?, ?, ?)")
        .bind(&client_id)
        .bind(secret.as_deref().map(hash_token))
        .bind(&name)
        .bind(serde_json::to_string(&b.redirect_uris).unwrap_or_default())
        .bind(ts(created))
        .execute(&s.db)
        .await;
    if r.is_err() {
        return oauth_error(StatusCode::INTERNAL_SERVER_ERROR, "server_error", "Registrazione non riuscita");
    }
    let mut out = json!({
        "client_id": client_id,
        "client_id_issued_at": created.timestamp(),
        "client_name": name,
        "redirect_uris": b.redirect_uris,
        "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"],
        "token_endpoint_auth_method": method,
        "scope": SCOPE,
    });
    if let Some(sec) = secret {
        out["client_secret"] = json!(sec);
        out["client_secret_expires_at"] = json!(0);
    }
    no_store((StatusCode::CREATED, Json(out)))
}

// ---------------------------------------------------------------- autorizzazione

#[derive(Deserialize, Default)]
pub struct AuthParams {
    response_type: Option<String>,
    client_id: Option<String>,
    redirect_uri: Option<String>,
    code_challenge: Option<String>,
    code_challenge_method: Option<String>,
    state: Option<String>,
    scope: Option<String>,
    // Solo per il modulo di accesso.
    email: Option<String>,
    password: Option<String>,
    /// Codice della verifica in due passaggi.
    otp: Option<String>,
    azione: Option<String>,
}

struct Client {
    id: String,
    name: String,
    secret_hash: Option<String>,
    redirect_uris: Vec<String>,
}

async fn load_client(s: &AppState, id: &str) -> Option<Client> {
    let row: Option<(String, String, Option<String>, String)> =
        sqlx::query_as("SELECT client_id, name, secret_hash, redirect_uris FROM oauth_clients WHERE client_id = ?")
            .bind(id)
            .fetch_optional(&s.db)
            .await
            .ok()
            .flatten();
    row.map(|(id, name, secret_hash, uris)| Client {
        id,
        name,
        secret_hash,
        redirect_uris: serde_json::from_str(&uris).unwrap_or_default(),
    })
}

/// Pagina d'errore per i casi in cui non si può tornare al client in sicurezza.
fn error_page(msg: &str) -> Response {
    let body = format!(
        r#"<h1>Collegamento non riuscito</h1><p class="err">{}</p><p class="muted">Riprova ad aggiungere il connettore da Claude.</p>"#,
        esc(msg)
    );
    (StatusCode::BAD_REQUEST, page(&body)).into_response()
}

fn redirect_with(redirect_uri: &str, params: &[(&str, &str)]) -> Response {
    let sep = if redirect_uri.contains('?') { '&' } else { '?' };
    let q: Vec<String> = params.iter().filter(|(_, v)| !v.is_empty()).map(|(k, v)| format!("{k}={}", enc(v))).collect();
    let loc = format!("{redirect_uri}{sep}{}", q.join("&"));
    let mut r = StatusCode::FOUND.into_response();
    if let Ok(v) = HeaderValue::from_str(&loc) {
        r.headers_mut().insert(header::LOCATION, v);
    }
    no_store(r)
}

/// Controlla client e indirizzo di ritorno; poi gli errori si rimandano al client.
async fn check_request(s: &AppState, p: &AuthParams) -> Result<(Client, String), Response> {
    let Some(client) = load_client(s, p.client_id.as_deref().unwrap_or("")).await else {
        return Err(error_page("Applicazione sconosciuta: il connettore va registrato di nuovo."));
    };
    let redirect = match p.redirect_uri.as_deref() {
        Some(u) if client.redirect_uris.iter().any(|r| r == u) => u.to_string(),
        None if client.redirect_uris.len() == 1 => client.redirect_uris[0].clone(),
        _ => return Err(error_page("Indirizzo di ritorno non registrato per questa applicazione.")),
    };
    let st = p.state.as_deref().unwrap_or("");
    if p.response_type.as_deref() != Some("code") {
        return Err(redirect_with(&redirect, &[("error", "unsupported_response_type"), ("state", st)]));
    }
    let challenge_ok = p.code_challenge.as_deref().is_some_and(|c| (43..=128).contains(&c.len()));
    if !challenge_ok || p.code_challenge_method.as_deref() != Some("S256") {
        return Err(redirect_with(
            &redirect,
            &[("error", "invalid_request"), ("error_description", "Serve PKCE con S256"), ("state", st)],
        ));
    }
    Ok((client, redirect))
}

fn host_of(u: &str) -> &str {
    let rest = u.split("://").nth(1).unwrap_or(u);
    rest.split(['/', '?']).next().unwrap_or(rest)
}

fn login_page(client: &Client, redirect: &str, p: &AuthParams, error: Option<&str>) -> Response {
    let hidden = |k: &str, v: &Option<String>| format!(r#"<input type="hidden" name="{k}" value="{}">"#, esc(v.as_deref().unwrap_or("")));
    let body = format!(
        r#"<h1>Collega «{name}» a EasyFlow</h1>
<p>Accedi per consentire a <strong>{name}</strong> di usare EasyFlow <strong>a nome tuo</strong>: potrà cercare e leggere i lavori,
crearli e aggiornarli, commentare, aggiungere attività e registrare ore, con i tuoi stessi permessi.</p>
<p class="muted">Dopo l'accesso tornerai su <strong>{host}</strong>. Puoi revocare il collegamento quando vuoi da Impostazioni → Collegamento a Claude.</p>
{error}
<form method="post" action="/oauth/authorize">
{h1}{h2}{h3}{h4}{h5}{h6}{h7}
<label>Email<input type="email" name="email" autocomplete="username" required autofocus value="{email}"></label>
<label>Password<input type="password" name="password" autocomplete="current-password" required></label>
<label>Codice di verifica<input type="text" name="otp" inputmode="numeric" pattern="[0-9 ]*" maxlength="7" autocomplete="one-time-code" placeholder="6 cifre dell'app di autenticazione" required></label>
<div class="row">
<button type="submit" name="azione" value="consenti" class="primary">Accedi e consenti</button>
<button type="submit" name="azione" value="annulla" formnovalidate>Annulla</button>
</div>
</form>"#,
        name = esc(&client.name),
        host = esc(host_of(redirect)),
        error = error.map(|e| format!(r#"<p class="err">{}</p>"#, esc(e))).unwrap_or_default(),
        h1 = hidden("client_id", &Some(client.id.clone())),
        h2 = hidden("redirect_uri", &Some(redirect.to_string())),
        h3 = hidden("response_type", &p.response_type),
        h4 = hidden("code_challenge", &p.code_challenge),
        h5 = hidden("code_challenge_method", &p.code_challenge_method),
        h6 = hidden("state", &p.state),
        h7 = hidden("scope", &p.scope),
        email = esc(p.email.as_deref().unwrap_or("")),
    );
    page(&body).into_response()
}

fn page(body: &str) -> impl IntoResponse {
    let html = format!(
        r#"<!doctype html><html lang="it"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>EasyFlow · Collegamento</title><meta name="robots" content="noindex">
<style>
:root{{color-scheme:light dark;--bg:#f6f7f9;--card:#fff;--fg:#1a1d23;--muted:#5f6673;--line:#dfe3e8;--primary:#2563eb;--err:#b42318;--errbg:#fef3f2}}
@media (prefers-color-scheme:dark){{:root{{--bg:#111318;--card:#1a1d24;--fg:#e8eaee;--muted:#9aa1ad;--line:#2c313a;--primary:#5b8cff;--err:#ffb4ab;--errbg:#3a1d1b}}}}
*{{box-sizing:border-box}}body{{margin:0;font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:var(--bg);color:var(--fg);display:flex;min-height:100vh;align-items:center;justify-content:center;padding:16px}}
main{{background:var(--card);border:1px solid var(--line);border-radius:12px;max-width:440px;width:100%;padding:28px}}
.brand{{display:flex;align-items:center;gap:8px;font-weight:700;margin-bottom:18px}}.logo{{width:28px;height:28px;display:block}}
h1{{font-size:19px;margin:0 0 10px}}p{{margin:0 0 12px}}.muted{{color:var(--muted);font-size:13px}}
.err{{background:var(--errbg);color:var(--err);border-radius:8px;padding:8px 12px;font-size:14px}}
label{{display:block;font-size:13px;font-weight:600;margin:14px 0 0}}input[type=email],input[type=password],input[type=text]{{display:block;width:100%;margin-top:4px;padding:10px 12px;border:1px solid var(--line);border-radius:8px;background:transparent;color:inherit;font:inherit}}
.row{{display:flex;gap:8px;margin-top:20px;flex-wrap:wrap}}button{{padding:10px 16px;border-radius:8px;border:1px solid var(--line);background:transparent;color:inherit;font:inherit;font-weight:600;cursor:pointer}}
button.primary{{background:var(--primary);border-color:var(--primary);color:#fff}}
</style></head><body><main><div class="brand"><svg class='logo' viewBox='0 0 64 64' aria-hidden='true'><rect width='64' height='64' rx='14' fill='#2563EB'/><rect x='14' y='15' width='34' height='8' rx='4' fill='#fff'/><rect x='14' y='28' width='22' height='8' rx='4' fill='#fff'/><rect x='24' y='41' width='26' height='8' rx='4' fill='#BFDBFE'/></svg>EasyFlow</div>{body}</main></body></html>"#
    );
    (
        [
            (header::CACHE_CONTROL, "no-store"),
            (header::X_FRAME_OPTIONS, "DENY"),
            (header::CONTENT_SECURITY_POLICY, "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https: http://localhost:* http://127.0.0.1:*; frame-ancestors 'none'"),
        ],
        Html(html),
    )
}

pub async fn authorize_page(State(s): State<AppState>, Query(p): Query<AuthParams>) -> Response {
    match check_request(&s, &p).await {
        Ok((client, redirect)) => login_page(&client, &redirect, &p, None),
        Err(r) => r,
    }
}

/// Tentativi di accesso falliti per email (contro i tentativi a raffica).
fn attempts() -> &'static Mutex<HashMap<String, (u32, Instant)>> {
    static A: OnceLock<Mutex<HashMap<String, (u32, Instant)>>> = OnceLock::new();
    A.get_or_init(|| Mutex::new(HashMap::new()))
}
const MAX_FAILS: u32 = 8;
const FAIL_WINDOW: StdDuration = StdDuration::from_secs(15 * 60);

pub async fn authorize_submit(State(s): State<AppState>, headers: HeaderMap, Form(p): Form<AuthParams>) -> Response {
    let (client, redirect) = match check_request(&s, &p).await {
        Ok(v) => v,
        Err(r) => return r,
    };
    let st = p.state.clone().unwrap_or_default();
    if p.azione.as_deref() != Some("consenti") {
        return redirect_with(&redirect, &[("error", "access_denied"), ("state", &st)]);
    }
    let email = p.email.as_deref().unwrap_or("").trim().to_lowercase();
    let password = p.password.as_deref().unwrap_or("");
    {
        let mut a = attempts().lock().unwrap_or_else(|e| e.into_inner());
        a.retain(|_, (_, t)| t.elapsed() < FAIL_WINDOW);
        if a.get(&email).is_some_and(|(n, _)| *n >= MAX_FAILS) {
            return login_page(&client, &redirect, &p, Some("Troppi tentativi non riusciti: riprova tra qualche minuto."));
        }
    }
    let row: Option<(i64, String, bool)> =
        sqlx::query_as("SELECT id, password_hash, active FROM users WHERE lower(email) = ?")
            .bind(&email)
            .fetch_optional(&s.db)
            .await
            .ok()
            .flatten();
    let user = row.filter(|(_, hash, active)| *active && auth::verify_password(password, hash)).map(|(id, _, _)| id);
    let Some(user_id) = user else {
        let mut a = attempts().lock().unwrap_or_else(|e| e.into_inner());
        let e = a.entry(email).or_insert((0, Instant::now()));
        e.0 += 1;
        e.1 = Instant::now();
        return login_page(&client, &redirect, &p, Some("Email o password non corretti."));
    };
    attempts().lock().unwrap_or_else(|e| e.into_inner()).remove(&email);
    // Secondo passaggio: qui si accetta solo una verifica già configurata (la si configura accedendo a EasyFlow).
    use crate::otp::Outcome;
    let msg = match crate::otp::check(&s, user_id, p.otp.as_deref(), false).await {
        Ok(Outcome::Passed) => None,
        Ok(Outcome::NotConfigured | Outcome::Setup { .. }) => {
            Some("Prima configura la verifica in due passaggi accedendo a EasyFlow (app o sito), poi riprova.")
        }
        Ok(Outcome::Required | Outcome::Wrong) => Some("Codice di verifica non valido."),
        Ok(Outcome::Blocked) => Some("Troppi codici sbagliati: riprova tra un quarto d'ora."),
        Err(e) => {
            tracing::error!("verifica in due passaggi: {e:#}");
            Some("Errore del server: riprova.")
        }
    };
    if let Some(m) = msg {
        return login_page(&client, &redirect, &p, Some(m));
    }

    let _ = sqlx::query("DELETE FROM oauth_codes WHERE expires_at < ?").bind(ts(Utc::now())).execute(&s.db).await;
    let code = new_secret("efa_");
    let r = sqlx::query(
        "INSERT INTO oauth_codes (code_hash, client_id, user_id, redirect_uri, code_challenge, scope, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(hash_token(&code))
    .bind(&client.id)
    .bind(user_id)
    .bind(&redirect)
    .bind(p.code_challenge.as_deref().unwrap_or(""))
    .bind(SCOPE)
    .bind(ts(Utc::now() + Duration::seconds(CODE_SECS)))
    .execute(&s.db)
    .await;
    if r.is_err() {
        return redirect_with(&redirect, &[("error", "server_error"), ("state", &st)]);
    }
    let iss = base_url(&headers);
    redirect_with(&redirect, &[("code", &code), ("state", &st), ("iss", &iss)])
}

// ---------------------------------------------------------------- token

#[derive(Deserialize, Default)]
pub struct TokenForm {
    grant_type: Option<String>,
    code: Option<String>,
    redirect_uri: Option<String>,
    client_id: Option<String>,
    client_secret: Option<String>,
    code_verifier: Option<String>,
    refresh_token: Option<String>,
}

/// Credenziali del client: dal modulo o da `Authorization: Basic`.
fn client_credentials(h: &HeaderMap, f: &TokenForm) -> (Option<String>, Option<String>) {
    if let Some(basic) = h
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Basic "))
        .and_then(|b| STANDARD.decode(b.trim()).ok())
        .and_then(|b| String::from_utf8(b).ok())
    {
        if let Some((id, secret)) = basic.split_once(':') {
            return (Some(id.to_string()), Some(secret.to_string()));
        }
    }
    (f.client_id.clone(), f.client_secret.clone())
}

async fn issue(s: &AppState, client: &Client, user_id: i64, existing: Option<i64>) -> Result<Value, sqlx::Error> {
    let access = auth::new_api_token();
    let refresh = new_secret(REFRESH_PREFIX);
    let prefix: String = access.chars().take(12).collect();
    let expires = ts(Utc::now() + Duration::seconds(ACCESS_SECS));
    match existing {
        Some(id) => {
            sqlx::query("UPDATE api_tokens SET token_hash = ?, refresh_hash = ?, prefix = ?, expires_at = ? WHERE id = ?")
                .bind(hash_token(&access))
                .bind(hash_token(&refresh))
                .bind(&prefix)
                .bind(&expires)
                .bind(id)
                .execute(&s.db)
                .await?;
        }
        None => {
            sqlx::query(
                "INSERT INTO api_tokens (user_id, name, token_hash, prefix, created_at, client_id, expires_at, refresh_hash)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(user_id)
            .bind(&client.name)
            .bind(hash_token(&access))
            .bind(&prefix)
            .bind(now())
            .bind(&client.id)
            .bind(&expires)
            .bind(hash_token(&refresh))
            .execute(&s.db)
            .await?;
        }
    }
    Ok(json!({
        "access_token": access,
        "token_type": "Bearer",
        "expires_in": ACCESS_SECS,
        "refresh_token": refresh,
        "scope": SCOPE,
    }))
}

pub async fn token(State(s): State<AppState>, headers: HeaderMap, Form(f): Form<TokenForm>) -> Response {
    let (cid, secret) = client_credentials(&headers, &f);
    let Some(client) = load_client(&s, cid.as_deref().unwrap_or("")).await else {
        return oauth_error(StatusCode::UNAUTHORIZED, "invalid_client", "Client sconosciuto");
    };
    if let Some(h) = &client.secret_hash {
        if secret.as_deref().map(hash_token).as_deref() != Some(h.as_str()) {
            return oauth_error(StatusCode::UNAUTHORIZED, "invalid_client", "Credenziali del client non valide");
        }
    }
    let invalid = |d: &str| oauth_error(StatusCode::BAD_REQUEST, "invalid_grant", d);
    let fail = |_| oauth_error(StatusCode::INTERNAL_SERVER_ERROR, "server_error", "Errore del server");

    match f.grant_type.as_deref() {
        Some("authorization_code") => {
            let code = f.code.as_deref().unwrap_or("");
            let row: Option<(String, i64, String, String, String)> = sqlx::query_as(
                "DELETE FROM oauth_codes WHERE code_hash = ?
                 RETURNING client_id, user_id, redirect_uri, code_challenge, expires_at",
            )
            .bind(hash_token(code))
            .fetch_optional(&s.db)
            .await
            .ok()
            .flatten();
            let Some((code_client, user_id, redirect, challenge, expires)) = row else {
                return invalid("Codice non valido o già usato");
            };
            if code_client != client.id || expires < ts(Utc::now()) {
                return invalid("Codice non valido o scaduto");
            }
            if f.redirect_uri.as_deref().is_some_and(|r| r != redirect) {
                return invalid("Indirizzo di ritorno diverso da quello dell'autorizzazione");
            }
            let verifier = f.code_verifier.as_deref().unwrap_or("");
            if !(43..=128).contains(&verifier.len()) || URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes())) != challenge {
                return invalid("Verifica PKCE non riuscita");
            }
            let active: bool = sqlx::query_scalar("SELECT active FROM users WHERE id = ?")
                .bind(user_id)
                .fetch_optional(&s.db)
                .await
                .ok()
                .flatten()
                .unwrap_or(false);
            if !active {
                return invalid("Utente disattivato");
            }
            match issue(&s, &client, user_id, None).await {
                Ok(v) => no_store(Json(v)),
                Err(e) => fail(e),
            }
        }
        Some("refresh_token") => {
            let rt = f.refresh_token.as_deref().unwrap_or("");
            let row: Option<(i64, i64)> = sqlx::query_as(
                "SELECT t.id, t.user_id FROM api_tokens t JOIN users u ON u.id = t.user_id
                 WHERE t.refresh_hash = ? AND t.client_id = ? AND u.active = 1",
            )
            .bind(hash_token(rt))
            .bind(&client.id)
            .fetch_optional(&s.db)
            .await
            .ok()
            .flatten();
            let Some((id, user_id)) = row else {
                return invalid("Token di rinnovo non valido o revocato");
            };
            match issue(&s, &client, user_id, Some(id)).await {
                Ok(v) => no_store(Json(v)),
                Err(e) => fail(e),
            }
        }
        _ => oauth_error(StatusCode::BAD_REQUEST, "unsupported_grant_type", "Tipo di richiesta non supportato"),
    }
}
