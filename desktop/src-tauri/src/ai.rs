//! Motori dell'assistente che girano su questo PC: Claude Code (`claude -p`) e Antigravity (`agy --print`), con
//! l'abbonamento di chi li usa. Come in EasyIsland: un processo per turno, `--output-format stream-json`, la
//! conversazione ripresa con `--resume` / `--conversation`.
//!
//! I dati di EasyFlow arrivano a questi motori da un server MCP dell'app: un ponte su 127.0.0.1 (porta casuale, chiave
//! casuale scritta in `%APPDATA%\EasyFlow\mcp-bridge.json`) che gira ogni chiamata all'interfaccia, dove gli strumenti
//! dell'assistente (`web/src/lib/ai/tools.ts`) lavorano sulla copia locale con le stesse regole e conferme. Così
//! funziona anche con la VPS spenta. Il motore lancia `EasyFlow.exe --mcp-bridge`, che collega il suo stdin/stdout al
//! ponte (`bridge_main`).

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Mutex, OnceLock},
    time::Duration,
};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
    sync::oneshot,
};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const NAME: &str = "easyflow";
const TURN_LIMIT: Duration = Duration::from_secs(30 * 60);
const TOOL_LIMIT: Duration = Duration::from_secs(15 * 60);

// ---------------------------------------------------------------- stato condiviso

struct Bridge {
    tools: Vec<Value>,
    pending: HashMap<u64, oneshot::Sender<(String, bool)>>,
    next: u64,
    app: Option<AppHandle>,
}

fn bridge() -> &'static Mutex<Bridge> {
    static B: OnceLock<Mutex<Bridge>> = OnceLock::new();
    B.get_or_init(|| Mutex::new(Bridge { tools: Vec::new(), pending: HashMap::new(), next: 1, app: None }))
}

fn data_dir() -> PathBuf {
    std::env::var_os("APPDATA").map(PathBuf::from).unwrap_or_else(std::env::temp_dir).join("EasyFlow")
}

fn bridge_file() -> PathBuf {
    data_dir().join("mcp-bridge.json")
}

/// Cartella di lavoro dei motori: vuota, così non leggono file a caso del PC.
fn work_dir() -> PathBuf {
    let d = data_dir().join("assistente");
    let _ = std::fs::create_dir_all(&d);
    d
}

fn random_hex(n: usize) -> String {
    // Senza dipendenze in più: tempo, indirizzi e id del processo mescolati con l'hasher casuale della libreria.
    use std::hash::{BuildHasher, Hasher};
    let mut out = String::new();
    while out.len() < n {
        let mut h = std::collections::hash_map::RandomState::new().build_hasher();
        h.write_u128(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
        h.write_u32(std::process::id());
        h.write_usize(out.len());
        out.push_str(&format!("{:016x}", h.finish()));
    }
    out.truncate(n);
    out
}

// ---------------------------------------------------------------- ponte MCP (lato app)

/// All'avvio dell'app: ascolta su 127.0.0.1 e scrive porta e chiave per `--mcp-bridge`.
pub fn start(app: AppHandle) {
    bridge().lock().unwrap().app = Some(app);
    tauri::async_runtime::spawn(async move {
        let Ok(listener) = TcpListener::bind("127.0.0.1:0").await else { return };
        let Ok(addr) = listener.local_addr() else { return };
        let token = random_hex(48);
        let _ = std::fs::create_dir_all(data_dir());
        let _ = std::fs::write(bridge_file(), json!({ "port": addr.port(), "token": token }).to_string());
        loop {
            let Ok((sock, peer)) = listener.accept().await else { continue };
            if !peer.ip().is_loopback() {
                continue;
            }
            let token = token.clone();
            tauri::async_runtime::spawn(async move {
                let _ = serve(sock, &token).await;
            });
        }
    });
}

async fn serve(sock: tokio::net::TcpStream, token: &str) -> std::io::Result<()> {
    let (r, mut w) = sock.into_split();
    let mut lines = BufReader::new(r).lines();
    // Prima riga: la chiave del ponte; altrimenti si chiude.
    match tokio::time::timeout(Duration::from_secs(5), lines.next_line()).await {
        Ok(Ok(Some(l))) if l.trim() == token => {}
        _ => return Ok(()),
    }
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<String>();
    let writer = tauri::async_runtime::spawn(async move {
        while let Some(line) = rx.recv().await {
            if w.write_all(line.as_bytes()).await.is_err() || w.write_all(b"\n").await.is_err() {
                break;
            }
        }
    });
    while let Some(line) = lines.next_line().await? {
        let Ok(req) = serde_json::from_str::<Value>(&line) else { continue };
        let tx = tx.clone();
        // Ogni richiesta per conto suo: una conferma in attesa non blocca le altre.
        tauri::async_runtime::spawn(async move {
            if let Some(resp) = handle(req).await {
                let _ = tx.send(resp.to_string());
            }
        });
    }
    drop(tx);
    let _ = writer.await;
    Ok(())
}

async fn handle(req: Value) -> Option<Value> {
    let id = req.get("id").cloned()?; // le notifiche non hanno risposta
    let method = req["method"].as_str().unwrap_or("");
    let result = match method {
        "initialize" => Ok(json!({
            "protocolVersion": req.pointer("/params/protocolVersion").and_then(Value::as_str).unwrap_or("2025-06-18"),
            "capabilities": { "tools": {} },
            "serverInfo": { "name": NAME, "version": env!("CARGO_PKG_VERSION") },
            "instructions": "Strumenti di EasyFlow della persona che usa l'app: lavori e cose da fare, la giornata, progetti e traguardi, attività, ore, clienti, panoramiche e carico del team, ticket di Zammad (lettura, risposte e stato), calendario, email (solo lettura) e To Do. Prima di modifiche a più elementi o di eliminazioni riassumi cosa farai e chiedi conferma.",
        })),
        "ping" => Ok(json!({})),
        "tools/list" => {
            let tools = bridge().lock().unwrap().tools.clone();
            Ok(json!({ "tools": tools }))
        }
        "tools/call" => {
            let name = req.pointer("/params/name").and_then(Value::as_str).unwrap_or("").to_string();
            let args = req.pointer("/params/arguments").cloned().unwrap_or(json!({}));
            let (text, is_error) = call_tool(&name, args).await;
            Ok(json!({ "content": [{ "type": "text", "text": text }], "isError": is_error }))
        }
        _ => Err(json!({ "code": -32601, "message": format!("metodo sconosciuto: {method}") })),
    };
    Some(match result {
        Ok(r) => json!({ "jsonrpc": "2.0", "id": id, "result": r }),
        Err(e) => json!({ "jsonrpc": "2.0", "id": id, "error": e }),
    })
}

/// Gira la chiamata all'interfaccia (evento `ai-tool-call`) e aspetta `ai_tool_result`.
async fn call_tool(name: &str, args: Value) -> (String, bool) {
    let (tx, rx) = oneshot::channel();
    let (app, call_id) = {
        let mut b = bridge().lock().unwrap();
        let id = b.next;
        b.next += 1;
        b.pending.insert(id, tx);
        (b.app.clone(), id)
    };
    let Some(app) = app else { return ("EasyFlow non è pronto".into(), true) };
    if app.emit("ai-tool-call", json!({ "call_id": call_id, "name": name, "arguments": args })).is_err() {
        bridge().lock().unwrap().pending.remove(&call_id);
        return ("EasyFlow non è pronto".into(), true);
    }
    match tokio::time::timeout(TOOL_LIMIT, rx).await {
        Ok(Ok(r)) => r,
        _ => {
            bridge().lock().unwrap().pending.remove(&call_id);
            ("Nessuna risposta da EasyFlow (finestra chiusa o conferma non data)".into(), true)
        }
    }
}

/// L'interfaccia dice quali strumenti offre (dipendono dalla persona e dalla modalità).
#[tauri::command]
pub fn ai_tools_register(tools: Vec<Value>) {
    bridge().lock().unwrap().tools = tools;
}

#[tauri::command]
pub fn ai_tool_result(call_id: u64, text: String, is_error: bool) {
    if let Some(tx) = bridge().lock().unwrap().pending.remove(&call_id) {
        let _ = tx.send((text, is_error));
    }
}

// ---------------------------------------------------------------- ponte MCP (lato motore)

/// `EasyFlow.exe --mcp-bridge`: collega stdin/stdout del motore al ponte dell'app. Senza Tauri e senza finestre.
pub fn bridge_main() -> ! {
    use std::io::{BufRead, Write};
    let code = (|| -> Result<(), String> {
        let cfg: Value = serde_json::from_str(&std::fs::read_to_string(bridge_file()).map_err(|_| "EasyFlow non è aperto su questo PC")?)
            .map_err(|e| e.to_string())?;
        let port = cfg["port"].as_u64().ok_or("configurazione del ponte non valida")? as u16;
        let token = cfg["token"].as_str().ok_or("configurazione del ponte non valida")?;
        let mut sock = std::net::TcpStream::connect(("127.0.0.1", port)).map_err(|_| "EasyFlow non è aperto su questo PC")?;
        sock.write_all(format!("{token}\n").as_bytes()).map_err(|e| e.to_string())?;
        let mut back = sock.try_clone().map_err(|e| e.to_string())?;
        let reader = std::thread::spawn(move || {
            let mut out = std::io::stdout().lock();
            let _ = std::io::copy(&mut back, &mut out);
        });
        for line in std::io::stdin().lock().lines() {
            let Ok(line) = line else { break };
            if sock.write_all(line.as_bytes()).and_then(|_| sock.write_all(b"\n")).is_err() {
                break;
            }
        }
        let _ = sock.shutdown(std::net::Shutdown::Write);
        let _ = reader.join();
        Ok(())
    })();
    if let Err(e) = code {
        let _ = writeln!(std::io::stderr(), "EasyFlow: {e}");
        std::process::exit(1);
    }
    std::process::exit(0)
}

// ---------------------------------------------------------------- dove sono i motori

fn find_on_path(stem: &str) -> Option<PathBuf> {
    let exts = std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".into());
    let dirs = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&dirs) {
        for ext in exts.split(';').filter(|e| !e.is_empty()) {
            let c = dir.join(format!("{stem}{}", ext.to_lowercase()));
            if c.is_file() {
                return Some(c);
            }
        }
    }
    None
}

/// `claude`: sul PATH, poi le cartelle dell'installer e di npm (un'app avviata al login può non avere il PATH completo).
fn find_claude() -> Option<PathBuf> {
    if let Some(p) = find_on_path("claude") {
        return Some(p);
    }
    let home = std::env::var_os("USERPROFILE").map(PathBuf::from);
    let appdata = std::env::var_os("APPDATA").map(PathBuf::from);
    [home.map(|h| h.join(".local").join("bin").join("claude.exe")), appdata.map(|a| a.join("npm").join("claude.cmd"))]
        .into_iter()
        .flatten()
        .find(|p| p.is_file())
}

/// `agy`: dove lo mette il suo installer (`%LOCALAPPDATA%\agy\bin`), altrimenti sul PATH.
fn find_agy() -> Option<PathBuf> {
    if let Some(local) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from) {
        for p in [local.join("agy").join("bin").join("agy.exe"), local.join("Antigravity").join("agy.exe")] {
            if p.is_file() {
                return Some(p);
            }
        }
    }
    find_on_path("agy")
}

fn command(exe: &Path) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(exe);
    cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true).current_dir(work_dir());
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

fn this_exe() -> String {
    std::env::current_exe().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default()
}

#[derive(Serialize)]
pub struct Engines {
    claude: Option<String>,
    agy: Option<String>,
    /// EasyFlow è tra i server MCP di Antigravity (e punta a questa installazione).
    agy_linked: bool,
}

#[tauri::command]
pub async fn ai_engines() -> Engines {
    let agy = find_agy();
    let agy_linked = match &agy {
        Some(exe) => agy_run(exe, &["mcp", "list"]).await.map(|l| linked_in(&l)).unwrap_or(false),
        None => false,
    };
    Engines {
        claude: find_claude().map(|p| p.to_string_lossy().into_owned()),
        agy: agy.map(|p| p.to_string_lossy().into_owned()),
        agy_linked,
    }
}

fn linked_in(list: &str) -> bool {
    let norm = |s: &str| s.replace('/', "\\").to_lowercase();
    let list = norm(list);
    list.lines().any(|l| l.contains(NAME)) && list.contains(&norm(&this_exe()))
}

async fn agy_run(exe: &Path, args: &[&str]) -> Result<String, String> {
    let out = tokio::time::timeout(Duration::from_secs(30), command(exe).args(args).output())
        .await
        .map_err(|_| "Antigravity non ha risposto in tempo".to_string())?
        .map_err(|e| e.to_string())?;
    let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    if out.status.success() {
        Ok(text)
    } else {
        Err(text.trim().chars().take(300).collect())
    }
}

/// `agy models`: i nomi che accetta `--model`.
#[tauri::command]
pub async fn ai_agy_models() -> Result<Vec<String>, String> {
    let exe = find_agy().ok_or("Antigravity (agy) non è installato su questo PC")?;
    let text = agy_run(&exe, &["models"]).await?;
    let mut list: Vec<String> = text
        .lines()
        .filter_map(|l| {
            let w = l.trim().trim_start_matches(['*', '-', '•', '>', ' ']).split_whitespace().next()?;
            let ok =
                w.len() >= 3 && w.contains('-') && w.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || "-._/:".contains(c));
            ok.then(|| w.to_string())
        })
        .collect();
    list.dedup();
    Ok(list)
}

/// Aggiunge (o toglie) EasyFlow tra i server MCP di Antigravity, dopo una copia datata di `mcp_config.json`
/// (agy non ha un'opzione per un solo turno). Restituisce il percorso della copia ("" se non c'era il file).
#[tauri::command]
pub async fn ai_agy_link(install: bool) -> Result<String, String> {
    let exe = find_agy().ok_or("Antigravity (agy) non è installato su questo PC")?;
    let cfg = std::env::var_os("USERPROFILE").map(|h| PathBuf::from(h).join(".gemini").join("config").join("mcp_config.json"));
    let backup = match cfg.filter(|p| std::fs::metadata(p).is_ok_and(|m| m.len() > 0)) {
        Some(p) => {
            let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
            let copy = p.with_file_name(format!("mcp_config.json.bak-easyflow-{stamp}"));
            std::fs::copy(&p, &copy).map_err(|e| format!("Copia di sicurezza non riuscita: {e}"))?;
            copy.to_string_lossy().into_owned()
        }
        None => String::new(),
    };
    let list = agy_run(&exe, &["mcp", "list"]).await.unwrap_or_default();
    if list.lines().any(|l| l.to_lowercase().contains(NAME)) {
        agy_run(&exe, &["mcp", "remove", NAME]).await?;
    }
    if install {
        let me = this_exe();
        agy_run(&exe, &["mcp", "add", NAME, &me, "--mcp-bridge"]).await?;
    }
    Ok(backup)
}

// ---------------------------------------------------------------- Claude Code e Claude per desktop

/// Copia datata accanto al file (se c'è e non è vuoto). Restituisce il percorso della copia, "" se non serviva.
fn backup_file(p: &Path) -> Result<String, String> {
    if !std::fs::metadata(p).is_ok_and(|m| m.len() > 0) {
        return Ok(String::new());
    }
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let copy = p.with_file_name(format!("{name}.bak-easyflow-{stamp}"));
    std::fs::copy(p, &copy).map_err(|e| format!("Copia di sicurezza di {name} non riuscita: {e}"))?;
    Ok(copy.to_string_lossy().into_owned())
}

/// `~/.claude.json`: lì Claude Code tiene i server MCP «per l'utente» (validi in ogni cartella).
fn claude_code_config() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE").map(|h| PathBuf::from(h).join(".claude.json"))
}

/// Le cartelle di Claude per desktop presenti su questo PC: quella normale (%APPDATA%\Claude) e, per l'installazione
/// dallo Store, quella del pacchetto. Vuoto se l'app non è installata.
fn claude_desktop_dirs() -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Some(a) = std::env::var_os("APPDATA").map(PathBuf::from) {
        let d = a.join("Claude");
        if d.is_dir() {
            out.push(d);
        }
    }
    if let Some(l) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from) {
        if let Ok(rd) = std::fs::read_dir(l.join("Packages")) {
            for e in rd.flatten() {
                // Il nome del pacchetto cambia a seconda dell'installazione: basta che contenga «claude» e che
                // dentro ci sia la cartella di Claude per desktop.
                if e.file_name().to_string_lossy().to_lowercase().contains("claude") {
                    let d = e.path().join("LocalCache").join("Roaming").join("Claude");
                    if d.is_dir() {
                        out.push(d);
                    }
                }
            }
        }
        // Le versioni recenti dello Store tengono i dati (configurazione compresa) in %LOCALAPPDATA%\Claude-Data\<pacchetto>.
        if let Ok(rd) = std::fs::read_dir(l.join("Claude-Data")) {
            for e in rd.flatten() {
                if e.file_name().to_string_lossy().to_lowercase().contains("claude") && e.path().is_dir() {
                    out.push(e.path());
                }
            }
        }
    }
    out
}

/// Il file di configurazione nomina EasyFlow con il ponte di questa installazione?
fn config_links_here(p: &Path) -> bool {
    let Ok(text) = std::fs::read_to_string(p) else { return false };
    let Ok(v) = serde_json::from_str::<Value>(&text) else { return false };
    let norm = |s: &str| s.replace('/', "\\").to_lowercase();
    v["mcpServers"][NAME]["command"].as_str().is_some_and(|c| norm(c) == norm(&this_exe()))
}

#[derive(Serialize)]
pub struct ClaudeLink {
    /// Claude Code: null se non è installato, altrimenti se EasyFlow è tra i suoi server MCP.
    code: Option<bool>,
    /// Claude per desktop: null se non è installato, altrimenti se EasyFlow è nella sua configurazione.
    desktop: Option<bool>,
}

#[tauri::command]
pub async fn ai_claude_status() -> ClaudeLink {
    let code = find_claude().map(|_| claude_code_config().is_some_and(|p| config_links_here(&p)));
    let dirs = claude_desktop_dirs();
    let desktop = (!dirs.is_empty()).then(|| dirs.iter().all(|d| config_links_here(&d.join("claude_desktop_config.json"))));
    ClaudeLink { code, desktop }
}

/// Aggiunge (o toglie) EasyFlow a Claude Code (`claude mcp add --scope user`) e a Claude per desktop
/// (`claude_desktop_config.json`), dopo una copia datata di ogni file che cambia. Restituisce le copie fatte.
#[tauri::command]
pub async fn ai_claude_link(install: bool) -> Result<Vec<String>, String> {
    let mut copies = Vec::new();
    let me = this_exe();
    if let Some(exe) = find_claude() {
        if let Some(cfg) = claude_code_config() {
            let copy = backup_file(&cfg)?;
            if !copy.is_empty() {
                copies.push(copy);
            }
        }
        // Prima si toglie quello che c'era (anche di un'altra installazione), poi si aggiunge quello giusto.
        let _ = claude_run(&exe, &["mcp", "remove", "--scope", "user", NAME]).await;
        if install {
            claude_run(&exe, &["mcp", "add", "--scope", "user", NAME, "--", &me, "--mcp-bridge"]).await?;
        }
    }
    for dir in claude_desktop_dirs() {
        let p = dir.join("claude_desktop_config.json");
        let mut v: Value = match std::fs::read_to_string(&p) {
            Ok(t) if !t.trim().is_empty() => {
                serde_json::from_str(&t).map_err(|e| format!("{} non è un JSON valido ({e}): non lo tocco", p.display()))?
            }
            _ => json!({}),
        };
        if !v.is_object() {
            return Err(format!("{} non ha la forma attesa: non lo tocco", p.display()));
        }
        let copy = backup_file(&p)?;
        if !copy.is_empty() {
            copies.push(copy);
        }
        if !v["mcpServers"].is_object() {
            v["mcpServers"] = json!({});
        }
        let servers = v["mcpServers"].as_object_mut().expect("oggetto");
        servers.remove(NAME);
        if install {
            servers.insert(NAME.into(), json!({ "command": me, "args": ["--mcp-bridge"] }));
        }
        let text = serde_json::to_string_pretty(&v).map_err(|e| e.to_string())?;
        std::fs::write(&p, text).map_err(|e| format!("Scrittura di {} non riuscita: {e}", p.display()))?;
    }
    Ok(copies)
}

#[derive(Serialize)]
pub struct DiagLine {
    /// true = a posto, false = problema, null = informazione.
    ok: Option<bool>,
    text: String,
}

#[derive(Serialize)]
pub struct ClaudeDiag {
    lines: Vec<DiagLine>,
    /// Cosa fare, in ordine.
    advice: Vec<String>,
}

/// Da quanto tempo è stato modificato il file, a parole («3 min fa»). None se non c'è.
fn modified_ago(p: &Path) -> Option<(std::time::SystemTime, String)> {
    let t = std::fs::metadata(p).and_then(|m| m.modified()).ok()?;
    let s = std::time::SystemTime::now().duration_since(t).map(|d| d.as_secs()).unwrap_or(0);
    let txt = match s {
        0..=59 => "pochi secondi fa".to_string(),
        60..=3599 => format!("{} min fa", s / 60),
        3600..=86_399 => format!("{} ore fa", s / 3600),
        _ => format!("{} giorni fa", s / 86_400),
    };
    Some((t, txt))
}

/// Le ultime `n` righe di un file di testo (accorciate), vuoto se non si legge.
fn tail(p: &Path, n: usize, filter: Option<&str>) -> Vec<String> {
    let Ok(text) = std::fs::read_to_string(p) else { return Vec::new() };
    let rows: Vec<&str> = text.lines().filter(|l| filter.is_none_or(|f| l.to_lowercase().contains(f))).collect();
    rows[rows.len().saturating_sub(n)..].iter().map(|l| l.chars().take(300).collect()).collect()
}

/// Processi di Claude e pacchetti dello Store, chiesti a PowerShell (solo lettura, senza finestra).
async fn claude_processes_and_packages() -> (Vec<String>, Vec<(String, String)>) {
    let ps = std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("C:\\Windows"))
        .join("System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    let script = "$ErrorActionPreference='SilentlyContinue'; \
        $p=@(Get-Process -Name claude | % { $_.Path } | ? { $_ } | Sort-Object -Unique); \
        $k=@(Get-AppxPackage -Name *claude* | % { @{name=$_.Name; family=$_.PackageFamilyName} }); \
        @{procs=$p; pkgs=$k} | ConvertTo-Json -Compress -Depth 4";
    let run = command(&ps).args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script]).output();
    let Ok(Ok(out)) = tokio::time::timeout(Duration::from_secs(20), run).await else { return (Vec::new(), Vec::new()) };
    let v: Value = serde_json::from_slice(&out.stdout).unwrap_or(Value::Null);
    let list = |x: &Value| match x {
        Value::Array(a) => a.clone(),
        Value::Null => Vec::new(),
        other => vec![other.clone()],
    };
    let procs = list(&v["procs"]).iter().filter_map(|p| p.as_str().map(String::from)).collect();
    let pkgs = list(&v["pkgs"])
        .iter()
        .filter_map(|p| Some((p["name"].as_str()?.to_string(), p["family"].as_str()?.to_string())))
        .collect();
    (procs, pkgs)
}

/// Controllo del collegamento con Claude per desktop su questo PC: quale Claude è installato e se è aperto, quali file
/// di configurazione legge e se nominano EasyFlow, se Claude ha provato ad avviare il ponte e cosa ha scritto nel suo
/// registro. Solo lettura: non cambia nulla.
#[tauri::command]
pub async fn ai_claude_diagnose() -> ClaudeDiag {
    let mut lines = Vec::new();
    let mut advice: Vec<String> = Vec::new();
    let mut push = |ok: Option<bool>, text: String| lines.push(DiagLine { ok, text });
    let me = this_exe();
    let norm = |s: &str| s.replace('/', "\\").to_lowercase();

    push(None, format!("EasyFlow: {me}"));
    let tools = bridge().lock().unwrap().tools.len();
    if tools == 0 {
        push(Some(false), "L'assistente di EasyFlow è spento o manca l'accesso: Claude non riceverebbe strumenti".into());
        advice.push("Accendi l'assistente in Impostazioni → Assistente e lascia EasyFlow aperto.".into());
    } else {
        push(Some(true), format!("EasyFlow offre {tools} strumenti a Claude"));
    }

    let (procs, pkgs) = claude_processes_and_packages().await;
    let code_exe = find_claude().map(|p| norm(&p.to_string_lossy()));
    // Claude per desktop lancia anche delle copie di Claude Code (in Claude-Data\…\claude-code): non contano.
    let desktop_procs: Vec<&String> = procs
        .iter()
        .filter(|p| {
            let n = norm(p);
            Some(&n) != code_exe.as_ref() && !["\\.local\\bin\\", "\\claude-code\\", "\\npm\\"].iter().any(|x| n.contains(x))
        })
        .collect();
    for (name, family) in &pkgs {
        push(None, format!("Claude installato dallo Store: {name} ({family})"));
    }
    if desktop_procs.is_empty() {
        push(None, "Claude per desktop non è aperto".into());
    } else {
        for p in &desktop_procs {
            push(None, format!("Claude per desktop è aperto: {p}"));
        }
    }

    let mut dirs = claude_desktop_dirs();
    if let Some(l) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from) {
        for (_, family) in &pkgs {
            let d = l.join("Packages").join(family).join("LocalCache").join("Roaming").join("Claude");
            if d.is_dir() && !dirs.contains(&d) {
                dirs.push(d);
                push(Some(false), format!("La cartella dello Store {family} sfugge al collegamento automatico"));
            }
        }
    }
    if dirs.is_empty() && pkgs.is_empty() && desktop_procs.is_empty() {
        push(Some(false), "Claude per desktop non risulta installato su questo PC".into());
        advice.push("Installa Claude per desktop da claude.ai/download, aprilo una volta e poi premi «Collega a Claude».".into());
        return ClaudeDiag { lines, advice };
    }

    let mut not_linked = false;
    let mut stale = false;
    let mut tried = false;
    for d in &dirs {
        let cfg = d.join("claude_desktop_config.json");
        let cfg_time = modified_ago(&cfg);
        let when = cfg_time.as_ref().map(|(_, t)| format!(", modificato {t}")).unwrap_or_default();
        match std::fs::read_to_string(&cfg).map(|t| serde_json::from_str::<Value>(&t)) {
            Err(_) => {
                not_linked = true;
                push(Some(false), format!("{} non c'è", cfg.display()));
            }
            Ok(Err(e)) => {
                push(Some(false), format!("{} non è un JSON valido ({e})", cfg.display()));
                advice.push(format!("Correggi o svuota {}: Claude non riesce a leggerlo.", cfg.display()));
            }
            Ok(Ok(v)) => match v["mcpServers"][NAME]["command"].as_str() {
                Some(c) if norm(c) == norm(&me) => push(Some(true), format!("{} nomina EasyFlow{when}", cfg.display())),
                Some(c) => {
                    not_linked = true;
                    push(Some(false), format!("{} nomina un'altra copia di EasyFlow ({c}){when}", cfg.display()));
                }
                None => {
                    not_linked = true;
                    push(Some(false), format!("{} non nomina EasyFlow{when}", cfg.display()));
                }
            },
        }
        let logs = d.join("logs");
        let server_log = logs.join(format!("mcp-server-{NAME}.log"));
        match modified_ago(&server_log) {
            Some((t, ago)) => {
                tried = true;
                if cfg_time.as_ref().is_some_and(|(c, _)| *c > t) {
                    stale = true;
                }
                push(None, format!("Claude ha provato ad avviare EasyFlow {ago}. Ultime righe del registro:"));
                for l in tail(&server_log, 8, None) {
                    push(None, format!("    {l}"));
                }
            }
            None => {
                let mentions = tail(&logs.join("mcp.log"), 6, Some(NAME));
                if mentions.is_empty() {
                    push(None, format!("Nessuna traccia di EasyFlow nei registri di Claude in {}", logs.display()));
                } else {
                    tried = true;
                    push(None, "Nel registro mcp.log di Claude:".into());
                    for l in mentions {
                        push(None, format!("    {l}"));
                    }
                }
            }
        }
    }

    let running = !desktop_procs.is_empty();
    if not_linked {
        if running {
            advice.push("Chiudi Claude del tutto: tasto destro sull'icona vicino all'orologio → Esci (la X lo lascia aperto).".into());
        }
        advice.push("Premi «Collega a Claude», poi riapri Claude.".into());
    } else if !tried || stale {
        advice.push(if running {
            "La configurazione è a posto ma Claude non l'ha ancora riletta: chiudilo del tutto (tasto destro sull'icona vicino all'orologio → Esci) e riaprilo.".into()
        } else {
            "La configurazione è a posto: apri Claude per desktop.".into()
        });
    } else {
        advice.push(
            "Claude legge la configurazione e prova ad avviare EasyFlow: se il connettore non compare, il motivo è nelle righe del registro qui sopra.".into(),
        );
    }
    ClaudeDiag { lines, advice }
}

async fn claude_run(exe: &Path, args: &[&str]) -> Result<String, String> {
    let out = tokio::time::timeout(Duration::from_secs(60), command(exe).args(args).output())
        .await
        .map_err(|_| "Claude Code non ha risposto in tempo".to_string())?
        .map_err(|e| e.to_string())?;
    let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    if out.status.success() {
        Ok(text)
    } else {
        Err(format!("Claude Code: {}", text.trim().chars().take(300).collect::<String>()))
    }
}

// ---------------------------------------------------------------- un turno

#[derive(Serialize)]
pub struct TurnReply {
    text: String,
    session: Option<String>,
    /// Consumo del turno di Claude Code: `{ steps, read, out, context, window }`.
    usage: Option<Value>,
    /// `rate_limit_info` di Claude Code (limiti del piano), così com'è: il client lo manda al server.
    limits: Option<Value>,
}

/// Il consumo di un turno di Claude Code dai suoi eventi, come l'agente sul server (agente/servizio.mjs `contatore`):
/// i passi (una richiesta ciascuno, che rilegge tutta la conversazione), i token letti e scritti, il contesto dopo
/// l'ultimo passo e la finestra del modello.
#[derive(Default)]
struct Usage {
    steps: u64,
    read: u64,
    out: u64,
    last_in: u64,
    last_out: u64,
    window: u64,
    model: String,
}

impl Usage {
    fn event(&mut self, v: &Value) {
        let n = |x: &Value, k: &str| x.get(k).and_then(Value::as_u64).unwrap_or(0);
        match v["type"].as_str().unwrap_or("") {
            "system" if v["subtype"] == "init" => self.model = v["model"].as_str().unwrap_or("").to_string(),
            "stream_event" if v["parent_tool_use_id"].is_null() => {
                let e = &v["event"];
                if e["type"] == "message_start" {
                    let u = &e["message"]["usage"];
                    self.last_in = n(u, "input_tokens") + n(u, "cache_read_input_tokens") + n(u, "cache_creation_input_tokens");
                    self.last_out = n(u, "output_tokens");
                    self.steps += 1;
                    self.read += self.last_in;
                    self.out += self.last_out;
                } else if e["type"] == "message_delta" && self.steps > 0 {
                    if let Some(o) = e["usage"]["output_tokens"].as_u64() {
                        self.out = self.out - self.last_out + o;
                        self.last_out = o;
                    }
                }
            }
            "result" => {
                if let Some(m) = v["modelUsage"].as_object() {
                    let w = |x: &Value| n(x, "contextWindow");
                    self.window = m.get(&self.model).map(w).or_else(|| m.values().map(w).max()).unwrap_or(0);
                }
            }
            _ => {}
        }
    }

    fn value(&self) -> Option<Value> {
        (self.steps > 0).then(|| {
            json!({ "steps": self.steps, "read": self.read, "out": self.out, "context": self.last_in + self.last_out, "window": self.window })
        })
    }
}

/// Turno di chat con un motore del PC. `engine`: `claude_code` o `agy`. Il testo arriva man mano con l'evento
/// `ai-cli-text` (`{ turn, text }`, tutto il testo fin qui).
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn ai_cli_turn(
    app: AppHandle,
    turn: String,
    engine: String,
    prompt: String,
    system: String,
    model: String,
    effort: String,
    session: Option<String>,
    images: Option<Vec<Image>>,
) -> Result<TurnReply, String> {
    let images = images.unwrap_or_default();
    match engine.as_str() {
        "claude_code" => claude_turn(&app, &turn, &prompt, &system, &model, &effort, session.as_deref(), &images).await,
        "agy" => {
            let prompt = with_image_files(&turn, &prompt, &images)?;
            agy_turn(&app, &turn, &prompt, &system, &model, &effort, session.as_deref()).await
        }
        _ => Err("Motore sconosciuto".into()),
    }
}

/// Una foto allegata nella chat (già ridotta dall'app): tipo e contenuto in base64.
#[derive(Deserialize, Clone)]
pub struct Image {
    pub media_type: String,
    pub data: String,
}

fn image_ext(media_type: &str) -> Option<&'static str> {
    match media_type {
        "image/jpeg" => Some("jpg"),
        "image/png" => Some("png"),
        "image/gif" => Some("gif"),
        "image/webp" => Some("webp"),
        _ => None,
    }
}

/// Antigravity non accetta immagini nel messaggio: le foto diventano file nella sua cartella di lavoro e la domanda
/// gli dice dove sono (le legge da solo). I file più vecchi di un giorno si tolgono.
fn with_image_files(turn: &str, prompt: &str, images: &[Image]) -> Result<String, String> {
    use base64::Engine;
    if images.is_empty() {
        return Ok(prompt.to_string());
    }
    let dir = work_dir().join("allegati");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    if let Ok(rd) = std::fs::read_dir(&dir) {
        for f in rd.flatten() {
            let old = f.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|d| d.as_secs() > 86_400);
            if old {
                let _ = std::fs::remove_file(f.path());
            }
        }
    }
    let safe: String = turn.chars().filter(|c| c.is_ascii_alphanumeric()).take(40).collect();
    let mut head = String::new();
    for (n, img) in images.iter().take(8).enumerate() {
        let ext = image_ext(&img.media_type).ok_or("Formato dell'immagine non supportato")?;
        let bytes = base64::engine::general_purpose::STANDARD.decode(img.data.as_bytes()).map_err(|_| "Immagine non valida")?;
        let path = dir.join(format!("{safe}-{}.{ext}", n + 1));
        std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
        head.push_str(&format!(
            "Immagine allegata: {}
",
            path.display()
        ));
    }
    Ok(format!(
        "{head}Guarda le immagini allegate prima di rispondere.

{prompt}"
    ))
}

#[tauri::command]
pub fn ai_cli_stop(turn: String) {
    if let Some(tx) = stops().lock().unwrap().remove(&turn) {
        let _ = tx.send(());
    }
}

fn stops() -> &'static Mutex<HashMap<String, oneshot::Sender<()>>> {
    static S: OnceLock<Mutex<HashMap<String, oneshot::Sender<()>>>> = OnceLock::new();
    S.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Legge le righe del motore fino alla fine, al limite di tempo o a «Ferma».
async fn pump(
    app: &AppHandle,
    turn: &str,
    mut child: tokio::process::Child,
    mut feed: impl FnMut(&str) -> Option<String>,
) -> Result<(bool, String), String> {
    let stdout = child.stdout.take().ok_or("il motore si è interrotto")?;
    let mut stderr = child.stderr.take();
    let err = tokio::spawn(async move {
        let mut s = String::new();
        if let Some(e) = stderr.as_mut() {
            let _ = e.read_to_string(&mut s).await;
        }
        s
    });
    let (stop_tx, mut stop_rx) = oneshot::channel();
    stops().lock().unwrap().insert(turn.to_string(), stop_tx);
    let mut lines = BufReader::new(stdout).lines();
    let deadline = tokio::time::Instant::now() + TURN_LIMIT;
    let mut last = std::time::Instant::now() - Duration::from_secs(1);
    let mut shown = String::new();
    loop {
        tokio::select! {
            _ = &mut stop_rx => {
                let _ = child.start_kill();
                return Err("Interrotto.".into());
            }
            _ = tokio::time::sleep_until(deadline) => {
                let _ = child.start_kill();
                return Err("Il motore non ha finito entro 30 minuti: interrotto.".into());
            }
            l = lines.next_line() => match l {
                Ok(Some(line)) => {
                    if let Some(s) = feed(&line) {
                        shown = s;
                        if last.elapsed() >= Duration::from_millis(120) {
                            last = std::time::Instant::now();
                            let _ = app.emit("ai-cli-text", json!({ "turn": turn, "text": shown }));
                        }
                    }
                }
                Ok(None) => break,
                Err(e) => return Err(format!("Il motore si è interrotto: {e}")),
            }
        }
    }
    stops().lock().unwrap().remove(turn);
    let _ = app.emit("ai-cli-text", json!({ "turn": turn, "text": shown }));
    let ok = matches!(child.wait().await, Ok(s) if s.success());
    Ok((ok, err.await.unwrap_or_default()))
}

fn step_line(name: &str) -> String {
    let short = name.rsplit("__").next().unwrap_or(name).replace('_', " ");
    format!("> ⚙ {short}\n\n")
}

async fn claude_turn(
    app: &AppHandle,
    turn: &str,
    prompt: &str,
    system: &str,
    model: &str,
    effort: &str,
    session: Option<&str>,
    images: &[Image],
) -> Result<TurnReply, String> {
    let exe = find_claude().ok_or("Claude Code non è installato su questo PC (claude). Installalo e fai il login, poi riprova.")?;
    let dir = work_dir();
    let mcp = dir.join("easyflow-mcp.json");
    std::fs::write(&mcp, json!({ "mcpServers": { NAME: { "command": this_exe(), "args": ["--mcp-bridge"] } } }).to_string())
        .map_err(|e| e.to_string())?;
    let prompt_file = dir.join("easyflow-prompt.txt");
    std::fs::write(&prompt_file, system).map_err(|e| e.to_string())?;
    let mut cmd = command(&exe);
    cmd.stdin(Stdio::piped());
    cmd.args(["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages"]);
    cmd.arg("--mcp-config").arg(&mcp).arg("--strict-mcp-config");
    // Niente impostazioni personali di Claude Code (~/.claude/settings.json): i loro hook e plugin (per esempio la
    // memoria di EasyIsland) entrerebbero nelle risposte di EasyFlow. L'accesso con l'abbonamento resta.
    cmd.args(["--setting-sources", "project"]);
    // Solo gli strumenti di EasyFlow: il resto (file, comandi) è rifiutato senza chiedere.
    cmd.args(["--permission-mode", "dontAsk", "--allowedTools", "mcp__easyflow"]);
    cmd.args(["--disallowedTools", "Bash,Edit,Write,MultiEdit,NotebookEdit,WebFetch,WebSearch,Task"]);
    cmd.arg("--append-system-prompt-file").arg(&prompt_file);
    if !effort.is_empty() {
        cmd.arg("--settings").arg(json!({ "effortLevel": effort }).to_string());
    }
    if !model.trim().is_empty() {
        cmd.arg("--model").arg(model.trim());
    }
    if let Some(id) = session {
        cmd.arg("--resume").arg(id);
    }
    // Con le foto il messaggio va come JSON, con le immagini dentro (provato con Claude Code 11/12/2026).
    let input = if images.is_empty() {
        prompt.to_string()
    } else {
        cmd.args(["--input-format", "stream-json"]);
        let mut content: Vec<Value> = images
            .iter()
            .take(8)
            .filter(|i| image_ext(&i.media_type).is_some())
            .map(|i| json!({ "type": "image", "source": { "type": "base64", "media_type": i.media_type, "data": i.data } }))
            .collect();
        content.push(json!({ "type": "text", "text": prompt }));
        format!(
            "{}
",
            json!({ "type": "user", "message": { "role": "user", "content": content } })
        )
    };
    let mut child = cmd.spawn().map_err(|e| format!("Claude Code non si avvia: {e}"))?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(input.as_bytes()).await.map_err(|e| e.to_string())?;
        drop(stdin);
    }
    let mut shown = String::new();
    let mut session_id: Option<String> = None;
    let mut result: Option<Value> = None;
    let mut usage = Usage::default();
    let mut limits: Option<Value> = None;
    let (ok, stderr) = pump(app, turn, child, |line| {
        let v: Value = serde_json::from_str(line).ok()?;
        if let Some(id) = v["session_id"].as_str() {
            session_id = Some(id.to_string());
        }
        usage.event(&v);
        match v["type"].as_str()? {
            "rate_limit_event" => {
                limits = Some(v["rate_limit_info"].clone()).filter(|x| x.is_object());
                None
            }
            "stream_event" if v["parent_tool_use_id"].is_null() => {
                let e = &v["event"];
                if e["type"] == "content_block_delta" && e.pointer("/delta/type").and_then(Value::as_str) == Some("text_delta") {
                    shown.push_str(e.pointer("/delta/text").and_then(Value::as_str).unwrap_or(""));
                    return Some(shown.clone());
                }
                let tool = e.pointer("/content_block/name").and_then(Value::as_str).unwrap_or("");
                // Solo gli strumenti di EasyFlow: i passaggi interni di Claude Code (ToolSearch…) non interessano.
                if e["type"] == "content_block_start" && tool.starts_with("mcp__") {
                    if !shown.is_empty() && !shown.ends_with("\n\n") {
                        shown.push_str("\n\n");
                    }
                    shown.push_str(&step_line(tool));
                    return Some(shown.clone());
                }
                None
            }
            "result" => {
                result = Some(v);
                None
            }
            _ => None,
        }
    })
    .await?;
    let r = result.unwrap_or(Value::Null);
    if !ok || r["is_error"].as_bool().unwrap_or(false) {
        let why = r["result"].as_str().map(String::from).unwrap_or_else(|| stderr.trim().chars().take(300).collect());
        let low = why.to_lowercase();
        if low.contains("login") || low.contains("/login") || low.contains("auth") {
            return Err("Claude Code non ha il login: apri un terminale, scrivi «claude» e accedi, poi riprova.".into());
        }
        return Err(if why.is_empty() { "Claude Code ha restituito un errore.".into() } else { format!("Claude Code: {why}") });
    }
    let fin = r["result"].as_str().unwrap_or("").to_string();
    let text = if shown.trim().is_empty() { fin } else { shown };
    Ok(TurnReply { text, session: session_id, usage: usage.value(), limits })
}

async fn agy_turn(
    app: &AppHandle,
    turn: &str,
    prompt: &str,
    system: &str,
    model: &str,
    effort: &str,
    session: Option<&str>,
) -> Result<TurnReply, String> {
    let exe = find_agy().ok_or("Antigravity (agy) non è installato su questo PC. Installalo e fai il login, poi riprova.")?;
    let mut cmd = command(&exe);
    cmd.args(["--output-format", "stream-json"]);
    if !model.trim().is_empty() {
        cmd.arg("--model").arg(model.trim());
    }
    if let Some(id) = session {
        cmd.arg("--conversation").arg(id);
    }
    // Con un modello che ha già l'impegno nel nome (`…-high`) agy rifiuta `--effort`.
    let in_name = ["low", "medium", "high", "xhigh", "max"].iter().any(|e| model.trim().ends_with(&format!("-{e}")));
    if !effort.is_empty() && !in_name {
        cmd.arg("--effort").arg(effort);
    }
    // Permessi solo per questo turno: gli strumenti di EasyFlow (le conferme le chiede EasyFlow stesso).
    cmd.arg("--settings").arg(json!({ "permissions": { "allow": ["mcp(easyflow/*)"] } }).to_string());
    // Le istruzioni all'inizio di ogni conversazione (agy non ha un prompt di sistema da riga di comando).
    let full = if session.is_none() { format!("{system}\n\n---\n\n{prompt}") } else { prompt.to_string() };
    // Attaccato all'opzione e per ultimo: un testo che inizia con «-» non diventa un'opzione.
    cmd.arg(format!("--print={full}"));
    let child = cmd.spawn().map_err(|e| format!("Antigravity non si avvia: {e}"))?;
    let mut shown = String::new();
    let mut conversation: Option<String> = None;
    let mut result: Option<Value> = None;
    let (ok, stderr) = pump(app, turn, child, |line| {
        let top: Value = serde_json::from_str(line).ok()?;
        let event = top["event"].as_str().unwrap_or("").to_string();
        let v = top.get(&event).filter(|x| x.is_object()).cloned().unwrap_or(top.clone());
        if let Some(id) = v.get("conversation_id").or_else(|| top.get("conversation_id")).and_then(Value::as_str) {
            conversation = Some(id.to_string());
        }
        match event.as_str() {
            "step_update" => {
                let kind = v["step_type"].as_str().unwrap_or("");
                if kind == "agent_response" {
                    shown.push_str(v["text_delta"].as_str()?);
                    return Some(shown.clone());
                }
                if kind == "tool" && matches!(v["state"].as_str(), Some("DONE") | Some("ERROR")) {
                    let info = &v["tool_info"];
                    let name = info
                        .pointer("/parameters/ToolName")
                        .or_else(|| info.pointer("/parameters/toolName"))
                        .or_else(|| info.get("name"))
                        .and_then(Value::as_str)
                        .unwrap_or("strumento");
                    if !shown.is_empty() && !shown.ends_with("\n\n") {
                        shown.push_str("\n\n");
                    }
                    shown.push_str(&step_line(name));
                    return Some(shown.clone());
                }
                None
            }
            "result" => {
                result = Some(v);
                None
            }
            _ => None,
        }
    })
    .await?;
    let r = result.unwrap_or(Value::Null);
    let status = r["status"].as_str().unwrap_or("");
    if !ok || status == "ERROR" || status == "INVALID" {
        let why = r["error"].as_str().map(String::from).unwrap_or_else(|| stderr.trim().chars().take(300).collect());
        let low = why.to_lowercase();
        if low.contains("sign in") || low.contains("login") || low.contains("auth") {
            return Err(
                "Antigravity non ha il login: apri un terminale, scrivi «agy» e accedi con il tuo account Google, poi riprova.".into()
            );
        }
        if low.contains("invalid model selection") || low.contains("conflicts with --effort") {
            return Err(format!(
                "Antigravity non accetta il modello «{}» con questa efficienza: cambiali in Impostazioni → Assistente.",
                model.trim()
            ));
        }
        return Err(if why.is_empty() { "Antigravity ha restituito un errore.".into() } else { format!("Antigravity: {why}") });
    }
    let fin = r["response"].as_str().unwrap_or("").to_string();
    let text = if shown.trim().is_empty() { fin } else { shown };
    Ok(TurnReply { usage: None, limits: None, text, session: r["conversation_id"].as_str().map(String::from).or(conversation) })
}
