use std::{net::SocketAddr, path::PathBuf};

use teamflow_server::{start, Config};
use tracing_subscriber::EnvFilter;

/// Configurazione da variabili d'ambiente:
/// - `TEAMFLOW_ADDR`  indirizzo di ascolto (predefinito `0.0.0.0:8080`)
/// - `TEAMFLOW_DB`    file del database (predefinito `./data/teamflow.db`)
/// - `TEAMFLOW_SECURE_COOKIES=1` quando il server è servito in HTTPS
/// - `TEAMFLOW_CORS_ORIGINS` altre origini web autorizzate, separate da virgola
#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()))
        .init();

    let addr: SocketAddr = std::env::var("TEAMFLOW_ADDR")
        .unwrap_or_else(|_| "0.0.0.0:8080".into())
        .parse()?;
    let db_path = PathBuf::from(std::env::var("TEAMFLOW_DB").unwrap_or_else(|_| "data/teamflow.db".into()));
    let secure_cookies = matches!(
        std::env::var("TEAMFLOW_SECURE_COOKIES").as_deref(),
        Ok("1") | Ok("true") | Ok("yes")
    );

    let cors_origins = std::env::var("TEAMFLOW_CORS_ORIGINS")
        .map(|v| v.split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect())
        .unwrap_or_default();

    let (bound, handle) = start(Config { addr, db_path: db_path.clone(), secure_cookies, cors_origins }).await?;
    tracing::info!("TeamFlow in ascolto su http://{bound} (database: {})", db_path.display());

    tokio::select! {
        _ = handle => {}
        _ = tokio::signal::ctrl_c() => tracing::info!("arresto richiesto"),
    }
    Ok(())
}
