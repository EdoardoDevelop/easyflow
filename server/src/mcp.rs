//! Server MCP (Model Context Protocol) per collegare EasyFlow a Claude.
//!
//! Trasporto «streamable HTTP» senza sessione: ogni `POST /mcp` porta un messaggio JSON-RPC
//! e riceve la risposta in JSON. Ci si autentica con una chiave personale
//! (`Authorization: Bearer efk_…`, creata in Impostazioni → Collegamento a Claude).
//! Gli strumenti richiamano le API interne con la stessa chiave, quindi valgono gli stessi
//! controlli, permessi, registro attività e sincronizzazione dell'app.

use std::collections::BTreeMap;

use axum::{
    body::{to_bytes, Body, Bytes},
    extract::Extension,
    http::{header, HeaderMap, HeaderValue, Method, Request, StatusCode},
    response::{IntoResponse, Response},
    Json, Router,
};
use chrono::Local;
use serde_json::{json, Map, Value};
use tower::ServiceExt;

mod extra;

/// Le API interne (lo stesso router montato sotto `/api`).
#[derive(Clone)]
pub struct Api(pub Router);

const VERSIONS: &[&str] = &["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

pub(crate) const STATUS: &[(&str, &str)] = &[
    ("inbox", "Da smistare"),
    ("planned", "Pianificato"),
    ("in_progress", "In corso"),
    ("waiting", "In attesa"),
    ("blocked", "Bloccato"),
    ("done", "Completato"),
    ("cancelled", "Annullato"),
];
const PRIORITY: &[(&str, &str)] = &[("urgent", "Urgente"), ("high", "Alta"), ("normal", "Normale"), ("low", "Bassa")];
const PROJECT_STATUS: &[(&str, &str)] =
    &[("planned", "Pianificato"), ("active", "Attivo"), ("on_hold", "In pausa"), ("done", "Concluso")];

fn label(table: &[(&str, &str)], v: &Value) -> Value {
    let k = v.as_str().unwrap_or("");
    table.iter().find(|(c, _)| *c == k).map(|(_, l)| json!(l)).unwrap_or_else(|| v.clone())
}

// ---------------------------------------------------------------- trasporto

pub async fn get() -> Response {
    (StatusCode::METHOD_NOT_ALLOWED, [(header::ALLOW, "POST")], "Usa POST: questo è l'endpoint MCP di EasyFlow")
        .into_response()
}

fn unauthorized(h: &HeaderMap) -> Response {
    let challenge = format!(r#"Bearer resource_metadata="{}", scope="easyflow""#, crate::oauth::resource_metadata_url(h));
    (
        StatusCode::UNAUTHORIZED,
        [(header::WWW_AUTHENTICATE, challenge)],
        Json(json!({ "error": "Serve una chiave personale di EasyFlow (Impostazioni → Collegamento a Claude)" })),
    )
        .into_response()
}

pub async fn post(Extension(api): Extension<Api>, headers: HeaderMap, body: Bytes) -> Response {
    let Some(auth) = headers
        .get(header::AUTHORIZATION)
        .filter(|v| v.to_str().map(|s| s.starts_with("Bearer ") && s.len() > 7).unwrap_or(false))
        .cloned()
    else {
        return unauthorized(&headers);
    };
    let ctx = Ctx { api: api.0, auth };
    let me = match ctx.call(Method::GET, "/auth/me", None).await {
        Ok(v) => v,
        // 403: chiave di uno schermo in ufficio, che non può usare Claude.
        Err(e) if e.status == 401 || e.status == 403 => return unauthorized(&headers),
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.message).into_response(),
    };
    let msg: Value = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(_) => return Json(rpc_error(Value::Null, -32700, "JSON non valido")).into_response(),
    };
    match msg {
        Value::Array(list) => {
            let mut out = Vec::new();
            for m in list {
                if let Some(r) = handle(&ctx, &me, m).await {
                    out.push(r);
                }
            }
            if out.is_empty() {
                StatusCode::ACCEPTED.into_response()
            } else {
                Json(Value::Array(out)).into_response()
            }
        }
        m => match handle(&ctx, &me, m).await {
            Some(r) => Json(r).into_response(),
            None => StatusCode::ACCEPTED.into_response(),
        },
    }
}

fn rpc_error(id: Value, code: i64, msg: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": msg } })
}

/// Gestisce un messaggio; `None` per notifiche e risposte (nessuna risposta da inviare).
async fn handle(ctx: &Ctx, me: &Value, m: Value) -> Option<Value> {
    let method = m.get("method").and_then(Value::as_str)?;
    let id = m.get("id").cloned()?;
    let params = m.get("params").cloned().unwrap_or(Value::Null);
    let result = match method {
        "initialize" => initialize(&params, me),
        "ping" => json!({}),
        "tools/list" => json!({ "tools": tools() }),
        "tools/call" => call_tool(ctx, &params).await,
        "resources/list" => json!({ "resources": [] }),
        "prompts/list" => json!({ "prompts": extra::prompts() }),
        "prompts/get" => match extra::prompt_get(&params) {
            Ok(v) => v,
            Err(e) => return Some(rpc_error(id, -32602, &e)),
        },
        _ => return Some(rpc_error(id, -32601, &format!("Metodo non supportato: {method}"))),
    };
    Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }))
}

fn initialize(params: &Value, me: &Value) -> Value {
    let asked = params.get("protocolVersion").and_then(Value::as_str).unwrap_or("");
    let version = if VERSIONS.contains(&asked) { asked } else { VERSIONS[0] };
    let name = me["name"].as_str().unwrap_or("utente");
    json!({
        "protocolVersion": version,
        "capabilities": { "tools": { "listChanged": false }, "prompts": { "listChanged": false } },
        "serverInfo": { "name": "easyflow", "title": "EasyFlow", "version": env!("CARGO_PKG_VERSION") },
        "instructions": format!(
            "EasyFlow è il gestionale dei lavori del team: lavori (codice EF-<id>) con stato, priorità, \
             categoria, responsabile, cliente, progetto, scadenze, attività, commenti e ore registrate. \
             Sei collegato come {name} (id {}): le modifiche risultano fatte da questa persona. \
             Un lavoro ha un responsabile e può avere più collaboratori. \
             Un lavoro può essere ricorrente (campo `ricorrenza`): completandolo EasyFlow crea da solo il successivo, quindi non crearlo a mano. \
             Clienti e persone si possono indicare per nome (`cliente`, `responsabile`, `persona`) oltre che per id; per progetti e categorie usa `riferimenti`. \
             Le piccole cose per un cliente si scrivono come «Cliente: testo» (es. «Talenti: cambio telefono interno 200»): il cliente viene riconosciuto. \
             Per domande generali parti da `panoramica` (oggi, scaduti, fermi), `agenda`, `carico_team`, `riepilogo_cliente` e `ore_per_cliente`. \
             Per creare o modificare molti lavori usa `crea_lavori` e `aggiorna_lavori`; prima di modifiche a più lavori o di eliminazioni riassumi cosa farai e chiedi conferma. \
             Rispondi in italiano e cita i lavori come EF-<id>. Le date sono nel formato AAAA-MM-GG.",
            me["id"]
        ),
    })
}

// ---------------------------------------------------------------- chiamate interne

struct Ctx {
    api: Router,
    auth: HeaderValue,
}

struct CallErr {
    status: u16,
    message: String,
}

impl From<CallErr> for String {
    fn from(e: CallErr) -> String {
        match e.status {
            401 => "Chiave non valida o revocata".into(),
            403 => "Non hai i permessi per questa operazione".into(),
            404 if e.message.is_empty() || e.message.starts_with("Errore") => "Elemento non trovato".into(),
            _ => e.message,
        }
    }
}

impl Ctx {
    async fn call(&self, method: Method, path: &str, body: Option<Value>) -> Result<Value, CallErr> {
        let fail = |m: String| CallErr { status: 500, message: m };
        let mut req = Request::builder().method(method).uri(path).header(header::AUTHORIZATION, self.auth.clone());
        let body = match body {
            Some(b) => {
                req = req.header(header::CONTENT_TYPE, "application/json");
                Body::from(b.to_string())
            }
            None => Body::empty(),
        };
        let req = req.body(body).map_err(|e| fail(e.to_string()))?;
        let res = self.api.clone().oneshot(req).await.map_err(|e| match e {})?;
        let status = res.status();
        let bytes = to_bytes(res.into_body(), 32 * 1024 * 1024).await.map_err(|e| fail(e.to_string()))?;
        let v: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        if status.is_success() {
            Ok(v)
        } else {
            Err(CallErr {
                status: status.as_u16(),
                message: v
                    .get("error")
                    .and_then(Value::as_str)
                    .map(String::from)
                    .unwrap_or_else(|| format!("Errore {status}")),
            })
        }
    }

    async fn get(&self, path: &str) -> Result<Value, String> {
        Ok(self.call(Method::GET, path, None).await?)
    }
}

/// Persone, clienti, progetti e categorie, per tradurre gli id in nomi.
struct Refs {
    users: Vec<Value>,
    customers: Vec<Value>,
    projects: Vec<Value>,
    categories: Vec<Value>,
}

impl Refs {
    async fn load(ctx: &Ctx) -> Result<Refs, String> {
        let (u, c, p, k) =
            tokio::join!(ctx.get("/users"), ctx.get("/customers"), ctx.get("/projects"), ctx.get("/categories"));
        let arr = |v: Value| v.as_array().cloned().unwrap_or_default();
        Ok(Refs { users: arr(u?), customers: arr(c?), projects: arr(p?), categories: arr(k?) })
    }

    fn name(list: &[Value], id: &Value) -> Value {
        if id.is_null() {
            return Value::Null;
        }
        list.iter().find(|x| &x["id"] == id).map(|x| x["name"].clone()).unwrap_or(Value::Null)
    }
    fn user(&self, id: &Value) -> Value {
        Self::name(&self.users, id)
    }
    fn customer(&self, id: &Value) -> Value {
        Self::name(&self.customers, id)
    }
    fn project(&self, id: &Value) -> Value {
        Self::name(&self.projects, id)
    }
    fn category(&self, key: &Value) -> Value {
        self.categories.iter().find(|c| &c["key"] == key).map(|c| c["name"].clone()).unwrap_or_else(|| key.clone())
    }

    /// Accetta la chiave o il nome di una categoria e restituisce la chiave.
    fn category_key(&self, v: &str) -> Result<String, String> {
        let t = v.trim().to_lowercase();
        self.categories
            .iter()
            .find(|c| c["key"].as_str() == Some(&t) || c["name"].as_str().map(|n| n.to_lowercase()) == Some(t.clone()))
            .and_then(|c| c["key"].as_str().map(String::from))
            .ok_or_else(|| {
                let names: Vec<&str> = self
                    .categories
                    .iter()
                    .filter(|c| c["archived"] != json!(true))
                    .filter_map(|c| c["name"].as_str())
                    .collect();
                format!("Categoria «{v}» inesistente. Categorie disponibili: {}", names.join(", "))
            })
    }
}

fn item_summary(w: &Value, r: &Refs) -> Value {
    json!({
        "id": w["id"],
        "codice": format!("EF-{}", w["id"]),
        "titolo": w["title"],
        "stato": label(STATUS, &w["status"]),
        "stato_codice": w["status"],
        "priorita": label(PRIORITY, &w["priority"]),
        "categoria": r.category(&w["category"]),
        "responsabile": r.user(&w["owner_id"]),
        "responsabile_id": w["owner_id"],
        "collaboratori": w["collaborators"].as_array().map(|c| c.iter().map(|u| r.user(u)).collect::<Vec<_>>()).unwrap_or_default(),
        "collaboratori_ids": w["collaborators"].as_array().cloned().unwrap_or_default(),
        "cliente": r.customer(&w["customer_id"]),
        "cliente_id": w["customer_id"],
        "progetto": r.project(&w["project_id"]),
        "progetto_id": w["project_id"],
        "inizio": w["start_date"],
        "scadenza": w["due_date"],
        "ora_inizio": w["start_time"],
        "ora_scadenza": w["due_time"],
        "host": w["host"],
        "riferimento_esterno": w["external_ref"],
        "ricorrenza": recurrence_summary(w),
        "occorrenza_precedente": w["recurrence_prev_id"].as_i64().map(|p| format!("EF-{p}")),
        "stima_ore": w["estimate_hours"],
        "ore_registrate": w["actual_hours"],
        "attivita_fatte": format!("{}/{}", w["tasks_done"], w["tasks_total"]),
        "tag": w["tags"],
        "completato_il": w["completed_at"],
    })
}

/// Ripetizione in forma leggibile per Claude (o `null`).
fn recurrence_summary(w: &Value) -> Value {
    let Ok(rule) = serde_json::from_value::<crate::recurrence::Recurrence>(w["recurrence"].clone()) else { return Value::Null };
    let anchor = w["due_date"].as_str().or(w["start_date"].as_str());
    let month = anchor.and_then(|d| d.get(5..7)).and_then(|m| m.parse().ok());
    json!({
        "descrizione": crate::recurrence::describe(&rule, month),
        "fino_al": rule.until,
        "prossima_data_al_completamento": anchor.and_then(|d| crate::recurrence::next_date(d, &rule, &today())),
    })
}

const WEEKDAY_CODES: [&str; 7] = ["lun", "mar", "mer", "gio", "ven", "sab", "dom"];

/// `ricorrenza` degli strumenti (in italiano) → regola dell'API. `null` toglie la ripetizione.
fn recurrence_arg(v: &Value) -> Result<Value, String> {
    if v.is_null() {
        return Ok(Value::Null);
    }
    let o = v.as_object().ok_or("ricorrenza deve essere un oggetto (o null per togliere la ripetizione)")?;
    let freq = match o.get("frequenza").and_then(Value::as_str).unwrap_or("") {
        "giornaliera" => "daily",
        "feriali" => return Ok(json!({ "freq": "weekly", "interval": 1, "weekdays": [1, 2, 3, 4, 5], "until": o.get("fino_al") })),
        "settimanale" => "weekly",
        "mensile" => "monthly",
        "annuale" => "yearly",
        _ => return Err("ricorrenza.frequenza deve essere giornaliera, feriali, settimanale, mensile o annuale".into()),
    };
    let mut days = Vec::new();
    for d in o.get("giorni").and_then(Value::as_array).into_iter().flatten() {
        let code: String = d.as_str().unwrap_or("").trim().to_lowercase().chars().take(3).collect();
        let n = WEEKDAY_CODES.iter().position(|c| *c == code).ok_or(format!("Giorno non riconosciuto: {d} (usa lun, mar, mer, gio, ven, sab, dom)"))?;
        days.push(n + 1);
    }
    Ok(json!({
        "freq": freq,
        "interval": o.get("ogni").cloned().unwrap_or(json!(1)),
        "weekdays": days,
        "day": o.get("giorno_del_mese"),
        "until": o.get("fino_al"),
    }))
}

fn today() -> String {
    Local::now().format("%Y-%m-%d").to_string()
}

fn now_hm() -> String {
    Local::now().format("%H:%M").to_string()
}

/// Scaduto: data passata, oppure oggi con l'ora già passata (senza ora vale fino a fine giornata).
fn is_late(w: &Value, today: &str, now: &str) -> bool {
    let due = w["due_date"].as_str();
    !matches!(w["status"].as_str(), Some("done" | "cancelled"))
        && due.is_some_and(|d| d < today || (d == today && w["due_time"].as_str().is_some_and(|t| t < now)))
}

// ---------------------------------------------------------------- strumenti

fn tools() -> Value {
    let status: Vec<&str> = STATUS.iter().map(|(c, _)| *c).collect();
    let prio: Vec<&str> = PRIORITY.iter().map(|(c, _)| *c).collect();
    let status_doc = STATUS.iter().map(|(c, l)| format!("{c}={l}")).collect::<Vec<_>>().join(", ");
    let prio_doc = PRIORITY.iter().map(|(c, l)| format!("{c}={l}")).collect::<Vec<_>>().join(", ");
    let date = |d: &str| json!({ "type": "string", "description": format!("{d} (AAAA-MM-GG)") });
    let id = |d: &str| json!({ "type": "integer", "description": d });
    let nid = |d: &str| json!({ "type": ["integer", "null"], "description": format!("{d} (null per togliere)") });
    let item_fields = json!({
        "titolo": { "type": "string" },
        "descrizione": { "type": "string" },
        "categoria": { "type": "string", "description": "Chiave o nome della categoria (vedi riferimenti)" },
        "stato": { "type": "string", "enum": status, "description": status_doc },
        "priorita": { "type": "string", "enum": prio, "description": prio_doc },
        "responsabile_id": nid("Id della persona responsabile"),
        "responsabile": { "type": "string", "description": "Nome della persona responsabile, in alternativa a responsabile_id" },
        "cliente_id": nid("Id del cliente"),
        "cliente": { "type": "string", "description": "Nome del cliente (anche parziale), in alternativa a cliente_id" },
        "progetto_id": nid("Id del progetto"),
        "inizio": { "type": ["string", "null"], "description": "Data di inizio (AAAA-MM-GG)" },
        "scadenza": { "type": ["string", "null"], "description": "Scadenza (AAAA-MM-GG)" },
        "ora_inizio": { "type": ["string", "null"], "description": "Ora di inizio (HH:MM), facoltativa: per appuntamenti e interventi a orario. Richiede la data di inizio; null per togliere" },
        "ora_scadenza": { "type": ["string", "null"], "description": "Ora della scadenza (HH:MM), facoltativa: es. «entro le 17». Richiede la scadenza; null per togliere. Senza ora il lavoro vale per tutta la giornata" },
        "host": { "type": ["string", "null"], "description": "Host o asset coinvolti (nomi, IP, apparati), es. «srv-fs01, 10.0.1.12». null per togliere" },
        "ricorrenza": {
            "type": ["object", "null"],
            "description": "Lavoro ricorrente: quando viene completato (o annullato) EasyFlow crea da solo il successivo con le date spostate. Serve una data di inizio o scadenza. null toglie la ripetizione.",
            "properties": {
                "frequenza": { "type": "string", "enum": ["giornaliera", "feriali", "settimanale", "mensile", "annuale"], "description": "feriali = dal lunedì al venerdì" },
                "ogni": { "type": "integer", "minimum": 1, "maximum": 99, "description": "Ogni quanti giorni/settimane/mesi/anni (predefinito 1)" },
                "giorni": { "type": "array", "items": { "type": "string", "enum": ["lun", "mar", "mer", "gio", "ven", "sab", "dom"] }, "description": "Solo settimanale: giorni della settimana (predefinito: quello della data del lavoro)" },
                "giorno_del_mese": { "type": "integer", "minimum": 1, "maximum": 31, "description": "Solo mensile/annuale (predefinito: quello della data; nei mesi più corti l'ultimo giorno)" },
                "fino_al": { "type": ["string", "null"], "description": "Ultima data possibile (AAAA-MM-GG), facoltativa" }
            },
            "required": ["frequenza"]
        },
        "riferimento_esterno": { "type": ["string", "null"], "description": "Ticket esterno (cliente, fornitore, numero di guasto) o indirizzo, es. «INC0012345». null per togliere" },
        "stima_ore": { "type": ["number", "null"], "description": "Ore stimate" },
        "tag": { "type": "array", "items": { "type": "string" } },
        "collaboratori_ids": {
            "type": "array", "items": { "type": "integer" },
            "description": "Id delle persone che collaborano oltre al responsabile. Sostituisce l'elenco attuale: per aggiungere qualcuno includi anche quelli già presenti; [] li toglie tutti."
        },
    });
    let ro = json!({ "readOnlyHint": true, "openWorldHint": false });
    let rw = json!({ "readOnlyHint": false, "destructiveHint": false, "openWorldHint": false });
    let mut update_fields = item_fields.clone();
    update_fields["id"] = id("Id del lavoro");
    let mut create_fields = item_fields.clone();
    create_fields["stato"]["description"] = json!(format!("Predefinito inbox. {status_doc}"));
    let mut list = json!([
        {
            "name": "riferimenti",
            "title": "Persone, clienti, progetti e categorie",
            "description": "Elenca persone, clienti, progetti e categorie con i loro id, più stati e priorità possibili e la data di oggi. Usalo prima di filtrare, creare o assegnare.",
            "inputSchema": { "type": "object", "properties": {
                "includi_archiviati": { "type": "boolean", "description": "Includi clienti e categorie archiviati e persone disattivate" }
            } },
            "annotations": ro,
        },
        {
            "name": "cerca_lavori",
            "title": "Cerca lavori",
            "description": "Cerca i lavori con filtri. Senza filtri restituisce i lavori aperti (non completati né annullati), dai più recenti.",
            "inputSchema": { "type": "object", "properties": {
                "testo": { "type": "string", "description": "Testo da cercare in titolo, descrizione, tag, host, riferimento esterno o codice (es. EF-12)" },
                "ambito": { "type": "string", "enum": ["aperti", "chiusi", "tutti"], "description": "aperti (predefinito), chiusi = completati o annullati, tutti" },
                "stato": { "type": "string", "enum": status, "description": status_doc },
                "priorita": { "type": "string", "enum": prio, "description": prio_doc },
                "persona_id": id("Solo i lavori in cui questa persona è coinvolta: responsabile o collaboratore"),
                "responsabile_id": id("Solo i lavori di cui questa persona è responsabile"),
                "cliente_id": id("Solo i lavori di questo cliente"),
                "cliente": { "type": "string", "description": "Nome del cliente, in alternativa a cliente_id" },
                "progetto_id": id("Solo i lavori di questo progetto"),
                "senza_progetto": { "type": "boolean", "description": "Solo i lavori non collegati a un progetto (le piccole cose per cliente)" },
                "senza_responsabile": { "type": "boolean", "description": "Solo i lavori senza responsabile" },
                "fermi_da_giorni": { "type": "integer", "description": "Solo i lavori non modificati da almeno questi giorni" },
                "categoria": { "type": "string", "description": "Chiave o nome della categoria" },
                "scadenza_entro": date("Solo i lavori con scadenza entro questa data"),
                "in_ritardo": { "type": "boolean", "description": "Solo i lavori aperti con scadenza passata" },
                "limite": { "type": "integer", "description": "Massimo di risultati (predefinito 50, max 200)" }
            } },
            "annotations": ro,
        },
        {
            "name": "dettaglio_lavoro",
            "title": "Dettaglio di un lavoro",
            "description": "Tutto su un lavoro: descrizione, attività, commenti, ore registrate e collaboratori.",
            "inputSchema": { "type": "object", "properties": { "id": id("Id del lavoro (il numero di EF-<id>)") }, "required": ["id"] },
            "annotations": ro,
        },
        {
            "name": "crea_lavoro",
            "title": "Crea un lavoro",
            "description": "Crea un nuovo lavoro. Solo il titolo è obbligatorio; se c'è il progetto, il cliente viene preso dal progetto. Con un titolo «Cliente: testo» e nessun cliente indicato, il cliente viene riconosciuto dal nome (es. «Talenti: cambio telefono interno 200»).",
            "inputSchema": { "type": "object", "properties": create_fields, "required": ["titolo"] },
            "annotations": rw,
        },
        {
            "name": "aggiorna_lavoro",
            "title": "Aggiorna un lavoro",
            "description": "Modifica i campi indicati di un lavoro (gli altri restano com'erano): stato, priorità, responsabile, date, ecc. Per completarlo usa stato=done.",
            "inputSchema": { "type": "object", "properties": update_fields, "required": ["id"] },
            "annotations": rw,
        },
        {
            "name": "aggiungi_commento",
            "title": "Commenta un lavoro",
            "description": "Aggiunge un commento a un lavoro.",
            "inputSchema": { "type": "object", "properties": {
                "id": id("Id del lavoro"),
                "testo": { "type": "string" }
            }, "required": ["id", "testo"] },
            "annotations": rw,
        },
        {
            "name": "aggiungi_attivita",
            "title": "Aggiungi un'attività",
            "description": "Aggiunge un'attività (sotto-compito) a un lavoro.",
            "inputSchema": { "type": "object", "properties": {
                "lavoro_id": id("Id del lavoro"),
                "titolo": { "type": "string" },
                "assegnata_a": id("Id della persona"),
                "inizio": date("Data di inizio"),
                "durata_giorni": { "type": "integer" },
                "dopo_attivita_id": id("Dipendenza: inizia dopo la fine di questa attività (stesso lavoro o stesso progetto)"),
                "traguardo": { "type": "boolean", "description": "È un traguardo (un punto, non una durata)" }
            }, "required": ["lavoro_id", "titolo"] },
            "annotations": rw,
        },
        {
            "name": "aggiorna_attivita",
            "title": "Aggiorna un'attività",
            "description": "Spunta un'attività come fatta (o la riapre), ne modifica titolo, persona, date, avanzamento o dipendenza, oppure la elimina (elimina=true). Spostandone la fine si spostano anche le attività che dipendono da lei.",
            "inputSchema": { "type": "object", "properties": {
                "id": id("Id dell'attività (vedi dettaglio_lavoro)"),
                "fatta": { "type": "boolean" },
                "titolo": { "type": "string" },
                "assegnata_a": nid("Id della persona"),
                "inizio": { "type": ["string", "null"], "description": "Data di inizio (AAAA-MM-GG)" },
                "durata_giorni": { "type": ["integer", "null"] },
                "avanzamento": { "type": "integer", "description": "Percentuale 0-100" },
                "dopo_attivita_id": nid("Dipendenza: inizia dopo la fine di questa attività"),
                "elimina": { "type": "boolean", "description": "Elimina l'attività" }
            }, "required": ["id"] },
            "annotations": { "readOnlyHint": false, "destructiveHint": true, "openWorldHint": false },
        },
        {
            "name": "registra_ore",
            "title": "Registra ore",
            "description": "Registra ore lavorate su un lavoro. Senza persona le ore sono di chi è collegato; senza data valgono per oggi.",
            "inputSchema": { "type": "object", "properties": {
                "lavoro_id": id("Id del lavoro"),
                "ore": { "type": "number", "description": "Ore (es. 1.5), tra 0 e 24" },
                "data": date("Giorno"),
                "nota": { "type": "string" },
                "persona_id": id("Id della persona (solo responsabili e amministratori possono registrare per altri)")
            }, "required": ["lavoro_id", "ore"] },
            "annotations": rw,
        },
        {
            "name": "ore_registrate",
            "title": "Ore registrate",
            "description": "Ore registrate in un periodo, con i totali per persona e per lavoro.",
            "inputSchema": { "type": "object", "properties": {
                "dal": date("Dal giorno"),
                "al": date("Al giorno"),
                "persona_id": id("Solo questa persona"),
                "persona": { "type": "string", "description": "Nome della persona, in alternativa a persona_id" },
                "lavoro_id": id("Solo questo lavoro"),
                "dettaglio": { "type": "boolean", "description": "Includi le singole registrazioni con il loro id (predefinito sì fino a 200)" }
            } },
            "annotations": ro,
        },
        {
            "name": "attivita_recenti",
            "title": "Attività recenti",
            "description": "Ultime modifiche registrate nel team (chi ha fatto cosa e quando).",
            "inputSchema": { "type": "object", "properties": {
                "limite": { "type": "integer", "description": "Quante (predefinito 20, max 200)" },
                "lavoro_id": id("Solo questo lavoro"),
                "progetto_id": id("Solo questo progetto")
            } },
            "annotations": ro,
        },
        {
            "name": "crea_cliente",
            "title": "Crea un cliente",
            "description": "Aggiunge un cliente all'anagrafica.",
            "inputSchema": { "type": "object", "properties": {
                "nome": { "type": "string" },
                "referente": { "type": "string" },
                "email": { "type": "string" },
                "telefono": { "type": "string" },
                "note": { "type": "string" }
            }, "required": ["nome"] },
            "annotations": rw,
        }
    ]);
    if let Some(v) = list.as_array_mut() {
        v.extend(extra::tools());
    }
    list
}

async fn call_tool(ctx: &Ctx, params: &Value) -> Value {
    let name = params.get("name").and_then(Value::as_str).unwrap_or("");
    let args = match params.get("arguments") {
        Some(Value::Object(m)) => m.clone(),
        _ => Map::new(),
    };
    match run_tool(ctx, name, &args).await {
        Ok(v) => {
            let text = match v {
                Value::String(s) => s,
                v => serde_json::to_string_pretty(&v).unwrap_or_default(),
            };
            json!({ "content": [{ "type": "text", "text": text }], "isError": false })
        }
        Err(msg) => json!({ "content": [{ "type": "text", "text": msg }], "isError": true }),
    }
}

type Args = Map<String, Value>;

fn arg_i64(a: &Args, k: &str) -> Option<i64> {
    a.get(k).and_then(Value::as_i64)
}
fn arg_str<'a>(a: &'a Args, k: &str) -> Option<&'a str> {
    a.get(k).and_then(Value::as_str).filter(|s| !s.trim().is_empty())
}
fn need_i64(a: &Args, k: &str) -> Result<i64, String> {
    arg_i64(a, k).ok_or_else(|| format!("Manca il parametro {k}"))
}

/// Copia i campi presenti (anche `null`, per svuotarli) rinominandoli per le API.
fn rename(a: &Args, map: &[(&str, &str)]) -> Map<String, Value> {
    let mut out = Map::new();
    for (from, to) in map {
        if let Some(v) = a.get(*from) {
            out.insert((*to).into(), v.clone());
        }
    }
    out
}

const ITEM_MAP: &[(&str, &str)] = &[
    ("titolo", "title"),
    ("descrizione", "description"),
    ("stato", "status"),
    ("priorita", "priority"),
    ("responsabile_id", "owner_id"),
    ("cliente_id", "customer_id"),
    ("progetto_id", "project_id"),
    ("inizio", "start_date"),
    ("scadenza", "due_date"),
    ("ora_inizio", "start_time"),
    ("ora_scadenza", "due_time"),
    ("host", "host"),
    ("riferimento_esterno", "external_ref"),
    ("stima_ore", "estimate_hours"),
    ("tag", "tags"),
];

/// Elenco dei collaboratori richiesto (se presente).
fn collab_arg(a: &Args) -> Result<Option<Value>, String> {
    match a.get("collaboratori_ids") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Array(v)) if v.iter().all(Value::is_i64) => Ok(Some(Value::Array(v.clone()))),
        _ => Err("collaboratori_ids deve essere un elenco di id di persone".into()),
    }
}

async fn item_body(ctx: &Ctx, a: &Args, create: bool) -> Result<(Map<String, Value>, Refs), String> {
    let refs = Refs::load(ctx).await?;
    let body = item_fields(a, &refs, create)?;
    Ok((body, refs))
}

/// Campi di un lavoro per le API: nomi in inglese, cliente e responsabile anche per nome, ora separata dalla
/// data, categoria per nome, ricorrenza. Alla creazione, «Cliente: testo» nel titolo indica il cliente.
fn item_fields(a: &Args, refs: &Refs, create: bool) -> Result<Map<String, Value>, String> {
    let mut body = rename(a, ITEM_MAP);
    if !a.contains_key("cliente_id") {
        if let Some(n) = arg_str(a, "cliente") {
            body.insert("customer_id".into(), json!(extra::customer_id_by_name(refs, n)?));
        }
    }
    if !a.contains_key("responsabile_id") {
        if let Some(n) = arg_str(a, "responsabile") {
            body.insert("owner_id".into(), json!(extra::user_id_by_name(refs, n)?));
        }
    }
    if create && !body.contains_key("customer_id") && body.get("project_id").is_none_or(Value::is_null) {
        if let Some((cid, title)) = body.get("title").and_then(Value::as_str).and_then(|t| extra::customer_prefix(refs, t)) {
            body.insert("customer_id".into(), json!(cid));
            body.insert("title".into(), json!(title));
        }
    }
    // "AAAA-MM-GG HH:MM" (o con la T) nella data: si separa l'ora, se non è già indicata a parte.
    for (date, time) in [("start_date", "start_time"), ("due_date", "due_time")] {
        let split = body.get(date).and_then(Value::as_str).and_then(|d| {
            let (day, hour) = d.trim().split_once([' ', 'T'])?;
            Some((day.to_string(), hour.trim().chars().take(5).collect::<String>()))
        });
        if let Some((day, hour)) = split {
            body.insert(date.into(), json!(day));
            body.entry(time).or_insert(json!(hour));
        }
    }
    if let Some(c) = arg_str(a, "categoria") {
        body.insert("category".into(), json!(refs.category_key(c)?));
    }
    if let Some(rv) = a.get("ricorrenza") {
        body.insert("recurrence".into(), recurrence_arg(rv)?);
    }
    Ok(body)
}

async fn run_tool(ctx: &Ctx, name: &str, a: &Args) -> Result<Value, String> {
    if let Some(r) = extra::run(ctx, name, a).await {
        return r;
    }
    match name {
        "riferimenti" => {
            let all = a.get("includi_archiviati").and_then(Value::as_bool).unwrap_or(false);
            let r = Refs::load(ctx).await?;
            let me = ctx.get("/auth/me").await?;
            let keep = |v: &Value, flag: &str, hidden: bool| all || v[flag] != json!(hidden);
            Ok(json!({
                "oggi": today(),
                "ora": now_hm(),
                "sei_collegato_come": { "id": me["id"], "nome": me["name"], "ruolo": me["role"] },
                "persone": r.users.iter().filter(|u| keep(u, "active", false)).map(|u| json!({
                    "id": u["id"], "nome": u["name"], "email": u["email"], "ruolo": u["role"],
                    "qualifica": u["title"], "ore_settimanali": u["capacity_hours"], "attiva": u["active"],
                })).collect::<Vec<_>>(),
                "clienti": r.customers.iter().filter(|c| keep(c, "archived", true)).map(|c| json!({
                    "id": c["id"], "nome": c["name"], "referente": c["contact"], "email": c["email"],
                    "telefono": c["phone"], "archiviato": c["archived"],
                })).collect::<Vec<_>>(),
                "progetti": r.projects.iter().map(|p| json!({
                    "id": p["id"], "nome": p["name"], "stato": label(PROJECT_STATUS, &p["status"]),
                    "cliente": r.customer(&p["customer_id"]), "cliente_id": p["customer_id"],
                    "responsabile": r.user(&p["owner_id"]), "inizio": p["start_date"], "fine": p["end_date"],
                    "lavori_aperti": p["open_items"], "lavori_totali": p["total_items"],
                })).collect::<Vec<_>>(),
                "categorie": r.categories.iter().filter(|c| keep(c, "archived", true)).map(|c| json!({
                    "chiave": c["key"], "nome": c["name"], "archiviata": c["archived"],
                })).collect::<Vec<_>>(),
                "stati": STATUS.iter().map(|(c, l)| json!({ "codice": c, "nome": l })).collect::<Vec<_>>(),
                "priorita": PRIORITY.iter().map(|(c, l)| json!({ "codice": c, "nome": l })).collect::<Vec<_>>(),
            }))
        }

        "cerca_lavori" => {
            let scope = match arg_str(a, "ambito") {
                Some("chiusi") => "archive",
                Some("tutti") => "all",
                _ if arg_str(a, "stato").is_some_and(|s| s == "done" || s == "cancelled") => "all",
                _ => "active",
            };
            let r = Refs::load(ctx).await?;
            let customer = match (arg_i64(a, "cliente_id"), arg_str(a, "cliente")) {
                (None, Some(n)) => Some(extra::customer_id_by_name(&r, n)?),
                (c, _) => c,
            };
            let flag = |k: &str| a.get(k).and_then(Value::as_bool).unwrap_or(false);
            let stale = arg_i64(a, "fermi_da_giorni");
            let today_day = chrono::NaiveDate::parse_from_str(&today(), "%Y-%m-%d").unwrap_or_default();
            let items = ctx.get(&format!("/work-items?scope={scope}")).await?;
            let category = arg_str(a, "categoria").map(|c| r.category_key(c)).transpose()?;
            let text = arg_str(a, "testo").map(|t| t.trim().to_lowercase());
            let today = today();
            let now = now_hm();
            let late = a.get("in_ritardo").and_then(Value::as_bool).unwrap_or(false);
            let limit = arg_i64(a, "limite").unwrap_or(50).clamp(1, 200) as usize;
            let eq = |w: &Value, field: &str, arg: &str| match a.get(arg) {
                Some(v) if !v.is_null() => &w[field] == v,
                _ => true,
            };
            let found: Vec<&Value> = items
                .as_array()
                .map(|v| v.iter().collect::<Vec<_>>())
                .unwrap_or_default()
                .into_iter()
                .filter(|w| {
                    eq(w, "status", "stato")
                        && eq(w, "priority", "priorita")
                        && eq(w, "owner_id", "responsabile_id")
                        && arg_i64(a, "persona_id").is_none_or(|p| {
                            w["owner_id"].as_i64() == Some(p)
                                || w["collaborators"].as_array().is_some_and(|c| c.iter().any(|u| u.as_i64() == Some(p)))
                        })
                        && customer.is_none_or(|c| w["customer_id"].as_i64() == Some(c))
                        && eq(w, "project_id", "progetto_id")
                        && (!flag("senza_progetto") || w["project_id"].is_null())
                        && (!flag("senza_responsabile") || w["owner_id"].is_null())
                        && stale.is_none_or(|n| {
                            w["updated_at"]
                                .as_str()
                                .and_then(|s| chrono::NaiveDate::parse_from_str(s.get(..10)?, "%Y-%m-%d").ok())
                                .is_some_and(|d| (today_day - d).num_days() >= n)
                        })
                        && category.as_ref().is_none_or(|c| w["category"].as_str() == Some(c))
                        && arg_str(a, "scadenza_entro")
                            .is_none_or(|d| w["due_date"].as_str().is_some_and(|due| due <= d))
                        && (!late || is_late(w, &today, &now))
                        && text.as_ref().is_none_or(|t| {
                            *t == format!("ef-{}", w["id"])
                                || w["title"].as_str().unwrap_or("").to_lowercase().contains(t)
                                || w["description"].as_str().unwrap_or("").to_lowercase().contains(t)
                                || w["host"].as_str().unwrap_or("").to_lowercase().contains(t)
                                || w["external_ref"].as_str().unwrap_or("").to_lowercase().contains(t)
                                || w["tags"].as_array().is_some_and(|tags| {
                                    tags.iter().any(|g| g.as_str().unwrap_or("").contains(t.as_str()))
                                })
                        })
                })
                .collect();
            Ok(json!({
                "trovati": found.len(),
                "mostrati": found.len().min(limit),
                "lavori": found.iter().take(limit).map(|w| item_summary(w, &r)).collect::<Vec<_>>(),
            }))
        }

        "dettaglio_lavoro" => {
            let id = need_i64(a, "id")?;
            let r = Refs::load(ctx).await?;
            let w = ctx.get(&format!("/work-items/{id}")).await?;
            let mut out = item_summary(&w, &r);
            out["descrizione"] = w["description"].clone();
            out["creato_il"] = w["created_at"].clone();
            out["creato_da"] = r.user(&w["created_by"]);
            out["attivita"] = json!(w["tasks"].as_array().map(|t| t
                .iter()
                .map(|k| json!({
                    "id": k["id"], "titolo": k["title"], "fatta": k["done"], "avanzamento": k["progress"],
                    "assegnata_a": r.user(&k["assignee_id"]), "inizio": k["start_date"],
                    "durata_giorni": k["duration_days"], "traguardo": k["is_milestone"],
                }))
                .collect::<Vec<_>>()));
            out["commenti"] = json!(w["comments"].as_array().map(|c| c
                .iter()
                .map(|k| json!({ "autore": k["author_name"], "data": k["created_at"], "testo": k["body"] }))
                .collect::<Vec<_>>()));
            out["ore"] = json!(w["time_entries"].as_array().map(|t| t
                .iter()
                .map(|e| json!({ "persona": r.user(&e["user_id"]), "data": e["date"], "ore": e["hours"], "nota": e["note"] }))
                .collect::<Vec<_>>()));
            Ok(out)
        }

        "crea_lavoro" => {
            if arg_str(a, "titolo").is_none() {
                return Err("Manca il titolo".into());
            }
            let collab = collab_arg(a)?;
            let (body, r) = item_body(ctx, a, true).await?;
            let mut w = ctx.call(Method::POST, "/work-items", Some(Value::Object(body))).await?;
            if let Some(c) = collab {
                let id = w["id"].as_i64().unwrap_or_default();
                ctx.call(Method::PUT, &format!("/work-items/{id}/collaborators"), Some(c)).await?;
                w = ctx.get(&format!("/work-items/{id}")).await?;
            }
            Ok(json!({ "creato": item_summary(&w, &r) }))
        }

        "aggiorna_lavoro" => {
            let id = need_i64(a, "id")?;
            let collab = collab_arg(a)?;
            let (body, r) = item_body(ctx, a, false).await?;
            if body.is_empty() && collab.is_none() {
                return Err("Indica almeno un campo da modificare".into());
            }
            if !body.is_empty() {
                ctx.call(Method::PATCH, &format!("/work-items/{id}"), Some(Value::Object(body))).await?;
            }
            if let Some(c) = collab {
                ctx.call(Method::PUT, &format!("/work-items/{id}/collaborators"), Some(c)).await?;
            }
            let w = ctx.get(&format!("/work-items/{id}")).await?;
            let mut out = json!({ "aggiornato": item_summary(&w, &r) });
            // Chiuso un lavoro ricorrente: si segnala l'occorrenza appena creata dal server.
            if w["recurrence"].is_object() && matches!(w["status"].as_str(), Some("done" | "cancelled")) {
                let active = ctx.get("/work-items").await?;
                if let Some(n) = active.as_array().into_iter().flatten().find(|n| n["recurrence_prev_id"].as_i64() == Some(id)) {
                    out["prossima_occorrenza"] = json!({ "codice": format!("EF-{}", n["id"]), "id": n["id"], "inizio": n["start_date"], "scadenza": n["due_date"] });
                }
            }
            Ok(out)
        }

        "aggiungi_commento" => {
            let id = need_i64(a, "id")?;
            let text = arg_str(a, "testo").ok_or("Manca il testo del commento")?;
            ctx.call(Method::POST, &format!("/work-items/{id}/comments"), Some(json!({ "body": text }))).await?;
            Ok(json!(format!("Commento aggiunto a EF-{id}")))
        }

        "aggiungi_attivita" => {
            let id = need_i64(a, "lavoro_id")?;
            arg_str(a, "titolo").ok_or("Manca il titolo dell'attività")?;
            let body = rename(
                a,
                &[
                    ("titolo", "title"),
                    ("assegnata_a", "assignee_id"),
                    ("inizio", "start_date"),
                    ("durata_giorni", "duration_days"),
                    ("dopo_attivita_id", "predecessor_id"),
                    ("traguardo", "is_milestone"),
                ],
            );
            let t = ctx.call(Method::POST, &format!("/work-items/{id}/tasks"), Some(Value::Object(body))).await?;
            Ok(json!({ "attivita_creata": { "id": t["id"], "titolo": t["title"], "lavoro": format!("EF-{id}") } }))
        }

        "aggiorna_attivita" => {
            let id = need_i64(a, "id")?;
            if a.get("elimina").and_then(Value::as_bool).unwrap_or(false) {
                ctx.call(Method::DELETE, &format!("/tasks/{id}"), None).await?;
                return Ok(json!(format!("Attività {id} eliminata")));
            }
            let body = rename(
                a,
                &[
                    ("fatta", "done"),
                    ("titolo", "title"),
                    ("assegnata_a", "assignee_id"),
                    ("inizio", "start_date"),
                    ("durata_giorni", "duration_days"),
                    ("avanzamento", "progress"),
                    ("dopo_attivita_id", "predecessor_id"),
                ],
            );
            if body.is_empty() {
                return Err("Indica almeno un campo da modificare".into());
            }
            let t = ctx.call(Method::PATCH, &format!("/tasks/{id}"), Some(Value::Object(body))).await?;
            Ok(json!({ "attivita": {
                "id": t["id"], "titolo": t["title"], "fatta": t["done"], "avanzamento": t["progress"],
                "lavoro": format!("EF-{}", t["work_item_id"]),
            } }))
        }

        "registra_ore" => {
            let id = need_i64(a, "lavoro_id")?;
            let hours = a.get("ore").and_then(Value::as_f64).ok_or("Manca il numero di ore")?;
            let mut body = json!({
                "work_item_id": id,
                "hours": hours,
                "date": arg_str(a, "data").map(String::from).unwrap_or_else(today),
                "note": arg_str(a, "nota").unwrap_or(""),
            });
            if let Some(p) = arg_i64(a, "persona_id") {
                body["user_id"] = json!(p);
            }
            let e = ctx.call(Method::POST, "/time-entries", Some(body)).await?;
            Ok(json!(format!("Registrate {} ore su EF-{id} il {}", e["hours"], e["date"].as_str().unwrap_or(""))))
        }

        "ore_registrate" => {
            let r = Refs::load(ctx).await?;
            let mut a = a.clone();
            if let (None, Some(n)) = (arg_i64(&a, "persona_id"), arg_str(&a, "persona").map(String::from)) {
                a.insert("persona_id".into(), json!(extra::user_id_by_name(&r, &n)?));
            }
            let a = &a;
            let mut q = Vec::new();
            for (arg, key) in [("persona_id", "user_id"), ("lavoro_id", "work_item_id")] {
                if let Some(v) = arg_i64(a, arg) {
                    q.push(format!("{key}={v}"));
                }
            }
            for (arg, key) in [("dal", "from"), ("al", "to")] {
                if let Some(v) = arg_str(a, arg) {
                    if !crate::api::valid_date(&v) {
                        return Err(format!("Data non valida: {v} (usa AAAA-MM-GG)"));
                    }
                    q.push(format!("{key}={v}"));
                }
            }
            let list = ctx.get(&format!("/time-entries?{}", q.join("&"))).await?;
            let entries = list.as_array().cloned().unwrap_or_default();
            let titles: BTreeMap<i64, String> = if entries.is_empty() {
                BTreeMap::new()
            } else {
                ctx.get("/work-items?scope=all")
                    .await?
                    .as_array()
                    .map(|v| {
                        v.iter()
                            .filter_map(|w| Some((w["id"].as_i64()?, w["title"].as_str()?.to_string())))
                            .collect()
                    })
                    .unwrap_or_default()
            };
            let mut total = 0.0;
            let mut per_user: BTreeMap<String, f64> = BTreeMap::new();
            let mut per_item: BTreeMap<i64, f64> = BTreeMap::new();
            for e in &entries {
                let h = e["hours"].as_f64().unwrap_or(0.0);
                total += h;
                let who = r.user(&e["user_id"]).as_str().unwrap_or("?").to_string();
                *per_user.entry(who).or_default() += h;
                *per_item.entry(e["work_item_id"].as_i64().unwrap_or(0)).or_default() += h;
            }
            let round = |h: f64| (h * 100.0).round() / 100.0;
            let detail = a.get("dettaglio").and_then(Value::as_bool).unwrap_or(entries.len() <= 200);
            let mut out = json!({
                "totale_ore": round(total),
                "registrazioni": entries.len(),
                "per_persona": per_user.iter().map(|(k, v)| json!({ "persona": k, "ore": round(*v) })).collect::<Vec<_>>(),
                "per_lavoro": per_item.iter().map(|(k, v)| json!({
                    "lavoro": format!("EF-{k}"), "titolo": titles.get(k), "ore": round(*v)
                })).collect::<Vec<_>>(),
            });
            if detail {
                out["dettaglio"] = json!(entries
                    .iter()
                    .map(|e| json!({
                        "id": e["id"], "data": e["date"], "persona": r.user(&e["user_id"]),
                        "lavoro": format!("EF-{}", e["work_item_id"]), "ore": e["hours"], "nota": e["note"],
                    }))
                    .collect::<Vec<_>>());
            }
            Ok(out)
        }

        "attivita_recenti" => {
            let mut q = vec![format!("limit={}", arg_i64(a, "limite").unwrap_or(20).clamp(1, 200))];
            if let Some(v) = arg_i64(a, "lavoro_id") {
                q.push(format!("work_item_id={v}"));
            }
            if let Some(v) = arg_i64(a, "progetto_id") {
                q.push(format!("project_id={v}"));
            }
            let r = Refs::load(ctx).await?;
            let list = ctx.get(&format!("/activity?{}", q.join("&"))).await?;
            let what = |x: &Value| -> String {
                let d = x["detail"].as_str().unwrap_or("");
                match x["action"].as_str().unwrap_or("") {
                    "created" => "ha creato".into(),
                    "status" => format!("ha impostato lo stato «{}»", label(STATUS, &x["detail"]).as_str().unwrap_or(d)),
                    "assigned" => format!(
                        "ha assegnato a {}",
                        d.parse::<i64>().ok().and_then(|id| r.user(&json!(id)).as_str().map(String::from)).unwrap_or("nessuno".into())
                    ),
                    "commented" => "ha commentato".into(),
                    "mentioned" => format!(
                        "ha menzionato {} in un commento",
                        d.parse::<i64>().ok().and_then(|id| r.user(&json!(id)).as_str().map(String::from)).unwrap_or("qualcuno".into())
                    ),
                    "logged" => format!("ha registrato {d} ore"),
                    "project_created" => "ha creato il progetto".into(),
                    "project_status" => format!("ha impostato lo stato del progetto «{}»", label(PROJECT_STATUS, &x["detail"]).as_str().unwrap_or(d)),
                    other if d.is_empty() => format!("ha aggiornato ({other})"),
                    other => format!("ha aggiornato ({other}: {d})"),
                }
            };
            Ok(json!(list
                .as_array()
                .map(|v| v
                    .iter()
                    .map(|x| json!({
                        "quando": x["created_at"], "chi": x["actor_name"], "cosa": what(x),
                        "lavoro": x["work_item_id"].as_i64().map(|i| format!("EF-{i}")),
                        "titolo_lavoro": x["work_item_title"],
                    }))
                    .collect::<Vec<_>>())
                .unwrap_or_default()))
        }

        "crea_cliente" => {
            arg_str(a, "nome").ok_or("Manca il nome del cliente")?;
            let body = rename(
                a,
                &[("nome", "name"), ("referente", "contact"), ("email", "email"), ("telefono", "phone"), ("note", "notes")],
            );
            let c = ctx.call(Method::POST, "/customers", Some(Value::Object(body))).await?;
            Ok(json!({ "cliente_creato": { "id": c["id"], "nome": c["name"] } }))
        }

        _ => Err(format!("Strumento sconosciuto: {name}")),
    }
}
