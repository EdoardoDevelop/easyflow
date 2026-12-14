//! EasyFlow: server HTTP (API + interfaccia web incorporata).
//! Gira sulla VPS: l'app desktop e la PWA sono client che si sincronizzano con lui.

/// Variabile d'ambiente `EASYFLOW_<nome>`.
pub fn env(name: &str) -> Result<String, std::env::VarError> {
    std::env::var(format!("EASYFLOW_{name}"))
}

pub mod agente;
pub mod ai;
pub mod api;
pub mod attachments;
pub mod auth;
pub mod categories;
pub mod customers;
pub mod demo;
pub mod mcp;
pub mod mentions;
pub mod push;
pub mod oauth;
pub mod otp;
pub mod recurrence;
pub mod tokens;
pub mod error;
pub mod sync;
pub mod zammad;
pub mod zammad_desk;
pub mod m365;
pub mod update;

use std::{net::SocketAddr, path::PathBuf};

use axum::{
    http::{header, HeaderName, HeaderValue, Method, StatusCode, Uri},
    middleware,
    response::{IntoResponse, Response},
    routing, Extension, Router,
};
use tower_http::cors::{AllowOrigin, CorsLayer};
use rust_embed::RustEmbed;
use sqlx::{
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions},
    SqlitePool,
};

#[derive(Clone)]
pub struct AppState {
    pub db: SqlitePool,
    pub secure_cookies: bool,
    /// Cartella degli allegati (accanto al database).
    pub files_dir: PathBuf,
}

#[derive(Debug, Clone)]
pub struct Config {
    /// Indirizzo di ascolto, es. `0.0.0.0:8080`. Porta 0 = porta libera casuale.
    pub addr: SocketAddr,
    /// File del database SQLite (viene creato se manca).
    pub db_path: PathBuf,
    /// Aggiunge `Secure` ai cookie: da attivare quando il server è dietro HTTPS.
    pub secure_cookies: bool,
    /// Origini web autorizzate a chiamare le API da un altro dominio (oltre all'app desktop).
    pub cors_origins: Vec<String>,
}

/// Installer dell'ultima versione dell'app desktop: copia con nome fisso caricata a ogni release
/// (`.github/workflows/release.yml`). `/scarica/windows` sulla VPS porta qui.
pub const DESKTOP_DOWNLOAD_URL: &str = "https://github.com/EdoardoDevelop/easyflow/releases/latest/download/EasyFlow-setup.exe";

/// Origini dell'app desktop Tauri (Windows usa http(s)://tauri.localhost).
pub const DESKTOP_ORIGINS: &[&str] = &["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"];

#[derive(RustEmbed)]
#[folder = "../web/dist"]
struct Assets;

pub async fn open_db(path: &std::path::Path) -> anyhow::Result<SqlitePool> {
    if let Some(dir) = path.parent() {
        if !dir.as_os_str().is_empty() {
            std::fs::create_dir_all(dir)?;
        }
    }
    let opts = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(true)
        .foreign_keys(true)
        .journal_mode(SqliteJournalMode::Wal)
        .busy_timeout(std::time::Duration::from_secs(5));
    let pool = SqlitePoolOptions::new().max_connections(8).connect_with(opts).await?;
    sqlx::migrate!("./migrations").run(&pool).await?;
    Ok(pool)
}

pub fn router(state: AppState, cors_origins: &[String]) -> Router {
    let origins: Vec<HeaderValue> = DESKTOP_ORIGINS
        .iter()
        .map(|o| o.to_string())
        .chain(cors_origins.iter().cloned())
        .filter_map(|o| HeaderValue::from_str(o.trim()).ok())
        .collect();
    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::list(origins))
        .allow_methods([Method::GET, Method::POST, Method::PATCH, Method::PUT, Method::DELETE])
        .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE, HeaderName::from_static("x-mutation-id"), HeaderName::from_static("x-file-name"), HeaderName::from_static("anthropic-version"), HeaderName::from_static("anthropic-beta")])
        .max_age(std::time::Duration::from_secs(86400));
    let api: Router = api::routes()
        .layer(middleware::from_fn_with_state(state.clone(), sync::idempotency))
        .with_state(state.clone());
    // Accesso OAuth per i connettori di Claude (claude.ai, app desktop e smartphone).
    let oauth: Router = Router::new()
        .route("/.well-known/oauth-protected-resource", routing::get(oauth::protected_resource))
        .route("/.well-known/oauth-protected-resource/mcp", routing::get(oauth::protected_resource))
        .route("/.well-known/oauth-authorization-server", routing::get(oauth::authorization_server))
        .route("/.well-known/oauth-authorization-server/mcp", routing::get(oauth::authorization_server))
        .route("/.well-known/openid-configuration", routing::get(oauth::authorization_server))
        .route("/oauth/register", routing::post(oauth::register))
        .route("/oauth/authorize", routing::get(oauth::authorize_page).post(oauth::authorize_submit))
        .route("/oauth/token", routing::post(oauth::token))
        .with_state(state);
    Router::new()
        .nest("/api", api.clone())
        .merge(oauth)
        // Collegamento a Claude (MCP): usa le stesse API con la chiave personale del chiamante.
        .route("/mcp", routing::post(mcp::post).get(mcp::get))
        // Scarica l'app per Windows: sempre l'ultima versione pubblicata.
        .route("/scarica/windows", routing::get(desktop_download))
        .layer(Extension(mcp::Api(api)))
        .fallback(static_handler)
        .layer(cors)
}

/// Avvia il server e restituisce l'indirizzo effettivo e il task in esecuzione.
pub async fn start(cfg: Config) -> anyhow::Result<(SocketAddr, tokio::task::JoinHandle<()>)> {
    let db = open_db(&cfg.db_path).await?;
    // Accesso di emergenza (telefono perso, nessun altro amministratore): `EASYFLOW_RESET_OTP=email` toglie a quella
    // persona la verifica in due passaggi, che la configura di nuovo al prossimo accesso. Poi va tolta la variabile.
    if let Ok(email) = env("RESET_OTP") {
        let email = email.trim().to_lowercase();
        let r = sqlx::query("UPDATE users SET totp_secret = NULL, totp_pending = NULL, totp_last_step = 0 WHERE lower(email) = ?")
            .bind(&email)
            .execute(&db)
            .await?;
        tracing::warn!("EASYFLOW_RESET_OTP: verifica in due passaggi azzerata per {} utente/i: togli la variabile", r.rows_affected());
    }
    let files_dir = cfg.db_path.parent().map(|p| p.join("attachments")).unwrap_or_else(|| PathBuf::from("attachments"));
    push::spawn(db.clone());
    zammad::spawn(db.clone(), files_dir.clone());
    m365::spawn(db.clone(), files_dir.clone());
    let state = AppState { db, secure_cookies: cfg.secure_cookies, files_dir };
    let listener = tokio::net::TcpListener::bind(cfg.addr).await?;
    let addr = listener.local_addr()?;
    let app = router(state, &cfg.cors_origins);
    let handle = tokio::spawn(async move {
        if let Err(e) = axum::serve(listener, app).await {
            tracing::error!("server terminato: {e}");
        }
    });
    Ok((addr, handle))
}

async fn desktop_download() -> Response {
    ([(header::CACHE_CONTROL, "no-store")], axum::response::Redirect::temporary(DESKTOP_DOWNLOAD_URL)).into_response()
}

async fn static_handler(uri: Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    if path.starts_with("api/") || path == "api" {
        return error::AppError::NotFound.into_response();
    }
    let path = if path.is_empty() { "index.html" } else { path };
    match Assets::get(path) {
        Some(file) => {
            let mime = mime_guess::from_path(path).first_or_octet_stream();
            let cache = if path.starts_with("assets/") {
                "public, max-age=31536000, immutable"
            } else {
                "no-cache"
            };
            (
                [(header::CONTENT_TYPE, mime.as_ref().to_string()), (header::CACHE_CONTROL, cache.to_string())],
                file.data,
            )
                .into_response()
        }
        // Le rotte dell'interfaccia (es. /lavori/142) ricevono index.html.
        None if !path.contains('.') => match Assets::get("index.html") {
            Some(index) => (
                [(header::CONTENT_TYPE, "text/html; charset=utf-8"), (header::CACHE_CONTROL, "no-cache")],
                index.data,
            )
                .into_response(),
            None => (StatusCode::NOT_FOUND, "Interfaccia non compilata: esegui `npm run build` in web/").into_response(),
        },
        None => StatusCode::NOT_FOUND.into_response(),
    }
}
