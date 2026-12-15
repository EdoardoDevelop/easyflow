//! Collegamento con Zammad.
//!
//! - L'amministratore imposta l'indirizzo di Zammad (`zammad_url` nelle impostazioni).
//! - Ognuno collega il proprio token personale di Zammad (permesso `ticket.agent`) dal profilo: è salvato cifrato
//!   con una chiave del server che sta in un file accanto al database, non nel database. Il browser non lo rivede.
//! - Da un ticket si crea un lavoro o una voce «da fare»; da un lavoro si crea un ticket (con una nota interna, mai
//!   un'email al cliente) o lo si collega a un ticket che esiste già.
//! - L'organizzazione del ticket diventa il cliente: se il nome non corrisponde, l'interfaccia chiede se
//!   associarla a un cliente esistente o crearne uno; l'abbinamento resta salvato (`zammad_orgs`).
//! - Ogni minuto il server controlla i ticket collegati: i nuovi messaggi diventano commenti, un ticket chiuso chiude
//!   il lavoro. Nell'altro verso i commenti nuovi del lavoro vanno nel ticket come note interne e un lavoro
//!   completato chiude il ticket. Ogni chiamata usa il token di una persona: se possibile chi ha scritto il
//!   commento, altrimenti il responsabile, un collaboratore o chi ha creato il lavoro.

use std::{
    collections::HashMap,
    path::{Path as FsPath, PathBuf},
    sync::OnceLock,
    time::Duration,
};

use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use axum::{
    extract::{Path, Query, State},
    http::header,
    response::{IntoResponse, Response},
    Json,
};
use rand_core::{OsRng, RngCore};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::SqlitePool;

use crate::{
    api::{log_activity, now},
    auth::CurrentUser,
    error::{bad, AppError, AppResult},
    AppState,
};

// ---------------------------------------------------------------- chiave del server e cifratura dei token

fn key_path(files_dir: &FsPath) -> PathBuf {
    files_dir.parent().unwrap_or(FsPath::new(".")).join("easyflow-secret.key")
}

/// Chiave AES-256 del server: creata al primo uso, poi sempre la stessa. Se il file si perde i token salvati non si
/// leggono più e ognuno deve ricollegare Zammad (i dati di EasyFlow non ne risentono).
pub(crate) fn server_key(files_dir: &FsPath) -> anyhow::Result<[u8; 32]> {
    let path = key_path(files_dir);
    if let Ok(b) = std::fs::read(&path) {
        if b.len() == 32 {
            return Ok(b.try_into().expect("32 byte"));
        }
        anyhow::bail!("chiave del server non valida: {}", path.display());
    }
    let mut k = [0u8; 32];
    OsRng.fill_bytes(&mut k);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    use std::io::Write;
    match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
        Ok(mut f) => {
            f.write_all(&k)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
            }
            Ok(k)
        }
        // Creata nel frattempo da un'altra richiesta: si usa quella.
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => server_key(files_dir),
        Err(e) => Err(e.into()),
    }
}

pub(crate) fn seal(key: &[u8; 32], text: &str) -> anyhow::Result<Vec<u8>> {
    let mut nonce = [0u8; 12];
    OsRng.fill_bytes(&mut nonce);
    let c = Aes256Gcm::new_from_slice(key)?
        .encrypt(Nonce::from_slice(&nonce), text.as_bytes())
        .map_err(|_| anyhow::anyhow!("cifratura non riuscita"))?;
    Ok([nonce.as_slice(), &c].concat())
}

pub(crate) fn unseal(key: &[u8; 32], data: &[u8]) -> Option<String> {
    if data.len() < 13 {
        return None;
    }
    let (nonce, c) = data.split_at(12);
    let plain = Aes256Gcm::new_from_slice(key).ok()?.decrypt(Nonce::from_slice(nonce), c).ok()?;
    String::from_utf8(plain).ok()
}

// ---------------------------------------------------------------- impostazioni

pub(crate) async fn setting(db: &SqlitePool, key: &str) -> AppResult<Option<String>> {
    Ok(sqlx::query_scalar::<_, String>("SELECT value FROM settings WHERE key = ?")
        .bind(key)
        .fetch_optional(db)
        .await?
        .filter(|v| !v.trim().is_empty()))
}

/// Indirizzo di Zammad come lo salva l'amministratore: https (http solo verso questo computer, per le prove), senza
/// barra finale. Vuoto = collegamento spento.
pub(crate) fn check_url(raw: &str) -> AppResult<String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Ok(String::new());
    }
    let url = reqwest::Url::parse(raw).map_err(|_| bad("Indirizzo di Zammad non valido (es. https://supporto.azienda.it)"))?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1"));
    if !(url.scheme() == "https" || (url.scheme() == "http" && local)) {
        return Err(bad("L'indirizzo di Zammad deve iniziare con https://"));
    }
    if url.query().is_some() || url.fragment().is_some() || !url.username().is_empty() {
        return Err(bad("Indirizzo di Zammad non valido: solo l'indirizzo del sito, senza altro"));
    }
    Ok(url.as_str().trim_end_matches('/').to_string())
}

// ---------------------------------------------------------------- client delle API di Zammad

#[derive(Debug)]
pub(crate) enum ZErr {
    Auth,
    Forbidden,
    NotFound,
    Status(u16, String),
    Net,
}

impl ZErr {
    fn message(&self) -> String {
        match self {
            ZErr::Auth => "Zammad ha rifiutato il token: aggiornalo in Impostazioni → Zammad".into(),
            ZErr::Forbidden => "Il tuo utente Zammad non ha il permesso per questa operazione".into(),
            ZErr::NotFound => "Non trovato in Zammad".into(),
            ZErr::Status(code, m) if m.is_empty() => {
                format!("Zammad ha risposto con un errore ({code})")
            }
            ZErr::Status(code, m) => format!("Zammad ha risposto con un errore ({code}): {m}"),
            ZErr::Net => "Zammad non risponde: controlla l'indirizzo o riprova tra poco".into(),
        }
    }
}

impl From<ZErr> for AppError {
    fn from(e: ZErr) -> Self {
        AppError::BadRequest(e.message())
    }
}

pub(crate) fn http() -> &'static reqwest::Client {
    static C: OnceLock<reqwest::Client> = OnceLock::new();
    C.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(20))
            // Nessun reindirizzamento: il token non deve finire a un altro indirizzo.
            .redirect(reqwest::redirect::Policy::none())
            .user_agent("EasyFlow")
            .build()
            .expect("client http")
    })
}

#[derive(Clone)]
pub(crate) struct Zammad {
    base: String,
    token: String,
}

impl Zammad {
    pub(crate) async fn call(&self, method: Method, path: &str, query: &[(&str, String)], body: Option<&Value>) -> Result<Value, ZErr> {
        let mut r = http()
            .request(method, format!("{}{}", self.base, path))
            .header(reqwest::header::AUTHORIZATION, format!("Token token={}", self.token))
            .header(reqwest::header::ACCEPT, "application/json");
        if !query.is_empty() {
            r = r.query(query);
        }
        if let Some(b) = body {
            r = r.json(b);
        }
        let resp = r.send().await.map_err(|e| {
            tracing::warn!("Zammad non raggiungibile: {}", e.without_url());
            ZErr::Net
        })?;
        let st = resp.status();
        match st.as_u16() {
            401 => return Err(ZErr::Auth),
            403 => return Err(ZErr::Forbidden),
            404 => return Err(ZErr::NotFound),
            _ => {}
        }
        let text = resp.text().await.map_err(|_| ZErr::Net)?;
        if !st.is_success() {
            let msg = serde_json::from_str::<Value>(&text)
                .ok()
                .and_then(|v| {
                    v.get("error_human").or_else(|| v.get("error")).and_then(|m| m.as_str()).map(|m| m.chars().take(200).collect())
                })
                .unwrap_or_default();
            return Err(ZErr::Status(st.as_u16(), msg));
        }
        if text.trim().is_empty() {
            return Ok(Value::Null);
        }
        serde_json::from_str(&text).map_err(|_| ZErr::Status(st.as_u16(), "risposta non valida".into()))
    }

    pub(crate) async fn get(&self, path: &str, query: &[(&str, String)]) -> Result<Value, ZErr> {
        self.call(Method::GET, path, query, None).await
    }

    pub(crate) fn base(&self) -> &str {
        &self.base
    }

    /// Un file (allegato) letto con il token: tipo e contenuto, al massimo `max` byte.
    pub(crate) async fn bytes(&self, path: &str, max: usize) -> Result<(String, Vec<u8>), ZErr> {
        let resp = http()
            .get(format!("{}{}", self.base, path))
            .header(reqwest::header::AUTHORIZATION, format!("Token token={}", self.token))
            .send()
            .await
            .map_err(|_| ZErr::Net)?;
        match resp.status().as_u16() {
            401 => return Err(ZErr::Auth),
            403 => return Err(ZErr::Forbidden),
            404 => return Err(ZErr::NotFound),
            c if !(200..300).contains(&c) => return Err(ZErr::Status(c, String::new())),
            _ => {}
        }
        if resp.content_length().is_some_and(|n| n as usize > max) {
            return Err(ZErr::Status(413, "file troppo grande: aprilo in Zammad".into()));
        }
        let mime = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default()
            .split(';')
            .next()
            .unwrap_or_default()
            .trim()
            .to_lowercase();
        let b = resp.bytes().await.map_err(|_| ZErr::Net)?;
        if b.len() > max {
            return Err(ZErr::Status(413, "file troppo grande: aprilo in Zammad".into()));
        }
        Ok((mime, b.to_vec()))
    }

    pub(crate) async fn me(&self) -> Result<(i64, String), ZErr> {
        let v = self.get("/api/v1/users/me", &[]).await?;
        Ok((v["id"].as_i64().unwrap_or(0), person_name(&v)))
    }

    async fn search(&self, q: &str) -> Result<Vec<Ticket>, ZErr> {
        let v = self.get("/api/v1/tickets/search", &[("query", q.to_string()), ("limit", "15".into()), ("expand", "true".into())]).await?;
        Ok(tickets_from(&v))
    }

    async fn ticket(&self, id: i64) -> Result<Ticket, ZErr> {
        let v = self.get(&format!("/api/v1/tickets/{id}"), &[("expand", "true".into())]).await?;
        let mut t = ticket_from(&v, None).ok_or(ZErr::NotFound)?;
        // Senza «expand» Zammad dà solo gli id: si chiedono i nomi a parte.
        if t.state.is_empty() {
            if let Some(sid) = v["state_id"].as_i64() {
                if let Ok(s) = self.get(&format!("/api/v1/ticket_states/{sid}"), &[]).await {
                    t.state = s["name"].as_str().unwrap_or_default().to_string();
                }
            }
        }
        if t.org_name.is_empty() {
            if let Some(oid) = t.org_id {
                if let Ok(o) = self.get(&format!("/api/v1/organizations/{oid}"), &[]).await {
                    t.org_name = o["name"].as_str().unwrap_or_default().to_string();
                }
            }
        }
        Ok(t)
    }

    async fn articles(&self, ticket: i64) -> Result<Vec<Article>, ZErr> {
        let v = self.get(&format!("/api/v1/ticket_articles/by_ticket/{ticket}"), &[]).await?;
        let mut out: Vec<Article> = v.as_array().map(|a| a.iter().filter_map(article_from).collect()).unwrap_or_default();
        out.sort_by_key(|a| a.id);
        Ok(out)
    }

    async fn add_note(&self, ticket: i64, body: &str) -> Result<i64, ZErr> {
        let v = self
            .call(
                Method::POST,
                "/api/v1/ticket_articles",
                &[],
                Some(&json!({ "ticket_id": ticket, "body": body, "content_type": "text/plain", "type": "note", "internal": true })),
            )
            .await?;
        Ok(v["id"].as_i64().unwrap_or(0))
    }

    async fn close(&self, ticket: i64) -> Result<(), ZErr> {
        self.call(Method::PUT, &format!("/api/v1/tickets/{ticket}"), &[], Some(&json!({ "state": "closed" }))).await?;
        Ok(())
    }
}

pub(crate) fn person_name(v: &Value) -> String {
    let n = format!("{} {}", v["firstname"].as_str().unwrap_or_default(), v["lastname"].as_str().unwrap_or_default());
    let n = n.trim();
    if n.is_empty() {
        v["login"].as_str().or(v["email"].as_str()).unwrap_or_default().to_string()
    } else {
        n.to_string()
    }
}

// ---------------------------------------------------------------- ticket e messaggi

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct Ticket {
    pub id: i64,
    pub number: String,
    pub title: String,
    pub state: String,
    pub priority: String,
    pub org_id: Option<i64>,
    pub org_name: String,
    pub customer: String,
    pub updated_at: String,
    /// Lavoro di EasyFlow già collegato al ticket.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub work_item_id: Option<i64>,
}

fn str_or_num(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        _ => String::new(),
    }
}

/// Un ticket come lo dà Zammad: con `expand=true` i nomi sono già nei campi (`state`, `organization`, `customer`),
/// altrimenti si cercano negli `assets` della risposta.
fn ticket_from(v: &Value, assets: Option<&Value>) -> Option<Ticket> {
    let id = v["id"].as_i64()?;
    let asset = |kind: &str, key: &str| -> Option<&Value> {
        let k = v[key].as_i64()?.to_string();
        assets.and_then(|a| a.get(kind)).and_then(|m| m.get(&k))
    };
    let named = |field: &str, kind: &str, key: &str| -> String {
        v[field]
            .as_str()
            .map(str::to_string)
            .or_else(|| asset(kind, key).and_then(|a| a["name"].as_str()).map(str::to_string))
            .unwrap_or_default()
    };
    Some(Ticket {
        id,
        number: str_or_num(&v["number"]),
        title: v["title"].as_str().unwrap_or_default().to_string(),
        state: named("state", "TicketState", "state_id"),
        priority: named("priority", "TicketPriority", "priority_id"),
        org_id: v["organization_id"].as_i64(),
        org_name: named("organization", "Organization", "organization_id"),
        customer: asset("User", "customer_id").map(person_name).or_else(|| v["customer"].as_str().map(str::to_string)).unwrap_or_default(),
        updated_at: v["updated_at"].as_str().unwrap_or_default().to_string(),
        work_item_id: None,
    })
}

/// Risultato di una ricerca: un elenco (con `expand=true`) oppure `{ tickets: [id], assets: {...} }`.
fn tickets_from(v: &Value) -> Vec<Ticket> {
    if let Some(list) = v.as_array() {
        return list.iter().filter_map(|t| ticket_from(t, None)).collect();
    }
    let assets = v.get("assets");
    v["tickets"]
        .as_array()
        .map(|ids| {
            ids.iter()
                .filter_map(|id| id.as_i64())
                .filter_map(|id| assets.and_then(|a| a["Ticket"].get(id.to_string())).and_then(|t| ticket_from(t, assets)))
                .collect()
        })
        .unwrap_or_default()
}

#[derive(Clone, Debug, PartialEq)]
struct Article {
    id: i64,
    from: String,
    text: String,
    internal: bool,
    created_by: Option<i64>,
}

fn article_from(v: &Value) -> Option<Article> {
    let body = v["body"].as_str().unwrap_or_default();
    let html = v["content_type"].as_str().unwrap_or("text/plain").contains("html");
    let from = v["from"].as_str().unwrap_or_default();
    // «Mario Rossi <mario@cliente.it>» → «Mario Rossi».
    let from = from.split('<').next().unwrap_or_default().trim().trim_matches('"').trim();
    Some(Article {
        id: v["id"].as_i64()?,
        from: if from.is_empty() { "Zammad".into() } else { from.to_string() },
        text: if html { html_to_text(body) } else { tidy(body) },
        internal: v["internal"].as_bool().unwrap_or(false),
        created_by: v["created_by_id"].as_i64(),
    })
}

/// Testo leggibile da un messaggio in HTML: a capo dove servono, niente tag, entità decodificate.
pub(crate) fn html_to_text(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut rest = html;
    while let Some(start) = rest.find('<') {
        out.push_str(&rest[..start]);
        // «3 < 4»: un «<» che non apre un tag resta nel testo.
        let opens = rest[start + 1..].chars().next().is_some_and(|c| c.is_ascii_alphabetic() || c == '/' || c == '!');
        if !opens {
            out.push('<');
            rest = &rest[start + 1..];
            continue;
        }
        let Some(end) = rest[start..].find('>') else {
            rest = "";
            break;
        };
        let tag = rest[start + 1..start + end].trim().to_ascii_lowercase();
        let name: String = tag.trim_start_matches('/').chars().take_while(|c| c.is_ascii_alphanumeric()).collect();
        rest = &rest[start + end + 1..];
        // Stili e script non sono testo: si salta tutto fino alla chiusura.
        if !tag.starts_with('/') && (name == "style" || name == "script" || name == "head") {
            let close = format!("</{name}");
            match rest.to_ascii_lowercase().find(&close) {
                Some(i) => {
                    rest = &rest[i..];
                    if let Some(e) = rest.find('>') {
                        rest = &rest[e + 1..];
                    }
                }
                None => rest = "",
            }
            continue;
        }
        match name.as_str() {
            "br" | "p" | "div" | "tr" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "blockquote" | "ul" | "ol" | "table" => out.push('\n'),
            "li" if !tag.starts_with('/') => out.push_str("\n- "),
            _ => {}
        }
    }
    out.push_str(rest);
    tidy(&decode_entities(&out))
}

fn decode_entities(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        rest = &rest[i..];
        let end = rest.find(';').filter(|&e| e <= 10);
        let Some(e) = end else {
            out.push('&');
            rest = &rest[1..];
            continue;
        };
        let ent = &rest[1..e];
        let ch = match ent {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            "nbsp" => Some(' '),
            "agrave" => Some('à'),
            "Agrave" => Some('À'),
            "egrave" => Some('è'),
            "Egrave" => Some('È'),
            "eacute" => Some('é'),
            "Eacute" => Some('É'),
            "igrave" => Some('ì'),
            "ograve" => Some('ò'),
            "ugrave" => Some('ù'),
            "euro" => Some('€'),
            "rsquo" | "lsquo" => Some('\''),
            "ldquo" | "rdquo" | "laquo" | "raquo" => Some('"'),
            "ndash" | "mdash" => Some('–'),
            "hellip" => Some('…'),
            "deg" => Some('°'),
            _ if ent.starts_with("#x") || ent.starts_with("#X") => u32::from_str_radix(&ent[2..], 16).ok().and_then(char::from_u32),
            _ if ent.starts_with('#') => ent[1..].parse().ok().and_then(char::from_u32),
            _ => None,
        };
        match ch {
            Some(c) => {
                out.push(c);
                rest = &rest[e + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// Righe senza spazi in fondo, al massimo una riga vuota di fila, lunghezza limitata.
fn tidy(s: &str) -> String {
    let mut out = String::new();
    let mut blank = 0;
    for line in s.replace("\r\n", "\n").lines() {
        let l = line.trim_end();
        if l.trim().is_empty() {
            blank += 1;
            if blank > 1 || out.is_empty() {
                continue;
            }
            out.push('\n');
        } else {
            blank = 0;
            out.push_str(l);
            out.push('\n');
        }
    }
    let t = out.trim().to_string();
    if t.chars().count() > 20000 {
        format!("{}…", t.chars().take(20000).collect::<String>())
    } else {
        t
    }
}

pub(crate) fn is_closed(state: &str) -> bool {
    let s = state.to_ascii_lowercase();
    s.starts_with("closed") || s == "merged" || s == "removed"
}

/// Priorità di Zammad («1 low», «2 normal», «3 high») → priorità di EasyFlow.
fn priority_of(p: &str) -> &'static str {
    let p = p.to_ascii_lowercase();
    if p.starts_with('3') || p.contains("high") || p.contains("alta") {
        "high"
    } else if p.starts_with('1') || p.contains("low") || p.contains("bassa") {
        "low"
    } else {
        "normal"
    }
}

// ---------------------------------------------------------------- abbinamento organizzazione ↔ cliente

const LEGAL: &[&str] = &["srl", "srls", "spa", "snc", "sas", "sapa", "scarl", "scrl", "coop", "onlus", "ltd", "gmbh", "inc", "sa"];

/// Nome per il confronto: minuscole, niente punteggiatura, niente forma societaria («S.r.l.», «SpA»…).
pub(crate) fn norm_name(s: &str) -> String {
    let clean: String = s.to_lowercase().chars().map(|c| if c.is_alphanumeric() { c } else { ' ' }).collect();
    let words: Vec<&str> = clean.split_whitespace().collect();
    // «s r l» (da «S.r.l.») si riconosce anche spezzato in lettere.
    let joined_tail: String = words.iter().rev().take_while(|w| w.len() == 1).collect::<Vec<_>>().into_iter().rev().copied().collect();
    let cut = if LEGAL.contains(&joined_tail.as_str()) { words.len() - joined_tail.len() } else { words.len() };
    words[..cut].iter().filter(|w| !LEGAL.contains(w)).copied().collect::<Vec<_>>().join(" ")
}

/// Clienti che somigliano al nome dell'organizzazione, i più simili prima (al massimo 5).
pub(crate) fn suggest_customers<'a>(org: &str, customers: &'a [(i64, String)]) -> Vec<&'a (i64, String)> {
    let o = norm_name(org);
    let ow: Vec<&str> = o.split_whitespace().collect();
    let mut scored: Vec<(i64, &(i64, String))> = customers
        .iter()
        .filter_map(|c| {
            let n = norm_name(&c.1);
            if n.is_empty() || o.is_empty() {
                return None;
            }
            let score = if n == o {
                100
            } else if n.contains(&o) || o.contains(&n) {
                60
            } else {
                let shared = n.split_whitespace().filter(|w| w.len() > 2 && ow.contains(w)).count() as i64;
                shared * 20
            };
            (score > 0).then_some((score, c))
        })
        .collect();
    scored.sort_by(|a, b| b.0.cmp(&a.0).then(a.1 .1.cmp(&b.1 .1)));
    scored.into_iter().take(5).map(|(_, c)| c).collect()
}

async fn active_customers(db: &SqlitePool) -> AppResult<Vec<(i64, String)>> {
    Ok(sqlx::query_as("SELECT id, name FROM customers WHERE archived = 0 ORDER BY name").fetch_all(db).await?)
}

async fn map_org(db: &SqlitePool, org_id: i64, org_name: &str, customer: i64) -> AppResult<()> {
    sqlx::query(
        "INSERT INTO zammad_orgs (org_id, org_name, customer_id) VALUES (?, ?, ?)
         ON CONFLICT(org_id) DO UPDATE SET org_name = excluded.org_name, customer_id = excluded.customer_id",
    )
    .bind(org_id)
    .bind(org_name)
    .bind(customer)
    .execute(db)
    .await?;
    Ok(())
}

enum CustomerChoice {
    Found(Option<i64>),
    Ask(Value),
}

/// Cliente per l'organizzazione del ticket: scelta esplicita, abbinamento salvato, nome uguale; altrimenti si chiede.
async fn customer_for(db: &SqlitePool, t: &Ticket, chosen: Option<i64>, create: bool) -> AppResult<CustomerChoice> {
    let Some(org) = t.org_id else {
        return Ok(CustomerChoice::Found(chosen));
    };
    if let Some(c) = chosen {
        let exists: Option<i64> = sqlx::query_scalar("SELECT id FROM customers WHERE id = ?").bind(c).fetch_optional(db).await?;
        exists.ok_or_else(|| bad("Cliente non trovato"))?;
        map_org(db, org, &t.org_name, c).await?;
        return Ok(CustomerChoice::Found(Some(c)));
    }
    if create {
        let name = t.org_name.trim();
        if name.is_empty() {
            return Err(bad("L'organizzazione del ticket non ha un nome"));
        }
        let existing: Option<i64> =
            sqlx::query_scalar("SELECT id FROM customers WHERE name = ? COLLATE NOCASE").bind(name).fetch_optional(db).await?;
        let id = match existing {
            Some(id) => id,
            None => {
                sqlx::query_scalar("INSERT INTO customers (name) VALUES (?) RETURNING id")
                    .bind(name.chars().take(120).collect::<String>())
                    .fetch_one(db)
                    .await?
            }
        };
        map_org(db, org, name, id).await?;
        return Ok(CustomerChoice::Found(Some(id)));
    }
    let mapped: Option<i64> =
        sqlx::query_scalar("SELECT customer_id FROM zammad_orgs WHERE org_id = ?").bind(org).fetch_optional(db).await?;
    if let Some(c) = mapped {
        return Ok(CustomerChoice::Found(Some(c)));
    }
    let customers = active_customers(db).await?;
    let target = norm_name(&t.org_name);
    let same: Vec<&(i64, String)> = customers.iter().filter(|c| !target.is_empty() && norm_name(&c.1) == target).collect();
    if same.len() == 1 {
        map_org(db, org, &t.org_name, same[0].0).await?;
        return Ok(CustomerChoice::Found(Some(same[0].0)));
    }
    let suggestions: Vec<Value> =
        suggest_customers(&t.org_name, &customers).into_iter().map(|(id, name)| json!({ "id": id, "name": name })).collect();
    Ok(CustomerChoice::Ask(json!({ "org_id": org, "org_name": t.org_name, "suggestions": suggestions })))
}

// ---------------------------------------------------------------- token delle persone

async fn client_for(s: &AppState, user: i64) -> AppResult<Option<Zammad>> {
    client_from_db(&s.db, &s.files_dir, user).await
}

async fn client_from_db(db: &SqlitePool, files_dir: &FsPath, user: i64) -> AppResult<Option<Zammad>> {
    let Some(base) = setting(db, "zammad_url").await? else {
        return Ok(None);
    };
    let row: Option<Vec<u8>> =
        sqlx::query_scalar("SELECT token FROM zammad_tokens WHERE user_id = ?").bind(user).fetch_optional(db).await?;
    let Some(sealed) = row else {
        return Ok(None);
    };
    let key = server_key(files_dir)?;
    Ok(unseal(&key, &sealed).map(|token| Zammad { base, token }))
}

pub(crate) async fn require_client(s: &AppState, u: &CurrentUser) -> AppResult<Zammad> {
    if setting(&s.db, "zammad_url").await?.is_none() {
        return Err(bad("L'amministratore non ha ancora impostato l'indirizzo di Zammad (Impostazioni → Zammad)"));
    }
    client_for(s, u.id).await?.ok_or_else(|| bad("Collega prima il tuo account Zammad in Impostazioni → Zammad"))
}

pub(crate) fn deny_keys(u: &CurrentUser) -> AppResult<()> {
    // Le chiavi API e gli schermi non usano il token Zammad di nessuno.
    if u.api_key || u.display {
        return Err(AppError::Forbidden);
    }
    Ok(())
}

pub async fn status(State(s): State<AppState>, u: CurrentUser) -> AppResult<Json<Value>> {
    let url = setting(&s.db, "zammad_url").await?;
    let row: Option<(String, String)> =
        sqlx::query_as("SELECT zammad_name, created_at FROM zammad_tokens WHERE user_id = ?").bind(u.id).fetch_optional(&s.db).await?;
    Ok(Json(json!({
        "url": url,
        "connected": row.is_some(),
        "name": row.as_ref().map(|r| r.0.clone()),
        "since": row.map(|r| r.1),
    })))
}

#[derive(Deserialize)]
pub struct TokenBody {
    token: String,
}

pub async fn put_token(State(s): State<AppState>, u: CurrentUser, Json(b): Json<TokenBody>) -> AppResult<Json<Value>> {
    deny_keys(&u)?;
    let token = b.token.trim().to_string();
    if token.len() < 10 || token.len() > 200 || !token.chars().all(|c| c.is_ascii_graphic()) {
        return Err(bad("Token di Zammad non valido: copialo di nuovo da Zammad (Profilo → Token di accesso)"));
    }
    let Some(base) = setting(&s.db, "zammad_url").await? else {
        return Err(bad("L'amministratore non ha ancora impostato l'indirizzo di Zammad (Impostazioni → Zammad)"));
    };
    let (zid, name) = Zammad { base, token: token.clone() }.me().await?;
    let key = server_key(&s.files_dir)?;
    sqlx::query(
        "INSERT INTO zammad_tokens (user_id, token, zammad_user_id, zammad_name, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET token = excluded.token, zammad_user_id = excluded.zammad_user_id,
            zammad_name = excluded.zammad_name, created_at = excluded.created_at",
    )
    .bind(u.id)
    .bind(seal(&key, &token)?)
    .bind(zid)
    .bind(&name)
    .bind(now())
    .execute(&s.db)
    .await?;
    status(State(s), u).await
}

/// Il proprio token, per la copia dell'app desktop che legge i ticket a server spento (lib/zammadDirect.ts): così il
/// token si scrive una volta sola. Solo alla persona stessa con una sessione, mai a chiavi API, connettori o schermi.
pub async fn device_token(State(s): State<AppState>, u: CurrentUser) -> AppResult<Response> {
    deny_keys(&u)?;
    let Some(z) = client_for(&s, u.id).await? else {
        return Err(bad("Collega prima il tuo account Zammad in Impostazioni → Zammad"));
    };
    let (me, name, since): (Option<i64>, String, String) =
        sqlx::query_as("SELECT zammad_user_id, zammad_name, created_at FROM zammad_tokens WHERE user_id = ?")
            .bind(u.id)
            .fetch_one(&s.db)
            .await?;
    let body = json!({ "url": z.base, "token": z.token, "me": me, "name": name, "since": since });
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(body)).into_response())
}

pub async fn delete_token(State(s): State<AppState>, u: CurrentUser) -> AppResult<Json<Value>> {
    deny_keys(&u)?;
    sqlx::query("DELETE FROM zammad_tokens WHERE user_id = ?").bind(u.id).execute(&s.db).await?;
    status(State(s), u).await
}

// ---------------------------------------------------------------- ricerca e importazione dei ticket

async fn mark_linked(db: &SqlitePool, list: &mut [Ticket]) -> AppResult<()> {
    for t in list.iter_mut() {
        t.work_item_id =
            sqlx::query_scalar("SELECT work_item_id FROM zammad_links WHERE ticket_id = ?").bind(t.id).fetch_optional(db).await?;
    }
    Ok(())
}

#[derive(Deserialize)]
pub struct SearchQuery {
    #[serde(default)]
    q: String,
}

pub async fn search(State(s): State<AppState>, u: CurrentUser, Query(q): Query<SearchQuery>) -> AppResult<Json<Vec<Ticket>>> {
    deny_keys(&u)?;
    let z = require_client(&s, &u).await?;
    let text = q.q.trim();
    if text.is_empty() || text.chars().count() > 100 {
        return Ok(Json(vec![]));
    }
    let mut list = z.search(text).await?;
    // Un numero di ticket: prima quello esatto.
    if text.chars().all(|c| c.is_ascii_digit()) {
        if !list.iter().any(|t| t.number == text) {
            if let Ok(more) = z.search(&format!("number:{text}")).await {
                list.splice(0..0, more.into_iter().filter(|t| t.number == text));
            }
        }
        list.sort_by_key(|t| t.number != text);
    }
    mark_linked(&s.db, &mut list).await?;
    Ok(Json(list))
}

async fn max_comment_id(db: &SqlitePool) -> AppResult<i64> {
    Ok(sqlx::query_scalar("SELECT COALESCE(MAX(id), 0) FROM comments").fetch_one(db).await?)
}

async fn insert_link(db: &SqlitePool, item: i64, t: &Ticket, last_article: i64, user: i64) -> AppResult<()> {
    let taken: Option<i64> =
        sqlx::query_scalar("SELECT work_item_id FROM zammad_links WHERE ticket_id = ?").bind(t.id).fetch_optional(db).await?;
    if let Some(other) = taken {
        return Err(AppError::Conflict(format!("Il ticket #{} è già collegato a EF-{other}", t.number)));
    }
    sqlx::query(
        "INSERT INTO zammad_links (work_item_id, ticket_id, number, title, state, ticket_updated_at, last_article_id, since_comment_id,
            close_sent, created_by, created_at, checked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(item)
    .bind(t.id)
    .bind(&t.number)
    .bind(&t.title)
    .bind(&t.state)
    .bind(&t.updated_at)
    .bind(last_article)
    .bind(max_comment_id(db).await?)
    .bind(is_closed(&t.state))
    .bind(user)
    .bind(now())
    .bind(now())
    .execute(db)
    .await?;
    // Il numero del ticket va anche nel riferimento esterno: si vede e si cerca anche offline.
    sqlx::query("UPDATE work_items SET external_ref = ?, updated_at = ? WHERE id = ? AND (external_ref IS NULL OR external_ref = '')")
        .bind(format!("Zammad #{}", t.number))
        .bind(now())
        .bind(item)
        .execute(db)
        .await?;
    Ok(())
}

#[derive(Deserialize)]
pub struct ImportBody {
    ticket_id: i64,
    /// `inbox` (da fare) o `planned` (lavoro pianificato).
    #[serde(default)]
    status: Option<String>,
    customer_id: Option<i64>,
    #[serde(default)]
    create_customer: bool,
    #[serde(default)]
    assign_me: bool,
}

/// Crea una voce da fare o un lavoro da un ticket. Se l'organizzazione del ticket non ha un cliente risponde con
/// `needs_customer` (nome e clienti simili) e l'interfaccia ripete la richiesta con la scelta fatta.
pub async fn import(State(s): State<AppState>, u: CurrentUser, Json(b): Json<ImportBody>) -> AppResult<Json<Value>> {
    deny_keys(&u)?;
    let z = require_client(&s, &u).await?;
    let t = z.ticket(b.ticket_id).await?;
    if let Some(existing) =
        sqlx::query_scalar::<_, i64>("SELECT work_item_id FROM zammad_links WHERE ticket_id = ?").bind(t.id).fetch_optional(&s.db).await?
    {
        return Ok(Json(json!({ "item_id": existing, "existing": true })));
    }
    let customer = match customer_for(&s.db, &t, b.customer_id, b.create_customer).await? {
        CustomerChoice::Found(c) => c,
        CustomerChoice::Ask(info) => return Ok(Json(json!({ "needs_customer": info }))),
    };
    let articles = z.articles(t.id).await?;
    let description = articles.first().map(|a| a.text.clone()).unwrap_or_default();
    let status = match b.status.as_deref() {
        Some("planned") => "planned",
        _ => "inbox",
    };
    let category: Option<String> =
        sqlx::query_scalar("SELECT key FROM categories WHERE key = 'assistance' AND archived = 0").fetch_optional(&s.db).await?;
    let title = if t.title.trim().is_empty() { format!("Ticket #{}", t.number) } else { t.title.trim().chars().take(300).collect() };
    let mut fields = json!({
        "title": title,
        "description": description,
        "status": status,
        "priority": priority_of(&t.priority),
        "owner_id": if b.assign_me { Some(u.id) } else { None },
        "customer_id": customer,
        "external_ref": format!("Zammad #{}", t.number),
    });
    if let Some(c) = category {
        fields["category"] = json!(c);
    }
    let item = crate::api::create_work_item(State(s.clone()), u.clone(), Json(serde_json::from_value(fields)?)).await?.0;
    let last = articles.iter().map(|a| a.id).max().unwrap_or(0);
    insert_link(&s.db, item.id, &t, last, u.id).await?;
    Ok(Json(json!({ "item_id": item.id, "existing": false })))
}

// ---------------------------------------------------------------- collegamento di un lavoro

async fn item_exists(db: &SqlitePool, id: i64) -> AppResult<(String, String, Option<i64>)> {
    sqlx::query_as("SELECT title, description, customer_id FROM work_items WHERE id = ?")
        .bind(id)
        .fetch_optional(db)
        .await?
        .ok_or(AppError::NotFound)
}

pub async fn get_link(State(s): State<AppState>, _u: CurrentUser, Path(id): Path<i64>) -> AppResult<Json<Value>> {
    item_exists(&s.db, id).await?;
    let base = setting(&s.db, "zammad_url").await?;
    let row: Option<(i64, String, String, String, Option<String>, Option<String>)> =
        sqlx::query_as("SELECT ticket_id, number, title, state, error, checked_at FROM zammad_links WHERE work_item_id = ?")
            .bind(id)
            .fetch_optional(&s.db)
            .await?;
    Ok(Json(match row {
        Some((tid, number, title, state, error, checked)) => json!({
            "ticket_id": tid,
            "number": number,
            "title": title,
            "state": state,
            "closed": is_closed(&state),
            "error": error,
            "checked_at": checked,
            "url": base.map(|b| format!("{b}/#ticket/zoom/{tid}")),
        }),
        None => Value::Null,
    }))
}

#[derive(Deserialize)]
pub struct LinkBody {
    number: String,
}

pub async fn link(State(s): State<AppState>, u: CurrentUser, Path(id): Path<i64>, Json(b): Json<LinkBody>) -> AppResult<Json<Value>> {
    deny_keys(&u)?;
    item_exists(&s.db, id).await?;
    let z = require_client(&s, &u).await?;
    let number: String = b.number.trim().trim_start_matches('#').trim().to_string();
    if number.is_empty() || !number.chars().all(|c| c.is_ascii_alphanumeric()) || number.len() > 30 {
        return Err(bad("Scrivi il numero del ticket (es. 31045)"));
    }
    let mut found = z.search(&format!("number:{number}")).await.unwrap_or_default();
    if !found.iter().any(|t| t.number == number) {
        found = z.search(&number).await?;
    }
    let t = found.into_iter().find(|t| t.number == number).ok_or_else(|| bad(format!("Ticket #{number} non trovato in Zammad")))?;
    let t = z.ticket(t.id).await?;
    let last = z.articles(t.id).await?.iter().map(|a| a.id).max().unwrap_or(0);
    insert_link(&s.db, id, &t, last, u.id).await?;
    get_link(State(s), u, Path(id)).await
}

pub async fn unlink(State(s): State<AppState>, u: CurrentUser, Path(id): Path<i64>) -> AppResult<Json<Value>> {
    deny_keys(&u)?;
    sqlx::query("DELETE FROM zammad_links WHERE work_item_id = ?").bind(id).execute(&s.db).await?;
    Ok(Json(Value::Null))
}

#[derive(Deserialize)]
pub struct NewTicketBody {
    customer_user_id: i64,
    group: String,
    title: Option<String>,
}

/// Crea il ticket in Zammad per un lavoro: il primo messaggio è una nota interna (al cliente non parte niente).
pub async fn create_ticket(
    State(s): State<AppState>,
    u: CurrentUser,
    Path(id): Path<i64>,
    Json(b): Json<NewTicketBody>,
) -> AppResult<Json<Value>> {
    deny_keys(&u)?;
    let (title, description, customer) = item_exists(&s.db, id).await?;
    let linked: Option<i64> =
        sqlx::query_scalar("SELECT ticket_id FROM zammad_links WHERE work_item_id = ?").bind(id).fetch_optional(&s.db).await?;
    if linked.is_some() {
        return Err(AppError::Conflict("Questo lavoro ha già un ticket collegato".into()));
    }
    let group = b.group.trim();
    if group.is_empty() {
        return Err(bad("Scegli il gruppo di Zammad"));
    }
    let z = require_client(&s, &u).await?;
    let title = b.title.as_deref().map(str::trim).filter(|t| !t.is_empty()).unwrap_or(&title).chars().take(250).collect::<String>();
    let body = if description.trim().is_empty() {
        format!("Creato da EasyFlow (EF-{id}).")
    } else {
        format!("Creato da EasyFlow (EF-{id}).\n\n{}", description.trim())
    };
    let v = z
        .call(
            Method::POST,
            "/api/v1/tickets",
            &[],
            Some(&json!({
                "title": title,
                "group": group,
                "customer_id": b.customer_user_id,
                "article": { "subject": title, "body": body, "type": "note", "internal": true, "content_type": "text/plain" },
            })),
        )
        .await?;
    let tid = v["id"].as_i64().ok_or_else(|| bad("Zammad non ha restituito il ticket creato"))?;
    let t = z.ticket(tid).await?;
    let last = z.articles(tid).await.map(|a| a.iter().map(|a| a.id).max().unwrap_or(0)).unwrap_or(0);
    insert_link(&s.db, id, &t, last, u.id).await?;
    // L'organizzazione del contatto scelto vale da ora per il cliente del lavoro.
    if let (Some(c), Some(org)) = (customer, t.org_id) {
        let mapped: Option<i64> =
            sqlx::query_scalar("SELECT customer_id FROM zammad_orgs WHERE org_id = ?").bind(org).fetch_optional(&s.db).await?;
        if mapped.is_none() {
            map_org(&s.db, org, &t.org_name, c).await?;
        }
    }
    get_link(State(s), u, Path(id)).await
}

#[derive(Deserialize)]
pub struct ContactQuery {
    customer_id: Option<i64>,
    #[serde(default)]
    q: String,
}

#[derive(Serialize)]
pub struct Contact {
    id: i64,
    name: String,
    email: String,
    org_name: String,
}

fn contact_from(v: &Value) -> Option<Contact> {
    Some(Contact {
        id: v["id"].as_i64()?,
        name: person_name(v),
        email: v["email"].as_str().unwrap_or_default().to_string(),
        org_name: v["organization"].as_str().unwrap_or_default().to_string(),
    })
}

/// Contatti di Zammad a cui intestare un nuovo ticket: quelli dell'organizzazione del cliente o una ricerca.
pub async fn contacts(State(s): State<AppState>, u: CurrentUser, Query(q): Query<ContactQuery>) -> AppResult<Json<Value>> {
    deny_keys(&u)?;
    let z = require_client(&s, &u).await?;
    let text = q.q.trim();
    if !text.is_empty() {
        let v = z
            .get("/api/v1/users/search", &[("query", text.chars().take(100).collect()), ("limit", "15".into()), ("expand", "true".into())])
            .await?;
        let list: Vec<Contact> = v.as_array().map(|a| a.iter().filter_map(contact_from).collect()).unwrap_or_default();
        return Ok(Json(json!({ "contacts": list })));
    }
    let org: Option<(i64, String)> = match q.customer_id {
        Some(c) => {
            sqlx::query_as("SELECT org_id, org_name FROM zammad_orgs WHERE customer_id = ? ORDER BY org_id LIMIT 1")
                .bind(c)
                .fetch_optional(&s.db)
                .await?
        }
        None => None,
    };
    let Some((org, org_name)) = org else {
        return Ok(Json(json!({ "contacts": [], "org": null })));
    };
    let o = z.get(&format!("/api/v1/organizations/{org}"), &[]).await?;
    let mut list = Vec::new();
    for mid in o["member_ids"].as_array().into_iter().flatten().filter_map(|m| m.as_i64()).take(25) {
        if let Ok(v) = z.get(&format!("/api/v1/users/{mid}"), &[]).await {
            if v["active"].as_bool() != Some(false) {
                if let Some(mut c) = contact_from(&v) {
                    c.org_name = org_name.clone();
                    list.push(c);
                }
            }
        }
    }
    list.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(Json(json!({ "contacts": list, "org": org_name })))
}

/// Gruppi di Zammad (per un nuovo ticket). Se l'utente non può leggerli si torna un elenco vuoto: vale il gruppo
/// predefinito impostato dall'amministratore.
pub async fn groups(State(s): State<AppState>, u: CurrentUser) -> AppResult<Json<Value>> {
    deny_keys(&u)?;
    let z = require_client(&s, &u).await?;
    let list: Vec<Value> = match z.get("/api/v1/groups", &[]).await {
        Ok(v) => v
            .as_array()
            .into_iter()
            .flatten()
            .filter(|g| g["active"].as_bool() != Some(false))
            .filter_map(|g| g["name"].as_str().map(|n| json!(n)))
            .collect(),
        Err(_) => vec![],
    };
    let default = setting(&s.db, "zammad_group").await?;
    Ok(Json(json!({ "groups": list, "default": default })))
}

// ---------------------------------------------------------------- controllo periodico

#[derive(sqlx::FromRow)]
struct LinkRow {
    work_item_id: i64,
    ticket_id: i64,
    state: String,
    ticket_updated_at: String,
    last_article_id: i64,
    since_comment_id: i64,
    close_sent: bool,
    created_by: Option<i64>,
    item_status: String,
    owner_id: Option<i64>,
    item_created_by: Option<i64>,
    project_id: Option<i64>,
}

struct Clients<'a> {
    db: &'a SqlitePool,
    files_dir: &'a FsPath,
    cache: HashMap<i64, Option<Zammad>>,
}

impl Clients<'_> {
    async fn of(&mut self, user: i64) -> AppResult<Option<Zammad>> {
        if !self.cache.contains_key(&user) {
            let c = client_from_db(self.db, self.files_dir, user).await?;
            self.cache.insert(user, c);
        }
        Ok(self.cache[&user].clone())
    }

    /// Il token da usare per un lavoro: responsabile, collaboratori, chi l'ha creato o collegato, poi chiunque.
    async fn for_link(&mut self, l: &LinkRow) -> AppResult<Option<(i64, Zammad)>> {
        let collab: Vec<i64> = sqlx::query_scalar("SELECT user_id FROM collaborators WHERE work_item_id = ? ORDER BY user_id")
            .bind(l.work_item_id)
            .fetch_all(self.db)
            .await?;
        let mut order: Vec<i64> = l.owner_id.into_iter().chain(collab).chain(l.item_created_by).chain(l.created_by).collect();
        let anyone: Vec<i64> = sqlx::query_scalar("SELECT user_id FROM zammad_tokens ORDER BY created_at").fetch_all(self.db).await?;
        order.extend(anyone);
        for u in order {
            if let Some(z) = self.of(u).await? {
                return Ok(Some((u, z)));
            }
        }
        Ok(None)
    }
}

/// Un giro di controllo su tutti i ticket collegati. Pubblico per i test.
pub async fn sync_once(db: &SqlitePool, files_dir: &FsPath) -> AppResult<()> {
    if setting(db, "zammad_url").await?.is_none() {
        return Ok(());
    }
    let links: Vec<LinkRow> = sqlx::query_as(
        "SELECT l.work_item_id, l.ticket_id, l.state, l.ticket_updated_at, l.last_article_id, l.since_comment_id, l.close_sent,
            l.created_by, w.status AS item_status, w.owner_id, w.created_by AS item_created_by, w.project_id
         FROM zammad_links l JOIN work_items w ON w.id = l.work_item_id ORDER BY l.work_item_id",
    )
    .fetch_all(db)
    .await?;
    let mut clients = Clients { db, files_dir, cache: HashMap::new() };
    for l in links {
        let result = sync_link(db, &mut clients, &l).await;
        let error = match &result {
            Ok(()) => None,
            Err(AppError::BadRequest(m)) => Some(m.clone()),
            Err(e) => Some(format!("{e:?}").chars().take(200).collect()),
        };
        if let Some(e) = &error {
            tracing::warn!("Zammad, lavoro {}: {e}", l.work_item_id);
        }
        sqlx::query("UPDATE zammad_links SET error = ?, checked_at = ? WHERE work_item_id = ?")
            .bind(error)
            .bind(now())
            .bind(l.work_item_id)
            .execute(db)
            .await?;
    }
    Ok(())
}

fn item_closed(status: &str) -> bool {
    matches!(status, "done" | "cancelled")
}

async fn sync_link(db: &SqlitePool, clients: &mut Clients<'_>, l: &LinkRow) -> AppResult<()> {
    let Some((_, z)) = clients.for_link(l).await? else {
        return Err(bad("Nessuno del lavoro ha collegato il proprio account Zammad"));
    };
    let mut close_sent = l.close_sent;
    let mut item_status = l.item_status.clone();

    // 1. Da Zammad: messaggi nuovi e chiusura.
    let t = z.ticket(l.ticket_id).await?;
    if t.updated_at != l.ticket_updated_at || t.state != l.state {
        let mut last = l.last_article_id;
        for a in z.articles(t.id).await?.into_iter().filter(|a| a.id > l.last_article_id) {
            last = last.max(a.id);
            let ours: Option<i64> =
                sqlx::query_scalar("SELECT comment_id FROM zammad_comments WHERE article_id = ?").bind(a.id).fetch_optional(db).await?;
            if ours.is_some() || a.text.is_empty() {
                continue;
            }
            let author: Option<i64> = match a.created_by {
                Some(zid) => {
                    sqlx::query_scalar("SELECT user_id FROM zammad_tokens WHERE zammad_user_id = ?").bind(zid).fetch_optional(db).await?
                }
                None => None,
            };
            let head = format!("**{}** · da Zammad{}", a.from, if a.internal { " · nota interna" } else { "" });
            let cid: i64 =
                sqlx::query_scalar("INSERT INTO comments (work_item_id, author_id, body, created_at) VALUES (?, ?, ?, ?) RETURNING id")
                    .bind(l.work_item_id)
                    .bind(author)
                    .bind(format!("{head}\n\n{}", a.text))
                    .bind(now())
                    .fetch_one(db)
                    .await?;
            sqlx::query("INSERT INTO zammad_comments (comment_id, article_id, direction) VALUES (?, ?, 'in')")
                .bind(cid)
                .bind(a.id)
                .execute(db)
                .await?;
            log_activity(db, author, Some(l.work_item_id), l.project_id, "commented", "").await?;
        }
        if is_closed(&t.state) && !close_sent && !item_closed(&item_status) {
            let ts = now();
            sqlx::query("UPDATE work_items SET status = 'done', completed_at = COALESCE(completed_at, ?), updated_at = ? WHERE id = ?")
                .bind(&ts)
                .bind(&ts)
                .bind(l.work_item_id)
                .execute(db)
                .await?;
            log_activity(db, None, Some(l.work_item_id), l.project_id, "status", "done").await?;
            item_status = "done".into();
            close_sent = true;
        }
        sqlx::query("UPDATE zammad_links SET state = ?, title = ?, ticket_updated_at = ?, last_article_id = ?, close_sent = ? WHERE work_item_id = ?")
            .bind(&t.state)
            .bind(&t.title)
            .bind(&t.updated_at)
            .bind(last)
            .bind(close_sent)
            .bind(l.work_item_id)
            .execute(db)
            .await?;
    }

    // 2. Verso Zammad: i commenti nuovi diventano note interne, con il token di chi li ha scritti se ce l'ha.
    let pending: Vec<(i64, Option<i64>, Option<String>, String)> = sqlx::query_as(
        "SELECT c.id, c.author_id, u.name, c.body FROM comments c LEFT JOIN users u ON u.id = c.author_id
         WHERE c.work_item_id = ? AND c.id > ? AND c.id NOT IN (SELECT comment_id FROM zammad_comments) ORDER BY c.id",
    )
    .bind(l.work_item_id)
    .bind(l.since_comment_id)
    .fetch_all(db)
    .await?;
    for (cid, author, name, body) in pending {
        let own = match author {
            Some(a) => clients.of(a).await?,
            None => None,
        };
        let (client, text) = match own {
            Some(c) => (c, body),
            None => (z.clone(), format!("{} (da EasyFlow):\n{body}", name.unwrap_or_else(|| "EasyFlow".into()))),
        };
        let article = client.add_note(l.ticket_id, &text).await?;
        sqlx::query("INSERT INTO zammad_comments (comment_id, article_id, direction) VALUES (?, ?, 'out')")
            .bind(cid)
            .bind(article)
            .execute(db)
            .await?;
        // Il messaggio appena creato non deve tornare indietro come commento.
        sqlx::query("UPDATE zammad_links SET last_article_id = MAX(last_article_id, ?) WHERE work_item_id = ?")
            .bind(article)
            .bind(l.work_item_id)
            .execute(db)
            .await?;
    }

    // 3. Lavoro completato o annullato in EasyFlow: si chiude il ticket (una volta sola). Riaperto: si potrà richiudere.
    if item_closed(&item_status) && !close_sent {
        if !is_closed(&t.state) {
            z.close(l.ticket_id).await?;
        }
        sqlx::query("UPDATE zammad_links SET close_sent = 1, state = 'closed' WHERE work_item_id = ?")
            .bind(l.work_item_id)
            .execute(db)
            .await?;
    } else if !item_closed(&item_status) && close_sent {
        sqlx::query("UPDATE zammad_links SET close_sent = 0 WHERE work_item_id = ?").bind(l.work_item_id).execute(db).await?;
    }
    Ok(())
}

/// Controllo ogni minuto, in sottofondo.
pub fn spawn(db: SqlitePool, files_dir: PathBuf) {
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(60)).await;
            if let Err(e) = sync_once(&db, &files_dir).await {
                tracing::warn!("controllo di Zammad non riuscito: {e:?}");
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cifratura_dei_token() {
        let k = [7u8; 32];
        let s = seal(&k, "abc123token").unwrap();
        assert_ne!(&s[12..], b"abc123token");
        assert_eq!(unseal(&k, &s).as_deref(), Some("abc123token"));
        assert_eq!(unseal(&[8u8; 32], &s), None);
        assert_eq!(unseal(&k, &s[..5]), None);
    }

    #[test]
    fn indirizzo_di_zammad() {
        assert_eq!(check_url(" https://help.example.com/ ").unwrap(), "https://help.example.com");
        assert_eq!(check_url("https://example.com/zammad/").unwrap(), "https://example.com/zammad");
        assert_eq!(check_url("").unwrap(), "");
        assert_eq!(check_url("http://127.0.0.1:3000").unwrap(), "http://127.0.0.1:3000");
        assert!(check_url("http://help.example.com").is_err());
        assert!(check_url("ftp://help.example.com").is_err());
        assert!(check_url("https://help.example.com/?x=1").is_err());
        assert!(check_url("https://user@help.example.com").is_err());
        assert!(check_url("non un indirizzo").is_err());
    }

    #[test]
    fn testo_dai_messaggi_html() {
        let html = "<div>Buongiorno,<br>la stampante &egrave; ferma &amp; non stampa.</div><p>Grazie</p><style>p{color:red}</style><ul><li>uno</li><li>due</li></ul>";
        assert_eq!(html_to_text(html), "Buongiorno,\nla stampante è ferma & non stampa.\n\nGrazie\n\n- uno\n- due");
        assert_eq!(html_to_text("a&nbsp;b &#233; &#xE8; &lt;x&gt;"), "a b é è <x>");
        assert_eq!(html_to_text("<p></p><p></p>ciao<br><br><br><br>fine"), "ciao\n\nfine");
        assert_eq!(html_to_text("3 < 4 e niente tag"), "3 < 4 e niente tag");
    }

    #[test]
    fn nomi_dei_clienti() {
        assert_eq!(norm_name("Rossi & Figli S.r.l."), "rossi figli");
        assert_eq!(norm_name("ACME SpA"), "acme");
        assert_eq!(norm_name("G.P. Trade srl"), "g p trade");
        assert_eq!(norm_name("Studio Bianchi"), "studio bianchi");
        let customers = vec![
            (1, "Studio Rossi & Partners".to_string()),
            (2, "Rossi Impianti".to_string()),
            (3, "Talenti".to_string()),
            (4, "Ternana Soccorso".to_string()),
        ];
        let s: Vec<i64> = suggest_customers("Studio Rossi & Partners S.r.l.", &customers).iter().map(|c| c.0).collect();
        assert_eq!(s, vec![1, 2]);
        let s: Vec<i64> = suggest_customers("TERNANA SOCCORSO ODV", &customers).iter().map(|c| c.0).collect();
        assert_eq!(s, vec![4]);
        assert!(suggest_customers("Altro", &customers).is_empty());
    }

    #[test]
    fn ticket_nei_due_formati() {
        let expanded = json!([{ "id": 5, "number": "31045", "title": "Stampante", "state": "open", "priority": "3 high",
            "organization_id": 9, "organization": "Talenti Srl", "customer": "mario@talenti.it", "updated_at": "2026-12-09T10:00:00Z" }]);
        let t = &tickets_from(&expanded)[0];
        assert_eq!(
            (t.id, t.number.as_str(), t.state.as_str(), t.org_id, t.org_name.as_str()),
            (5, "31045", "open", Some(9), "Talenti Srl")
        );
        assert_eq!(priority_of(&t.priority), "high");
        let assets = json!({ "tickets": [5], "assets": {
            "Ticket": { "5": { "id": 5, "number": 31045, "title": "Stampante", "state_id": 2, "priority_id": 1, "organization_id": 9, "customer_id": 3, "updated_at": "x" } },
            "TicketState": { "2": { "name": "closed" } }, "TicketPriority": { "1": { "name": "1 low" } },
            "Organization": { "9": { "name": "Talenti Srl" } }, "User": { "3": { "firstname": "Mario", "lastname": "Rossi" } } } });
        let t = &tickets_from(&assets)[0];
        assert_eq!(
            (t.number.as_str(), t.state.as_str(), t.org_name.as_str(), t.customer.as_str()),
            ("31045", "closed", "Talenti Srl", "Mario Rossi")
        );
        assert!(is_closed(&t.state));
        assert_eq!(priority_of(&t.priority), "low");
        assert!(!is_closed("pending reminder"));
    }

    #[test]
    fn messaggi() {
        let a = article_from(&json!({ "id": 3, "from": "\"Mario Rossi\" <mario@x.it>", "body": "<p>Ciao</p>", "content_type": "text/html", "internal": false, "created_by_id": 4 })).unwrap();
        assert_eq!((a.from.as_str(), a.text.as_str(), a.internal, a.created_by), ("Mario Rossi", "Ciao", false, Some(4)));
        let b = article_from(&json!({ "id": 4, "body": "riga\r\n\r\n\r\naltra", "content_type": "text/plain" })).unwrap();
        assert_eq!((b.from.as_str(), b.text.as_str()), ("Zammad", "riga\n\naltra"));
    }
}
