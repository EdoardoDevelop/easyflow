//! Aggiornamento del server dall'app (Impostazioni → Server, solo amministratori).
//!
//! EasyFlow non si aggiorna da solo e non ha accesso a Docker: chi entrasse in EasyFlow non deve poter comandare il
//! server. Qui si controlla l'ultima release su GitHub e si lascia una **richiesta** in `<dati>/update/request`. Il
//! lavoro lo fa `deploy/updater/easyflow-update.sh`, eseguito sull'host da un timer di systemd ogni minuto: legge la
//! richiesta (o, di notte, l'aggiornamento automatico), fa il backup, scarica l'immagine ufficiale da ghcr.io, riavvia,
//! controlla `/api/version` e, se qualcosa va storto, rimette database e versione di prima.
//!
//! File in `<dati>/update/` (testo `chiave=valore`, una per riga):
//! - `config`    scritto da EasyFlow: `auto=0|1`, `hour=0..23`;
//! - `request`   scritto da EasyFlow: `version=X.Y.Z`, chi e quando; l'host lo toglie quando lo prende;
//! - `heartbeat` scritto dall'host a ogni giro (secondi Unix): dice se il servizio è installato e attivo;
//! - `status`    scritto dall'host: esito dell'ultimo aggiornamento; `log` le sue ultime righe.

use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};

use axum::{extract::State, Json};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    api::now,
    auth::CurrentUser,
    error::{bad, AppResult},
    AppState,
};

const REPO: &str = "EdoardoDevelop/easyflow";
const CACHE: Duration = Duration::from_secs(3600);
/// Il servizio sull'host scrive il battito ogni minuto: oltre 5 minuti si considera fermo.
const ALIVE_SECS: i64 = 300;

#[derive(Clone, Debug)]
struct Release {
    version: String,
    notes: String,
    url: String,
    published_at: String,
    checked_at: String,
}

static LATEST: Mutex<Option<(Instant, Result<Release, String>)>> = Mutex::new(None);

pub fn current() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

/// `X.Y.Z` (con o senza `v`) → numeri confrontabili. Nient'altro è una versione.
pub fn parse_version(v: &str) -> Option<(u64, u64, u64)> {
    let mut p = v.trim().trim_start_matches('v').split('.');
    let (a, b, c) = (p.next()?, p.next()?, p.next()?);
    if p.next().is_some() || [a, b, c].iter().any(|x| x.is_empty() || x.len() > 6 || !x.bytes().all(|c| c.is_ascii_digit())) {
        return None;
    }
    Some((a.parse().ok()?, b.parse().ok()?, c.parse().ok()?))
}

fn newer(latest: &str) -> bool {
    matches!((parse_version(latest), parse_version(current())), (Some(l), Some(c)) if l > c)
}

fn dir(s: &AppState) -> PathBuf {
    s.files_dir.parent().unwrap_or(Path::new(".")).join("update")
}

fn read_kv(path: &Path) -> BTreeMap<String, String> {
    std::fs::read_to_string(path)
        .unwrap_or_default()
        .lines()
        .filter_map(|l| l.split_once('='))
        .map(|(k, v)| (k.trim().to_string(), v.trim().to_string()))
        .collect()
}

/// Scrittura atomica: l'host non legge mai un file a metà.
fn write_file(path: &Path, text: &str) -> AppResult<()> {
    let go = || -> std::io::Result<()> {
        std::fs::create_dir_all(path.parent().unwrap())?;
        let tmp = path.with_extension("tmp");
        std::fs::write(&tmp, text)?;
        std::fs::rename(&tmp, path)
    };
    go().map_err(|e| anyhow::anyhow!("cartella degli aggiornamenti non scrivibile: {e}").into())
}

fn clean(v: &str) -> String {
    v.chars().filter(|c| !c.is_control() && *c != '=').take(80).collect()
}

async fn fetch_latest() -> Result<Release, String> {
    let api = crate::env("UPDATE_API").unwrap_or_else(|_| "https://api.github.com".into());
    let repo = crate::env("UPDATE_REPO").unwrap_or_else(|_| REPO.into());
    let res = reqwest::Client::new()
        .get(format!("{api}/repos/{repo}/releases/latest"))
        .header("User-Agent", "easyflow-server")
        .header("Accept", "application/vnd.github+json")
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| format!("GitHub non risponde: {e}"))?;
    if !res.status().is_success() {
        return Err(format!("GitHub ha risposto {}", res.status().as_u16()));
    }
    let v: Value = res.json().await.map_err(|_| "Risposta di GitHub non leggibile".to_string())?;
    let tag = v["tag_name"].as_str().unwrap_or_default();
    let version =
        parse_version(tag).map(|(a, b, c)| format!("{a}.{b}.{c}")).ok_or_else(|| format!("Versione non valida su GitHub: {tag}"))?;
    Ok(Release {
        version,
        notes: v["body"].as_str().unwrap_or_default().chars().take(4000).collect(),
        url: v["html_url"].as_str().unwrap_or_default().to_string(),
        published_at: v["published_at"].as_str().unwrap_or_default().to_string(),
        checked_at: now(),
    })
}

async fn latest(force: bool) -> Result<Release, String> {
    if !force {
        if let Some((at, r)) = LATEST.lock().unwrap().as_ref() {
            if at.elapsed() < CACHE {
                return r.clone();
            }
        }
    }
    let r = fetch_latest().await;
    *LATEST.lock().unwrap() = Some((Instant::now(), r.clone()));
    r
}

async fn state(s: &AppState, force: bool) -> Value {
    let d = dir(s);
    let cfg = read_kv(&d.join("config"));
    let req = read_kv(&d.join("request"));
    let beat = std::fs::read_to_string(d.join("heartbeat")).ok().and_then(|t| t.trim().parse::<i64>().ok());
    let alive = beat.is_some_and(|b| (chrono::Utc::now().timestamp() - b).abs() < ALIVE_SECS);
    let log = std::fs::read_to_string(d.join("log")).unwrap_or_default();
    let log: Vec<&str> = log.lines().rev().take(60).collect::<Vec<_>>().into_iter().rev().collect();
    let rel = latest(force).await;
    json!({
        "current": current(),
        "latest": rel.as_ref().ok().map(|r| json!({
            "version": r.version, "notes": r.notes, "url": r.url, "published_at": r.published_at, "checked_at": r.checked_at,
            "newer": newer(&r.version),
        })),
        "error": rel.err(),
        "agent": {
            "installed": beat.is_some(),
            "alive": alive,
            "last_seen": beat.and_then(|b| chrono::DateTime::from_timestamp(b, 0)).map(|t| t.to_rfc3339()),
        },
        "config": { "auto": cfg.get("auto").is_some_and(|v| v == "1"), "hour": cfg.get("hour").and_then(|h| h.parse::<u8>().ok()).unwrap_or(3) },
        "request": req.get("version").map(|v| json!({ "version": v, "by": req.get("by"), "at": req.get("at") })),
        "status": read_kv(&d.join("status")),
        "log": log.join("\n"),
    })
}

pub async fn get(State(s): State<AppState>, u: CurrentUser) -> AppResult<Json<Value>> {
    u.require_admin()?;
    Ok(Json(state(&s, false).await))
}

pub async fn check(State(s): State<AppState>, u: CurrentUser) -> AppResult<Json<Value>> {
    u.require_admin()?;
    Ok(Json(state(&s, true).await))
}

#[derive(Deserialize)]
pub struct RequestBody {
    version: String,
}

/// «Aggiorna ora»: solo verso l'ultima release ufficiale e solo se più nuova di quella in uso.
pub async fn request(State(s): State<AppState>, u: CurrentUser, Json(b): Json<RequestBody>) -> AppResult<Json<Value>> {
    u.require_admin()?;
    let rel = latest(false).await.map_err(bad)?;
    if parse_version(&b.version) != parse_version(&rel.version) {
        return Err(bad(format!("Si può aggiornare solo all'ultima versione pubblicata ({})", rel.version)));
    }
    if !newer(&rel.version) {
        return Err(bad("Il server ha già l'ultima versione"));
    }
    let name: String = sqlx::query_scalar("SELECT name FROM users WHERE id = ?").bind(u.id).fetch_one(&s.db).await?;
    let text = format!("version={}\nby={}\nat={}\n", rel.version, clean(&name), now());
    write_file(&dir(&s).join("request"), &text)?;
    tracing::info!("aggiornamento del server alla {} richiesto da {}", rel.version, u.id);
    Ok(Json(state(&s, false).await))
}

pub async fn cancel(State(s): State<AppState>, u: CurrentUser) -> AppResult<Json<Value>> {
    u.require_admin()?;
    let _ = std::fs::remove_file(dir(&s).join("request"));
    Ok(Json(state(&s, false).await))
}

#[derive(Deserialize)]
pub struct ConfigBody {
    auto: bool,
    hour: u8,
}

pub async fn config(State(s): State<AppState>, u: CurrentUser, Json(b): Json<ConfigBody>) -> AppResult<Json<Value>> {
    u.require_admin()?;
    if b.hour > 23 {
        return Err(bad("Ora non valida"));
    }
    write_file(&dir(&s).join("config"), &format!("auto={}\nhour={}\n", u8::from(b.auto), b.hour))?;
    Ok(Json(state(&s, false).await))
}

/// Pubblico: lo usa il servizio di aggiornamento per controllare che la nuova versione sia partita.
pub async fn version() -> Json<Value> {
    Json(json!({ "version": current() }))
}

#[cfg(test)]
mod tests {
    use super::parse_version;

    #[test]
    fn versioni() {
        assert_eq!(parse_version("v0.5.10"), Some((0, 5, 10)));
        assert!(parse_version("0.5.10") > parse_version("0.5.9"));
        for bad in ["", "0.5", "0.5.1.2", "0.5.x", "0.5.1;rm", "0.5.-1", "1.2.3 x", "../1.2.3"] {
            assert_eq!(parse_version(bad), None, "{bad}");
        }
    }
}
