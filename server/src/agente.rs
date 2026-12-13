//! Motori dell'assistente sul server: Claude Code e Antigravity (agy) con l'account di ogni persona (abbonamento,
//! niente chiavi API), come in EasyMemory. Girano nel contenitore `agente` (cartella `agente/`): senza porte
//! pubblicate, non vede il database né la chiave; EasyFlow gli passa un turno alla volta su TCP (una riga JSON con il
//! segreto condiviso, l'account sigillato aperto solo per quel turno, la domanda) e riceve righe `sessione`, `testo`,
//! `passo`, `fine`. Chiudere la connessione ferma il turno.
//!
//! Gli strumenti sui dati di EasyFlow sono quelli dell'assistente nel client (`web/src/lib/ai/tools.ts`): il motore li
//! chiama dal server MCP qui sotto (`/api/ai/mcp`, gettone valido solo per il turno) e la chiamata torna al client che
//! ha aperto il turno, nello stesso flusso, con le stesse regole e conferme della chat. Così valgono per la persona
//! che scrive, e i suoi permessi.

use std::{
    collections::HashMap,
    sync::{Mutex, MutexGuard, OnceLock},
    time::Duration,
};

use axum::{
    body::{Body, Bytes},
    extract::{Path, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use rand_core::{OsRng, RngCore};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::TcpStream,
    sync::{mpsc, oneshot},
};

use crate::{
    api::now,
    auth::CurrentUser,
    error::{bad, AppError, AppResult},
    zammad::{seal, server_key, unseal},
    AppState,
};

const ENGINES: [&str; 2] = ["claude_code", "agy"];
const TOOL_LIMIT: Duration = Duration::from_secs(8 * 60);
const TURN_LIMIT: Duration = Duration::from_secs(25 * 60);

/// `host:porta` del contenitore (`EASYFLOW_AGENTE`); senza, i motori sul server sono spenti.
fn address() -> Option<String> {
    crate::env("AGENTE").ok().filter(|v| !v.trim().is_empty())
}

/// Segreto condiviso: lo crea il contenitore dell'agente nel volume che hanno in comune (`EASYFLOW_AGENTE_SEGRETO_FILE`),
/// oppure arriva direttamente (`EASYFLOW_AGENTE_SEGRETO`).
fn secret() -> String {
    if let Ok(s) = crate::env("AGENTE_SEGRETO") {
        return s;
    }
    let file = crate::env("AGENTE_SEGRETO_FILE").unwrap_or_else(|_| "/segreto/agente.segreto".into());
    std::fs::read_to_string(file).map(|s| s.trim().to_string()).unwrap_or_default()
}

fn mcp_url() -> String {
    crate::env("AGENTE_MCP").unwrap_or_else(|_| "http://easyflow:8080/api/ai/mcp".into())
}

fn random(n: usize) -> String {
    let mut b = vec![0u8; n];
    OsRng.fill_bytes(&mut b);
    URL_SAFE_NO_PAD.encode(b)
}

fn engine_name(e: &str) -> AppResult<&'static str> {
    ENGINES.iter().find(|x| **x == e).copied().ok_or_else(|| bad("Motore sconosciuto"))
}

/// Nome del motore per il contenitore.
fn wire(e: &str) -> &'static str {
    if e == "agy" {
        "antigravity"
    } else {
        "claude"
    }
}

fn persona(u: &CurrentUser) -> String {
    format!("u{}", u.id)
}

fn personal(u: &CurrentUser) -> AppResult<()> {
    if u.api_key || u.display {
        return Err(bad("L'assistente si usa dall'app, con il proprio accesso"));
    }
    Ok(())
}

fn off() -> AppError {
    AppError::Conflict("I motori sul server non sono attivi: manca il contenitore dell'agente (vedi deploy/NUOVA-VPS.md)".into())
}

fn mute() -> AppError {
    AppError::Conflict("Il servizio dell'agente sul server non risponde: riprova tra poco".into())
}

// ---------------------------------------------------------------- account

async fn save_account(s: &AppState, user: i64, engine: &str, value: &str) -> AppResult<()> {
    let sealed = seal(&server_key(&s.files_dir)?, value)?;
    sqlx::query(
        "INSERT INTO user_ai_engine (user_id, engine, sealed, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id, engine) DO UPDATE SET sealed = excluded.sealed, updated_at = excluded.updated_at",
    )
    .bind(user)
    .bind(engine)
    .bind(sealed)
    .bind(now())
    .execute(&s.db)
    .await?;
    Ok(())
}

async fn account(s: &AppState, user: i64, engine: &str) -> AppResult<Option<String>> {
    let sealed: Option<Vec<u8>> = sqlx::query_scalar("SELECT sealed FROM user_ai_engine WHERE user_id = ? AND engine = ?")
        .bind(user)
        .bind(engine)
        .fetch_optional(&s.db)
        .await?;
    Ok(match sealed {
        Some(b) => Some(unseal(&server_key(&s.files_dir)?, &b).ok_or_else(|| bad("L'account non si legge più: collegalo di nuovo"))?),
        None => None,
    })
}

/// Accessi di Antigravity in corso: il collegamento di Google e il canale per il codice incollato.
struct Login {
    url: String,
    waiting: bool,
    error: Option<String>,
    code: Option<mpsc::UnboundedSender<String>>,
}

fn logins() -> MutexGuard<'static, HashMap<i64, Login>> {
    static L: OnceLock<Mutex<HashMap<i64, Login>>> = OnceLock::new();
    L.get_or_init(Default::default).lock().unwrap()
}

/// `GET /api/ai/server-engines`: motori sul server attivi? Quali account ha collegato la persona?
pub async fn status(State(s): State<AppState>, u: CurrentUser) -> AppResult<Json<Value>> {
    personal(&u)?;
    let linked: Vec<String> = sqlx::query_scalar("SELECT engine FROM user_ai_engine WHERE user_id = ?").bind(u.id).fetch_all(&s.db).await?;
    let login = logins().get(&u.id).map(|l| json!({ "url": l.url, "waiting": l.waiting, "error": l.error }));
    Ok(Json(json!({
        "available": address().is_some(),
        "claude_code": linked.iter().any(|e| e == "claude_code"),
        "agy": linked.iter().any(|e| e == "agy"),
        "agy_login": login,
    })))
}

#[derive(Deserialize)]
pub struct TokenBody {
    token: String,
}

/// Claude Code: il codice di `claude setup-token` (abbonamento della persona).
pub async fn put_claude(State(s): State<AppState>, u: CurrentUser, Json(b): Json<TokenBody>) -> AppResult<Json<Value>> {
    personal(&u)?;
    let t = b.token.trim();
    if t.starts_with("sk-ant-api") {
        return Err(bad("Questa è una chiave API: qui serve il codice di «claude setup-token» (abbonamento Claude)"));
    }
    if t.len() < 20 || t.len() > 4000 || !t.chars().all(|c| c.is_ascii_graphic()) {
        return Err(bad("Il codice non sembra giusto: incolla solo la riga che stampa «claude setup-token»"));
    }
    save_account(&s, u.id, "claude_code", t).await?;
    status(State(s), u).await
}

pub async fn delete_engine(State(s): State<AppState>, u: CurrentUser, Path(engine): Path<String>) -> AppResult<Json<Value>> {
    personal(&u)?;
    let e = engine_name(&engine)?;
    sqlx::query("DELETE FROM user_ai_engine WHERE user_id = ? AND engine = ?").bind(u.id).bind(e).execute(&s.db).await?;
    status(State(s), u).await
}

async fn connect() -> AppResult<TcpStream> {
    let addr = address().ok_or_else(off)?;
    let sock = tokio::time::timeout(Duration::from_secs(10), TcpStream::connect(&addr)).await.map_err(|_| mute())?.map_err(|_| mute())?;
    let _ = sock.set_nodelay(true);
    Ok(sock)
}

/// Antigravity: `agy login --no-browser` nel contenitore; restituisce il collegamento di Google e resta in attesa del
/// codice (`agy_code`) per 15 minuti.
pub async fn agy_login(State(s): State<AppState>, u: CurrentUser) -> AppResult<Json<Value>> {
    personal(&u)?;
    server_key(&s.files_dir)?;
    let sock = connect().await?;
    let (r, mut w) = sock.into_split();
    let req = json!({ "segreto": secret(), "tipo": "accesso", "motore": "antigravity", "persona": persona(&u) });
    w.write_all(format!("{req}\n").as_bytes()).await.map_err(|_| mute())?;
    let mut lines = BufReader::new(r).lines();
    let first =
        tokio::time::timeout(Duration::from_secs(60), lines.next_line()).await.map_err(|_| mute())?.ok().flatten().unwrap_or_default();
    let v: Value = serde_json::from_str(&first).unwrap_or(Value::Null);
    let Some(url) = v.get("url").and_then(Value::as_str).filter(|_| v["tipo"] == "accesso").map(String::from) else {
        let e = v.get("errore").and_then(Value::as_str).unwrap_or("Antigravity non ha dato il collegamento");
        return Err(AppError::Conflict(e.to_string()));
    };
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
    logins().insert(u.id, Login { url: url.clone(), waiting: false, error: None, code: Some(tx) });
    let user = u.id;
    tokio::spawn(async move {
        tokio::spawn(async move {
            while let Some(c) = rx.recv().await {
                if w.write_all(format!("{}\n", json!({ "codice": c })).as_bytes()).await.is_err() {
                    break;
                }
            }
        });
        let end = tokio::time::timeout(Duration::from_secs(17 * 60), lines.next_line())
            .await
            .ok()
            .and_then(|l| l.ok().flatten())
            .unwrap_or_default();
        let f: Value = serde_json::from_str(&end).unwrap_or(Value::Null);
        let result = match f.get("file").filter(|x| x.is_object()) {
            Some(file) => save_account(&s, user, "agy", &file.to_string()).await.map_err(|_| "Account non salvato".to_string()),
            None => Err(f.get("errore").and_then(Value::as_str).unwrap_or("Accesso non completato o scaduto").to_string()),
        };
        let mut l = logins();
        match result {
            Ok(()) => {
                l.remove(&user);
            }
            Err(e) => {
                l.insert(user, Login { url: String::new(), waiting: false, error: Some(e), code: None });
            }
        }
    });
    Ok(Json(json!({ "url": url })))
}

#[derive(Deserialize)]
pub struct CodeBody {
    code: String,
}

/// Il codice che Google mostra dopo l'accesso, incollato nell'app.
pub async fn agy_code(u: CurrentUser, Json(b): Json<CodeBody>) -> AppResult<Json<Value>> {
    personal(&u)?;
    let c = b.code.trim().to_string();
    if c.is_empty() || c.len() > 4000 {
        return Err(bad("Incolla il codice che Google ti ha mostrato"));
    }
    let mut l = logins();
    let login = l.get_mut(&u.id).ok_or_else(|| bad("Nessun accesso in corso: premi di nuovo «Collega»"))?;
    let tx = login.code.as_ref().ok_or_else(|| bad("L'accesso è scaduto: premi di nuovo «Collega»"))?;
    tx.send(c).map_err(|_| bad("L'accesso è scaduto: premi di nuovo «Collega»"))?;
    login.waiting = true;
    Ok(Json(json!({ "ok": true })))
}

/// `agy models` con l'account della persona.
pub async fn agy_models(State(s): State<AppState>, u: CurrentUser) -> AppResult<Json<Value>> {
    personal(&u)?;
    let file = account(&s, u.id, "agy").await?.ok_or_else(|| bad("Collega prima Antigravity"))?;
    let sock = connect().await?;
    let (r, mut w) = sock.into_split();
    let req = json!({ "segreto": secret(), "tipo": "modelli", "motore": "antigravity", "persona": persona(&u), "file": serde_json::from_str::<Value>(&file).unwrap_or(Value::Null) });
    w.write_all(format!("{req}\n").as_bytes()).await.map_err(|_| mute())?;
    let line = tokio::time::timeout(Duration::from_secs(45), BufReader::new(r).lines().next_line())
        .await
        .map_err(|_| mute())?
        .ok()
        .flatten()
        .unwrap_or_default();
    let v: Value = serde_json::from_str(&line).unwrap_or(Value::Null);
    if let Some(f) = v.get("file").filter(|x| x.is_object()) {
        let _ = save_account(&s, u.id, "agy", &f.to_string()).await;
    }
    if let Some(e) = v.get("errore").and_then(Value::as_str) {
        return Err(AppError::Conflict(e.to_string()));
    }
    Ok(Json(json!({ "models": v.get("modelli").cloned().unwrap_or(json!([])) })))
}

// ---------------------------------------------------------------- turni

struct Turn {
    user: i64,
    tools: Vec<Value>,
    out: mpsc::UnboundedSender<Value>,
}

fn turns() -> MutexGuard<'static, HashMap<String, Turn>> {
    static T: OnceLock<Mutex<HashMap<String, Turn>>> = OnceLock::new();
    T.get_or_init(Default::default).lock().unwrap()
}

/// Chiamate agli strumenti in attesa della risposta del client: id → (persona, canale).
fn calls() -> MutexGuard<'static, HashMap<String, (i64, oneshot::Sender<(String, bool)>)>> {
    static C: OnceLock<Mutex<HashMap<String, (i64, oneshot::Sender<(String, bool)>)>>> = OnceLock::new();
    C.get_or_init(Default::default).lock().unwrap()
}

#[derive(Deserialize)]
pub struct TurnBody {
    engine: String,
    conversation: String,
    prompt: String,
    #[serde(default)]
    system: String,
    #[serde(default)]
    model: String,
    #[serde(default)]
    effort: String,
    #[serde(default)]
    session: Option<String>,
    /// Strumenti offerti dal client (nome, descrizione, `inputSchema`): dipendono da modalità e fonti della persona.
    #[serde(default)]
    tools: Vec<Value>,
    /// Foto allegate al messaggio (ridotte dall'app): `{ media_type, data }` in base64.
    #[serde(default)]
    images: Vec<Value>,
}

/// Le foto valide per l'agente (`{ tipo, dati }`): al massimo 8, solo JPEG, PNG, GIF e WebP in base64.
fn images_for_agent(images: &[Value]) -> AppResult<Vec<Value>> {
    if images.len() > 8 {
        return Err(AppError::BadRequest("Al massimo 8 foto per messaggio".into()));
    }
    images
        .iter()
        .map(|i| {
            let tipo = i["media_type"].as_str().unwrap_or_default();
            let dati = i["data"].as_str().unwrap_or_default();
            let ok = matches!(tipo, "image/jpeg" | "image/png" | "image/gif" | "image/webp")
                && !dati.is_empty()
                && dati.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'+' | b'/' | b'='));
            if ok {
                Ok(json!({ "tipo": tipo, "dati": dati }))
            } else {
                Err(AppError::BadRequest("Foto non valida".into()))
            }
        })
        .collect()
}

fn safe_id(s: &str) -> String {
    let id: String = s.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').take(80).collect();
    if id.is_empty() {
        "chat".into()
    } else {
        id
    }
}

/// `POST /api/ai/turn`: un turno con un motore sul server. Risposta in righe JSON (`text`, `step`, `session`, `tool`,
/// `end`); a ogni `tool` il client esegue lo strumento e risponde con `POST /api/ai/turn/tool`. Chiudere la risposta
/// ferma il motore.
pub async fn turn(State(s): State<AppState>, u: CurrentUser, Json(b): Json<TurnBody>) -> AppResult<Response> {
    personal(&u)?;
    let engine = engine_name(&b.engine)?;
    if b.prompt.trim().is_empty() || b.prompt.len() > 200_000 || b.system.len() > 60_000 || b.tools.len() > 60 {
        return Err(bad("Richiesta all'assistente non valida"));
    }
    let acc = account(&s, u.id, engine).await?.ok_or_else(|| {
        bad(if engine == "agy" {
            "Collega prima il tuo account di Antigravity (Impostazioni → Assistente)"
        } else {
            "Collega prima il tuo Claude Code (Impostazioni → Assistente)"
        })
    })?;
    let images = images_for_agent(&b.images)?;
    let sock = connect().await?;
    let token = random(32);
    let (out, rx) = mpsc::unbounded_channel::<Value>();
    turns().insert(token.clone(), Turn { user: u.id, tools: b.tools.clone(), out: out.clone() });
    let req = json!({
        "segreto": secret(),
        "tipo": "turno",
        "persona": persona(&u),
        "conversazione": safe_id(&b.conversation),
        "motore": wire(engine),
        "sessione": b.session,
        "modello": b.model.trim(),
        "impegno": b.effort,
        "sistema": b.system,
        "testo": b.prompt,
        "immagini": images,
        "token": if engine == "claude_code" { acc.clone() } else { String::new() },
        "file": if engine == "agy" { serde_json::from_str::<Value>(&acc).unwrap_or(Value::Null) } else { Value::Null },
        "mcp": { "url": mcp_url(), "gettone": token },
    });
    let user = u.id;
    tokio::spawn(async move {
        let end = run(sock, req, &out).await;
        if let Some(f) = end.get("file").filter(|x| x.is_object()) {
            // agy può aver rinnovato il suo accesso: si risigilla.
            let _ = save_account(&s, user, engine, &f.to_string()).await;
        }
        turns().remove(&token);
        let mut end = end;
        if let Some(o) = end.as_object_mut() {
            o.remove("file");
        }
        // Consumi del turno (passi, token, contesto) e limiti del piano di Claude: questi si tengono per la persona.
        let usage = crate::ai::usage_from(&end["uso"], ["passi", "letti", "scritti", "contesto", "finestra"]);
        let limits = match crate::ai::limits_from(&end["limiti"]) {
            Some(l) => crate::ai::save_limits(&s, user, &l).await.unwrap_or(Value::Null),
            None => Value::Null,
        };
        let _ = out.send(json!({ "t": "end", "text": end["testo"], "session": end["sessione"], "error": end["errore"], "usage": usage, "limits": limits }));
    });
    let stream = futures_util::stream::unfold(rx, |mut rx| async move {
        let v = rx.recv().await?;
        let done = v["t"] == "end";
        let line = Bytes::from(format!("{v}\n"));
        Some((Ok::<_, std::convert::Infallible>(line), if done { closed(rx) } else { rx }))
    });
    Ok(Response::builder()
        .header(header::CONTENT_TYPE, "application/x-ndjson")
        .header(header::CACHE_CONTROL, "no-store")
        .header("x-accel-buffering", "no")
        .body(Body::from_stream(stream))
        .map_err(|e| AppError::Internal(e.into()))?
        .into_response())
}

/// Dopo `end` il flusso finisce: un ricevitore già chiuso.
fn closed(mut rx: mpsc::UnboundedReceiver<Value>) -> mpsc::UnboundedReceiver<Value> {
    rx.close();
    while rx.try_recv().is_ok() {}
    rx
}

/// Il turno nel contenitore: righe avanti e indietro finché arriva `fine`, il client chiude o scade il tempo.
async fn run(sock: TcpStream, req: Value, out: &mpsc::UnboundedSender<Value>) -> Value {
    let fail = |e: &str| json!({ "errore": e });
    let (r, mut w) = sock.into_split();
    if w.write_all(format!("{req}\n").as_bytes()).await.is_err() {
        return fail("Il servizio dell'agente sul server non risponde");
    }
    drop(req);
    let mut lines = BufReader::new(r).lines();
    let deadline = tokio::time::Instant::now() + TURN_LIMIT;
    loop {
        tokio::select! {
            _ = out.closed() => {
                let _ = w.shutdown().await;
                return fail("Interrotto.");
            }
            _ = tokio::time::sleep_until(deadline) => {
                let _ = w.shutdown().await;
                return fail("Il motore non ha finito entro 25 minuti: interrotto.");
            }
            l = lines.next_line() => {
                let Ok(Some(line)) = l else { return fail("La connessione con l'agente sul server si è interrotta") };
                let Ok(e) = serde_json::from_str::<Value>(&line) else { continue };
                match e["tipo"].as_str().unwrap_or("") {
                    "sessione" => { let _ = out.send(json!({ "t": "session", "id": e["id"] })); }
                    "testo" => { let _ = out.send(json!({ "t": "text", "text": e["testo"] })); }
                    "passo" => { let _ = out.send(json!({ "t": "step", "name": e["nome"], "detail": e["dettaglio"] })); }
                    "fine" => return e,
                    _ => {}
                }
            }
        }
    }
}

#[derive(Deserialize)]
pub struct ToolResult {
    call_id: String,
    text: String,
    #[serde(default)]
    is_error: bool,
}

/// `POST /api/ai/turn/tool`: l'esito di uno strumento eseguito dal client.
pub async fn tool_result(u: CurrentUser, Json(b): Json<ToolResult>) -> AppResult<Json<Value>> {
    personal(&u)?;
    let mut c = calls();
    match c.get(&b.call_id) {
        Some((owner, _)) if *owner == u.id => {
            if let Some((_, tx)) = c.remove(&b.call_id) {
                let _ = tx.send((b.text, b.is_error));
            }
            Ok(Json(json!({ "ok": true })))
        }
        _ => Err(bad("Richiesta scaduta")),
    }
}

/// `POST /api/ai/mcp`: server MCP per il motore del turno (gettone del turno, niente sessione).
pub async fn mcp(h: HeaderMap, body: String) -> Response {
    let token =
        h.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("Bearer ")).map(str::trim).unwrap_or("");
    let turn = if token.is_empty() { None } else { turns().get(token).map(|t| (t.user, t.tools.clone(), t.out.clone())) };
    let Some((user, tools, out)) = turn else {
        return (StatusCode::UNAUTHORIZED, "turno finito o gettone sbagliato").into_response();
    };
    let Ok(req) = serde_json::from_str::<Value>(&body) else {
        return Json(json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32700, "message": "JSON non valido" } })).into_response();
    };
    let Some(id) = req.get("id").cloned() else { return StatusCode::ACCEPTED.into_response() };
    let p = req.get("params").cloned().unwrap_or(Value::Null);
    let result: Result<Value, (i64, String)> = match req["method"].as_str().unwrap_or("") {
        "initialize" => Ok(json!({
            "protocolVersion": p["protocolVersion"].as_str().unwrap_or("2025-06-18"),
            "capabilities": { "tools": {} },
            "serverInfo": { "name": "easyflow", "version": env!("CARGO_PKG_VERSION") },
        })),
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({ "tools": tools })),
        "tools/call" => {
            let name = p["name"].as_str().unwrap_or("").to_string();
            let args = p.get("arguments").cloned().unwrap_or(json!({}));
            let call_id = random(12);
            let (tx, rx) = oneshot::channel();
            calls().insert(call_id.clone(), (user, tx));
            let (text, is_error) = if out.send(json!({ "t": "tool", "call_id": call_id, "name": name, "arguments": args })).is_err() {
                ("La persona ha chiuso la chat".to_string(), true)
            } else {
                match tokio::time::timeout(TOOL_LIMIT, rx).await {
                    Ok(Ok(r)) => r,
                    _ => ("Nessuna risposta dall'app (chat chiusa o conferma non data)".to_string(), true),
                }
            };
            calls().remove(&call_id);
            Ok(json!({ "content": [{ "type": "text", "text": text }], "isError": is_error }))
        }
        m => Err((-32601, format!("Metodo sconosciuto: {m}"))),
    };
    match result {
        Ok(r) => Json(json!({ "jsonrpc": "2.0", "id": id, "result": r })).into_response(),
        Err((code, msg)) => Json(json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": msg } })).into_response(),
    }
}

/// `DELETE /api/ai/server-engines/claude_code` (la rotta con il nome esatto ha la precedenza su `{engine}`).
pub async fn delete_claude(s: State<AppState>, u: CurrentUser) -> AppResult<Json<Value>> {
    delete_engine(s, u, Path("claude_code".into())).await
}
