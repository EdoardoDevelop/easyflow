//! Strumenti MCP di riepilogo e gestione (0.4.9): panoramica, agenda, clienti, ore per cliente, carico del team,
//! progetti e traguardi, modifiche a più lavori, correzione delle ore; più i prompt pronti (rapporto per il
//! cliente, riepilogo della settimana, ecc.). Come gli altri strumenti passano tutti dalle API interne con la
//! chiave dell'utente, quindi valgono gli stessi permessi e la stessa validazione.

use std::collections::{BTreeMap, HashSet};

use axum::http::Method;
use chrono::{Datelike, Duration, NaiveDate};
use serde_json::{json, Map, Value};

use super::*;

// ---------------------------------------------------------------- nomi di clienti e persone

/// Nome confrontabile: minuscole, senza accenti, punteggiatura e forma societaria (Srl, S.p.A., …).
/// Stesse regole di `normName` in `web/src/lib/customerPrefix.ts`.
pub(super) fn norm_name(s: &str) -> String {
    let plain: String = s
        .to_lowercase()
        .chars()
        .map(|c| match c {
            'à' | 'á' | 'â' | 'ä' | 'ã' => 'a',
            'è' | 'é' | 'ê' | 'ë' => 'e',
            'ì' | 'í' | 'î' | 'ï' => 'i',
            'ò' | 'ó' | 'ô' | 'ö' | 'õ' => 'o',
            'ù' | 'ú' | 'û' | 'ü' => 'u',
            'ç' => 'c',
            'ñ' => 'n',
            c if c.is_alphanumeric() => c,
            '&' => '&',
            _ => ' ',
        })
        .collect();
    let words: Vec<&str> = plain.split_whitespace().collect();
    const LEGAL: &[&[&str]] = &[
        &["s", "r", "l", "s"],
        &["s", "r", "l"],
        &["s", "p", "a"],
        &["s", "a", "s"],
        &["s", "n", "c"],
        &["srls"],
        &["srl"],
        &["spa"],
        &["snc"],
        &["sas"],
        &["ltd"],
        &["gmbh"],
        &["&", "c"],
    ];
    let mut out: Vec<&str> = Vec::new();
    let mut i = 0;
    'outer: while i < words.len() {
        for l in LEGAL {
            if words[i..].starts_with(l) {
                i += l.len();
                continue 'outer;
            }
        }
        if words[i] != "&" {
            out.push(words[i]);
        }
        i += 1;
    }
    out.join(" ")
}

/// Cerca per nome in un elenco (`name`): nome uguale, poi inizio del nome, poi nome che lo contiene; un solo
/// risultato, preferendo gli elementi attivi. `hidden` dice se un elemento è archiviato o disattivato.
fn find_by_name<'a>(list: &'a [Value], name: &str, hidden: impl Fn(&Value) -> bool) -> Result<&'a Value, Vec<&'a str>> {
    let key = norm_name(name);
    if key.is_empty() {
        return Err(vec![]);
    }
    let norm = |v: &Value| norm_name(v["name"].as_str().unwrap_or(""));
    let mut candidates = Vec::new();
    for pool in [list.iter().filter(|v| !hidden(v)).collect::<Vec<_>>(), list.iter().filter(|v| hidden(v)).collect()] {
        let tests: [&dyn Fn(&str) -> bool; 3] =
            [&|n| n == key, &|n| n.starts_with(&format!("{key} ")), &|n| n.contains(&key)];
        for t in tests {
            let found: Vec<&Value> = pool.iter().copied().filter(|v| t(&norm(v))).collect();
            match found.len() {
                1 => return Ok(found[0]),
                0 => {}
                _ => {
                    candidates = found.iter().filter_map(|v| v["name"].as_str()).collect();
                    return Err(candidates);
                }
            }
        }
    }
    Err(candidates)
}

pub(super) fn customer_id_by_name(r: &Refs, name: &str) -> Result<i64, String> {
    match find_by_name(&r.customers, name, |c| c["archived"] == json!(true)) {
        Ok(c) => c["id"].as_i64().ok_or_else(|| "Cliente senza id".into()),
        Err(c) if c.is_empty() => Err(format!("Nessun cliente corrisponde a «{name}». Puoi crearlo con crea_cliente.")),
        Err(c) => Err(format!("«{name}» corrisponde a più clienti: {}. Usa cliente_id.", c.join(", "))),
    }
}

pub(super) fn user_id_by_name(r: &Refs, name: &str) -> Result<i64, String> {
    match find_by_name(&r.users, name, |u| u["active"] == json!(false)) {
        Ok(u) => u["id"].as_i64().ok_or_else(|| "Persona senza id".into()),
        Err(c) if c.is_empty() => Err(format!("Nessuna persona corrisponde a «{name}»")),
        Err(c) => Err(format!("«{name}» corrisponde a più persone: {}. Usa l'id.", c.join(", "))),
    }
}

/// «Talenti: cambio telefono interno 200» → (id di Talenti, «Cambio telefono interno 200»), come l'inserimento
/// rapido dell'app. Solo con un cliente esistente e non ambiguo; altrimenti `None` e il titolo resta com'è.
pub(super) fn customer_prefix(r: &Refs, title: &str) -> Option<(i64, String)> {
    let (name, rest) = title.split_once(':')?;
    let name = name.trim();
    let rest = rest.trim();
    if name.chars().count() < 2 || name.chars().count() > 60 || rest.is_empty() || name.contains('\n') {
        return None;
    }
    if ["http", "https", "ftp", "mailto"].contains(&name.to_lowercase().as_str()) || name.ends_with(|c: char| c.is_ascii_digit()) {
        return None;
    }
    // Solo nome uguale o inizio del nome (come nell'app), non «contiene».
    let key = norm_name(name);
    let mut found = None;
    for pool in [false, true] {
        let list: Vec<&Value> = r.customers.iter().filter(|c| (c["archived"] == json!(true)) == pool).collect();
        let exact: Vec<&&Value> = list.iter().filter(|c| norm_name(c["name"].as_str().unwrap_or("")) == key).collect();
        let starts: Vec<&&Value> =
            list.iter().filter(|c| norm_name(c["name"].as_str().unwrap_or("")).starts_with(&format!("{key} "))).collect();
        if exact.len() == 1 {
            found = exact[0]["id"].as_i64();
            break;
        }
        if exact.is_empty() && starts.len() == 1 {
            found = starts[0]["id"].as_i64();
            break;
        }
        if !exact.is_empty() || !starts.is_empty() {
            return None;
        }
    }
    let mut chars = rest.chars();
    let title = chars.next().map(|f| f.to_uppercase().collect::<String>() + chars.as_str()).unwrap_or_default();
    found.map(|id| (id, title))
}

// ---------------------------------------------------------------- utilità

fn day(s: &str) -> Option<NaiveDate> {
    NaiveDate::parse_from_str(s.get(..10)?, "%Y-%m-%d").ok()
}

fn today_d() -> NaiveDate {
    day(&today()).unwrap_or_default()
}

fn date_arg(a: &Args, k: &str, default: NaiveDate) -> Result<NaiveDate, String> {
    match arg_str(a, k) {
        None => Ok(default),
        Some(v) => day(v.trim()).filter(|_| crate::api::valid_date(v.trim())).ok_or(format!("Data non valida: {v} (usa AAAA-MM-GG)")),
    }
}

fn period(a: &Args, from: NaiveDate, to: NaiveDate) -> Result<(NaiveDate, NaiveDate), String> {
    let (f, t) = (date_arg(a, "dal", from)?, date_arg(a, "al", to)?);
    if t < f {
        return Err("La data «al» viene prima di «dal»".into());
    }
    if (t - f).num_days() > 731 {
        return Err("Periodo troppo lungo (al massimo due anni)".into());
    }
    Ok((f, t))
}

fn month_start(d: NaiveDate) -> NaiveDate {
    d.with_day(1).unwrap_or(d)
}

fn days_since(v: &Value, today: NaiveDate) -> Option<i64> {
    v.as_str().and_then(day).map(|d| (today - d).num_days())
}

fn round(h: f64) -> f64 {
    (h * 100.0).round() / 100.0
}

/// Toglie i campi vuoti (meno testo da leggere per Claude).
fn compact(mut v: Value) -> Value {
    if let Some(o) = v.as_object_mut() {
        o.retain(|_, x| !(x.is_null() || x.as_array().is_some_and(|a| a.is_empty()) || x.as_str() == Some("")));
    }
    v
}

fn closed(w: &Value) -> bool {
    matches!(w["status"].as_str(), Some("done" | "cancelled"))
}

fn involves(w: &Value, p: i64) -> bool {
    w["owner_id"].as_i64() == Some(p) || w["collaborators"].as_array().is_some_and(|c| c.iter().any(|u| u.as_i64() == Some(p)))
}

/// Un lavoro in poche righe, per gli elenchi.
fn brief(w: &Value, r: &Refs, today: NaiveDate) -> Value {
    compact(json!({
        "codice": format!("EF-{}", w["id"]),
        "titolo": w["title"],
        "stato": label(STATUS, &w["status"]),
        "priorita": if matches!(w["priority"].as_str(), Some("urgent" | "high")) { label(PRIORITY, &w["priority"]) } else { Value::Null },
        "responsabile": r.user(&w["owner_id"]),
        "cliente": r.customer(&w["customer_id"]),
        "progetto": r.project(&w["project_id"]),
        "inizio": w["start_date"],
        "ora_inizio": w["start_time"],
        "scadenza": w["due_date"],
        "ora_scadenza": w["due_time"],
        "aperto_da_giorni": if closed(w) { Value::Null } else { json!(days_since(&w["created_at"], today)) },
        "ultima_modifica_giorni_fa": if closed(w) { Value::Null } else { json!(days_since(&w["updated_at"], today)) },
        "completato_il": w["completed_at"].as_str().and_then(|s| s.get(..10)),
    }))
}

fn arr(v: Value) -> Vec<Value> {
    v.as_array().cloned().unwrap_or_default()
}

/// `cliente_id` oppure `cliente` (nome) degli argomenti.
fn customer_arg(a: &Args, r: &Refs) -> Result<Option<i64>, String> {
    if let Some(id) = arg_i64(a, "cliente_id") {
        return Ok(Some(id));
    }
    arg_str(a, "cliente").map(|n| customer_id_by_name(r, n)).transpose()
}

fn person_arg(a: &Args, r: &Refs) -> Result<Option<i64>, String> {
    if let Some(id) = arg_i64(a, "persona_id") {
        return Ok(Some(id));
    }
    arg_str(a, "persona").map(|n| user_id_by_name(r, n)).transpose()
}

const PROJECT_MAP: &[(&str, &str)] = &[
    ("nome", "name"),
    ("descrizione", "description"),
    ("cliente_id", "customer_id"),
    ("responsabile_id", "owner_id"),
    ("stato", "status"),
    ("inizio", "start_date"),
    ("fine", "end_date"),
];

fn project_body(a: &Args, r: &Refs) -> Result<Map<String, Value>, String> {
    let mut body = rename(a, PROJECT_MAP);
    if !a.contains_key("cliente_id") {
        if let Some(n) = arg_str(a, "cliente") {
            body.insert("customer_id".into(), json!(customer_id_by_name(r, n)?));
        }
    }
    if !a.contains_key("responsabile_id") {
        if let Some(n) = arg_str(a, "responsabile") {
            body.insert("owner_id".into(), json!(user_id_by_name(r, n)?));
        }
    }
    Ok(body)
}

fn project_out(p: &Value, r: &Refs) -> Value {
    compact(json!({
        "id": p["id"], "nome": p["name"], "stato": label(PROJECT_STATUS, &p["status"]),
        "cliente": r.customer(&p["customer_id"]), "responsabile": r.user(&p["owner_id"]),
        "inizio": p["start_date"], "fine": p["end_date"],
    }))
}

// ---------------------------------------------------------------- definizioni

pub(super) fn tools() -> Vec<Value> {
    let ro = json!({ "readOnlyHint": true, "openWorldHint": false });
    let rw = json!({ "readOnlyHint": false, "destructiveHint": false, "openWorldHint": false });
    let rd = json!({ "readOnlyHint": false, "destructiveHint": true, "openWorldHint": false });
    let date = |d: &str| json!({ "type": "string", "description": format!("{d} (AAAA-MM-GG)") });
    let id = |d: &str| json!({ "type": "integer", "description": d });
    let text = |d: &str| json!({ "type": "string", "description": d });
    let status: Vec<&str> = STATUS.iter().map(|(c, _)| *c).collect();
    let prio: Vec<&str> = PRIORITY.iter().map(|(c, _)| *c).collect();
    let pstatus: Vec<&str> = PROJECT_STATUS.iter().map(|(c, _)| *c).collect();
    let project_fields = json!({
        "nome": { "type": "string" },
        "descrizione": { "type": "string" },
        "cliente_id": { "type": ["integer", "null"], "description": "Id del cliente (null per togliere)" },
        "cliente": text("Nome del cliente, in alternativa a cliente_id"),
        "responsabile_id": { "type": ["integer", "null"], "description": "Id del responsabile (null per togliere)" },
        "responsabile": text("Nome del responsabile, in alternativa a responsabile_id"),
        "stato": { "type": "string", "enum": pstatus, "description": "planned=Pianificato, active=Attivo, on_hold=In pausa, done=Concluso" },
        "inizio": { "type": ["string", "null"], "description": "Data di inizio (AAAA-MM-GG)" },
        "fine": { "type": ["string", "null"], "description": "Scadenza del progetto (AAAA-MM-GG)" },
    });
    let mut project_update = project_fields.clone();
    project_update["id"] = id("Id del progetto");
    let one_item = json!({
        "type": "object",
        "description": "Stessi campi di crea_lavoro (titolo obbligatorio).",
        "properties": {
            "titolo": { "type": "string", "description": "Con «Cliente: testo» il cliente viene riconosciuto dal nome" },
            "descrizione": { "type": "string" },
            "categoria": { "type": "string" },
            "stato": { "type": "string", "enum": status },
            "priorita": { "type": "string", "enum": prio },
            "responsabile_id": { "type": ["integer", "null"] },
            "responsabile": text("Nome del responsabile"),
            "cliente_id": { "type": ["integer", "null"] },
            "cliente": text("Nome del cliente"),
            "progetto_id": { "type": ["integer", "null"] },
            "inizio": { "type": ["string", "null"] },
            "scadenza": { "type": ["string", "null"] },
            "ora_inizio": { "type": ["string", "null"] },
            "ora_scadenza": { "type": ["string", "null"] },
            "host": { "type": ["string", "null"] },
            "riferimento_esterno": { "type": ["string", "null"] },
            "stima_ore": { "type": ["number", "null"] },
            "tag": { "type": "array", "items": { "type": "string" } },
            "collaboratori_ids": { "type": "array", "items": { "type": "integer" } }
        },
        "required": ["titolo"]
    });
    vec![
        json!({
            "name": "panoramica",
            "title": "Panoramica: cosa c'è da fare",
            "description": "Situazione di oggi per il team o per una persona: scaduti, in scadenza oggi e nei prossimi 7 giorni, in corso, bloccati o in attesa, fermi da tempo, da smistare, senza responsabile; più le ore registrate oggi. È il punto di partenza per «cosa devo fare oggi?» o «com'è messo il team?».",
            "inputSchema": { "type": "object", "properties": {
                "persona_id": id("Solo i lavori in cui è coinvolta questa persona"),
                "persona": text("Nome della persona, in alternativa a persona_id"),
                "solo_miei": { "type": "boolean", "description": "Solo i lavori di chi è collegato" },
                "giorni_fermo": { "type": "integer", "description": "Dopo quanti giorni senza modifiche un lavoro aperto è «fermo» (predefinito 14)" },
                "limite": { "type": "integer", "description": "Massimo di lavori per sezione (predefinito 15)" }
            } },
            "annotations": ro,
        }),
        json!({
            "name": "agenda",
            "title": "Agenda",
            "description": "Giorno per giorno: lavori che iniziano o scadono (con l'ora, se c'è) e attività del Gantt in corso nel periodo. Predefinito: oggi e i 6 giorni successivi.",
            "inputSchema": { "type": "object", "properties": {
                "dal": date("Dal giorno (predefinito oggi)"),
                "al": date("Al giorno (predefinito dal + 6 giorni)"),
                "persona_id": id("Solo questa persona"),
                "persona": text("Nome della persona, in alternativa a persona_id"),
                "includi_completati": { "type": "boolean", "description": "Mostra anche i lavori già completati (predefinito no)" }
            } },
            "annotations": ro,
        }),
        json!({
            "name": "riepilogo_cliente",
            "title": "Riepilogo di un cliente",
            "description": "Tutto su un cliente in un periodo: anagrafica, progetti, cose aperte (da quanto), lavori completati nel periodo e ore registrate per persona e per lavoro con le note. Serve per il rapporto mensile, per preparare una telefonata o per la fattura. Periodo predefinito: dall'inizio del mese a oggi.",
            "inputSchema": { "type": "object", "properties": {
                "cliente_id": id("Id del cliente"),
                "cliente": text("Nome del cliente, in alternativa a cliente_id (anche parziale)"),
                "dal": date("Dal giorno"),
                "al": date("Al giorno"),
                "dettaglio_ore": { "type": "boolean", "description": "Includi le singole registrazioni con le note (predefinito sì)" }
            } },
            "annotations": ro,
        }),
        json!({
            "name": "ore_per_cliente",
            "title": "Ore per cliente",
            "description": "Ore registrate in un periodo raggruppate per cliente (e per persona e progetto dentro ogni cliente), dalla più alta. Le ore su lavori senza cliente sono in «Senza cliente». Periodo predefinito: dall'inizio del mese a oggi.",
            "inputSchema": { "type": "object", "properties": {
                "dal": date("Dal giorno"),
                "al": date("Al giorno"),
                "persona_id": id("Solo le ore di questa persona")
            } },
            "annotations": ro,
        }),
        json!({
            "name": "carico_team",
            "title": "Carico del team",
            "description": "Per ogni persona attiva: lavori aperti (come responsabile e come collaboratore), scaduti, in scadenza nel periodo, ore stimate ancora da fare, ore registrate nel periodo e ore settimanali previste. Più i lavori aperti senza responsabile. Periodo predefinito: la settimana in corso.",
            "inputSchema": { "type": "object", "properties": {
                "dal": date("Dal giorno (predefinito lunedì)"),
                "al": date("Al giorno (predefinito domenica)")
            } },
            "annotations": ro,
        }),
        json!({
            "name": "dettaglio_progetto",
            "title": "Dettaglio di un progetto",
            "description": "Un progetto con avanzamento, scadenza (giorni mancanti o di ritardo), ore stimate e registrate, traguardi, lavori e attività in ritardo.",
            "inputSchema": { "type": "object", "properties": { "id": id("Id del progetto (vedi riferimenti)") }, "required": ["id"] },
            "annotations": ro,
        }),
        json!({
            "name": "crea_lavori",
            "title": "Crea più lavori",
            "description": "Crea più lavori in una volta (massimo 50), per esempio da un'email, un verbale o un elenco di appunti. Ogni lavoro ha gli stessi campi di crea_lavoro; con un titolo «Cliente: testo» il cliente viene riconosciuto se esiste. Restituisce i lavori creati e gli eventuali errori riga per riga.",
            "inputSchema": { "type": "object", "properties": {
                "lavori": { "type": "array", "items": one_item, "minItems": 1, "maxItems": 50 }
            }, "required": ["lavori"] },
            "annotations": rw,
        }),
        json!({
            "name": "aggiorna_lavori",
            "title": "Aggiorna più lavori",
            "description": "Applica le stesse modifiche a più lavori (massimo 100): per esempio chiuderli, riassegnarli, spostarne la scadenza o metterli in un progetto. Gli altri campi restano com'erano.",
            "inputSchema": { "type": "object", "properties": {
                "ids": { "type": "array", "items": { "type": "integer" }, "description": "Id dei lavori" },
                "stato": { "type": "string", "enum": status },
                "priorita": { "type": "string", "enum": prio },
                "categoria": { "type": "string" },
                "responsabile_id": { "type": ["integer", "null"] },
                "responsabile": text("Nome del responsabile"),
                "cliente_id": { "type": ["integer", "null"] },
                "cliente": text("Nome del cliente"),
                "progetto_id": { "type": ["integer", "null"] },
                "inizio": { "type": ["string", "null"] },
                "scadenza": { "type": ["string", "null"] },
                "tag": { "type": "array", "items": { "type": "string" }, "description": "Sostituisce i tag" }
            }, "required": ["ids"] },
            "annotations": rw,
        }),
        json!({
            "name": "crea_progetto",
            "title": "Crea un progetto",
            "description": "Crea un progetto (stato predefinito: pianificato). Poi i lavori si collegano con progetto_id.",
            "inputSchema": { "type": "object", "properties": project_fields, "required": ["nome"] },
            "annotations": rw,
        }),
        json!({
            "name": "aggiorna_progetto",
            "title": "Aggiorna un progetto",
            "description": "Modifica nome, descrizione, cliente, responsabile, stato o date di un progetto.",
            "inputSchema": { "type": "object", "properties": project_update, "required": ["id"] },
            "annotations": rw,
        }),
        json!({
            "name": "aggiungi_traguardo",
            "title": "Aggiungi un traguardo",
            "description": "Aggiunge un traguardo (milestone) con data a un progetto.",
            "inputSchema": { "type": "object", "properties": {
                "progetto_id": id("Id del progetto"),
                "titolo": { "type": "string" },
                "data": date("Data del traguardo")
            }, "required": ["progetto_id", "titolo", "data"] },
            "annotations": rw,
        }),
        json!({
            "name": "aggiorna_traguardo",
            "title": "Aggiorna o elimina un traguardo",
            "description": "Segna un traguardo come raggiunto, ne cambia titolo o data, oppure lo elimina (elimina=true).",
            "inputSchema": { "type": "object", "properties": {
                "id": id("Id del traguardo (vedi dettaglio_progetto)"),
                "titolo": { "type": "string" },
                "data": date("Nuova data"),
                "fatto": { "type": "boolean" },
                "elimina": { "type": "boolean" }
            }, "required": ["id"] },
            "annotations": rd,
        }),
        json!({
            "name": "aggiorna_cliente",
            "title": "Aggiorna un cliente",
            "description": "Modifica l'anagrafica di un cliente (nome, referente, email, telefono, note) o lo archivia.",
            "inputSchema": { "type": "object", "properties": {
                "id": id("Id del cliente"),
                "cliente": text("Nome attuale del cliente, in alternativa a id"),
                "nome": text("Nuovo nome"),
                "referente": { "type": "string" },
                "email": { "type": "string" },
                "telefono": { "type": "string" },
                "note": { "type": "string" },
                "archiviato": { "type": "boolean" }
            } },
            "annotations": rw,
        }),
        json!({
            "name": "modifica_ore",
            "title": "Correggi o elimina ore",
            "description": "Corregge una registrazione di ore (ore, data, nota o lavoro) oppure la elimina (elimina=true). L'id è nel dettaglio di ore_registrate o riepilogo_cliente. Un membro può modificare solo le proprie.",
            "inputSchema": { "type": "object", "properties": {
                "id": id("Id della registrazione"),
                "ore": { "type": "number" },
                "data": date("Giorno"),
                "nota": { "type": "string" },
                "lavoro_id": id("Sposta su questo lavoro"),
                "elimina": { "type": "boolean" }
            }, "required": ["id"] },
            "annotations": rd,
        }),
    ]
}

// ---------------------------------------------------------------- esecuzione

pub(super) async fn run(ctx: &Ctx, name: &str, a: &Args) -> Option<Result<Value, String>> {
    let r = match name {
        "panoramica" => panoramica(ctx, a).await,
        "agenda" => agenda(ctx, a).await,
        "riepilogo_cliente" => riepilogo_cliente(ctx, a).await,
        "ore_per_cliente" => ore_per_cliente(ctx, a).await,
        "carico_team" => carico_team(ctx, a).await,
        "dettaglio_progetto" => dettaglio_progetto(ctx, a).await,
        "crea_lavori" => crea_lavori(ctx, a).await,
        "aggiorna_lavori" => aggiorna_lavori(ctx, a).await,
        "crea_progetto" => crea_progetto(ctx, a).await,
        "aggiorna_progetto" => aggiorna_progetto(ctx, a).await,
        "aggiungi_traguardo" => aggiungi_traguardo(ctx, a).await,
        "aggiorna_traguardo" => aggiorna_traguardo(ctx, a).await,
        "aggiorna_cliente" => aggiorna_cliente(ctx, a).await,
        "modifica_ore" => modifica_ore(ctx, a).await,
        _ => return None,
    };
    Some(r)
}

async fn panoramica(ctx: &Ctx, a: &Args) -> Result<Value, String> {
    let r = Refs::load(ctx).await?;
    let me = ctx.get("/auth/me").await?;
    let person = if a.get("solo_miei").and_then(Value::as_bool).unwrap_or(false) { me["id"].as_i64() } else { person_arg(a, &r)? };
    let stale_days = arg_i64(a, "giorni_fermo").unwrap_or(14).clamp(1, 365);
    let limit = arg_i64(a, "limite").unwrap_or(15).clamp(1, 100) as usize;
    let today = today_d();
    let (t, now) = (today.to_string(), now_hm());
    let week = (today + Duration::days(7)).to_string();
    let items: Vec<Value> = arr(ctx.get("/work-items").await?).into_iter().filter(|w| person.is_none_or(|p| involves(w, p))).collect();

    let mut sections: Vec<(&str, Vec<&Value>)> = vec![
        ("scaduti", items.iter().filter(|w| is_late(w, &t, &now)).collect()),
        (
            "scadono_oggi",
            items.iter().filter(|w| w["due_date"].as_str() == Some(t.as_str()) && !is_late(w, &t, &now)).collect(),
        ),
        (
            "scadono_nei_prossimi_7_giorni",
            items.iter().filter(|w| w["due_date"].as_str().is_some_and(|d| d > t.as_str() && d <= week.as_str())).collect(),
        ),
        ("in_corso", items.iter().filter(|w| w["status"] == "in_progress").collect()),
        ("bloccati_o_in_attesa", items.iter().filter(|w| matches!(w["status"].as_str(), Some("blocked" | "waiting"))).collect()),
        (
            "fermi",
            items
                .iter()
                .filter(|w| w["status"] != "inbox" && days_since(&w["updated_at"], today).is_some_and(|d| d >= stale_days))
                .collect(),
        ),
        ("da_smistare", items.iter().filter(|w| w["status"] == "inbox").collect()),
        ("senza_responsabile", items.iter().filter(|w| w["owner_id"].is_null()).collect()),
    ];
    // Scadenze in ordine di data e ora; i fermi dal più vecchio.
    for (k, list) in sections.iter_mut() {
        if *k == "fermi" {
            list.sort_by_key(|w| w["updated_at"].as_str().unwrap_or("").to_string());
        } else {
            list.sort_by_key(|w| (w["due_date"].as_str().unwrap_or("9999").to_string(), w["due_time"].as_str().unwrap_or("99").to_string()));
        }
    }
    let mut out = Map::new();
    out.insert("oggi".into(), json!(t));
    out.insert("ora".into(), json!(now));
    out.insert("per".into(), person.map(|p| r.user(&json!(p))).unwrap_or(json!("tutto il team")));
    out.insert("lavori_aperti".into(), json!(items.len()));
    out.insert("giorni_per_considerare_fermo".into(), json!(stale_days));
    for (k, list) in sections {
        out.insert(
            k.into(),
            json!({ "totale": list.len(), "lavori": list.iter().take(limit).map(|w| brief(w, &r, today)).collect::<Vec<_>>() }),
        );
    }
    let mut q = format!("/time-entries?from={t}&to={t}");
    if let Some(p) = person {
        q.push_str(&format!("&user_id={p}"));
    }
    let hours: f64 = arr(ctx.get(&q).await?).iter().filter_map(|e| e["hours"].as_f64()).sum();
    out.insert("ore_registrate_oggi".into(), json!(round(hours)));
    Ok(Value::Object(out))
}

async fn agenda(ctx: &Ctx, a: &Args) -> Result<Value, String> {
    let today = today_d();
    let from = date_arg(a, "dal", today)?;
    let (from, to) = period(a, from, from + Duration::days(6))?;
    if (to - from).num_days() > 92 {
        return Err("L'agenda copre al massimo tre mesi".into());
    }
    let r = Refs::load(ctx).await?;
    let person = person_arg(a, &r)?;
    let with_done = a.get("includi_completati").and_then(Value::as_bool).unwrap_or(false);
    let (items, tasks) = tokio::join!(ctx.get("/work-items?scope=all"), ctx.get("/tasks"));
    let items = arr(items?);
    let by_id: BTreeMap<i64, &Value> = items.iter().filter_map(|w| Some((w["id"].as_i64()?, w))).collect();
    let (f, t) = (from.to_string(), to.to_string());
    let in_range = |d: &str| d >= f.as_str() && d <= t.as_str();
    let mut days: BTreeMap<String, Vec<(String, Value)>> = BTreeMap::new();
    for w in &items {
        if w["status"] == "cancelled" || (!with_done && w["status"] == "done") || person.is_some_and(|p| !involves(w, p)) {
            continue;
        }
        let (s, d) = (w["start_date"].as_str(), w["due_date"].as_str());
        let mut push = |date: &str, kind: &str, time: &Value| {
            let mut e = brief(w, &r, today);
            e["evento"] = json!(kind);
            if let Some(o) = e.as_object_mut() {
                o.remove("aperto_da_giorni");
                o.remove("ultima_modifica_giorni_fa");
            }
            days.entry(date.to_string()).or_default().push((time.as_str().unwrap_or("").to_string(), e));
        };
        match (s, d) {
            (Some(s), Some(d)) if s == d && in_range(s) => push(s, "inizia e scade", &w["start_time"]),
            _ => {
                if let Some(s) = s.filter(|s| in_range(s)) {
                    push(s, "inizia", &w["start_time"]);
                }
                if let Some(d) = d.filter(|d| in_range(d)) {
                    push(d, "scade", &w["due_time"]);
                }
            }
        }
    }
    // Attività del Gantt: compaiono il primo giorno del periodo in cui sono in corso.
    let mut gantt = Vec::new();
    for k in arr(tasks?) {
        let Some(start) = k["start_date"].as_str().and_then(day) else { continue };
        if k["done"] == json!(true) {
            continue;
        }
        let end = start + Duration::days((k["duration_days"].as_i64().unwrap_or(1) - 1).max(0));
        if end < from || start > to {
            continue;
        }
        let Some(w) = k["work_item_id"].as_i64().and_then(|i| by_id.get(&i)) else { continue };
        if w["status"] == "cancelled" || w["status"] == "done" {
            continue;
        }
        let who = if k["assignee_id"].is_null() { w["owner_id"].as_i64() } else { k["assignee_id"].as_i64() };
        if person.is_some_and(|p| who != Some(p) && !involves(w, p)) {
            continue;
        }
        gantt.push(compact(json!({
            "attivita": k["title"], "lavoro": format!("EF-{}", w["id"]), "titolo_lavoro": w["title"],
            "dal": start.to_string(), "al": end.to_string(), "avanzamento": k["progress"],
            "assegnata_a": r.user(&json!(who)), "cliente": r.customer(&w["customer_id"]),
            "in_ritardo": end < today,
        })));
    }
    let names = ["lunedì", "martedì", "mercoledì", "giovedì", "venerdì", "sabato", "domenica"];
    let mut out_days = Vec::new();
    let mut d = from;
    while d <= to {
        let key = d.to_string();
        let mut list = days.remove(&key).unwrap_or_default();
        list.sort_by(|x, y| (x.0.is_empty(), &x.0).cmp(&(y.0.is_empty(), &y.0)));
        if !list.is_empty() {
            out_days.push(json!({
                "data": key, "giorno": names[d.weekday().num_days_from_monday() as usize],
                "eventi": list.into_iter().map(|(_, e)| e).collect::<Vec<_>>(),
            }));
        }
        d += Duration::days(1);
    }
    Ok(json!({
        "dal": from.to_string(), "al": to.to_string(),
        "per": person.map(|p| r.user(&json!(p))).unwrap_or(json!("tutto il team")),
        "giorni": out_days,
        "attivita_del_gantt_in_corso": gantt,
    }))
}

async fn riepilogo_cliente(ctx: &Ctx, a: &Args) -> Result<Value, String> {
    let r = Refs::load(ctx).await?;
    let cid = customer_arg(a, &r)?.ok_or("Indica il cliente (cliente_id o cliente)")?;
    let c = r.customers.iter().find(|c| c["id"].as_i64() == Some(cid)).ok_or("Cliente non trovato")?.clone();
    let today = today_d();
    let (from, to) = period(a, month_start(today), today)?;
    let (f, t) = (from.to_string(), to.to_string());
    let tq = format!("/time-entries?from={f}&to={t}");
    let (items, entries) = tokio::join!(ctx.get("/work-items?scope=all"), ctx.get(&tq));
    let items: Vec<Value> = arr(items?).into_iter().filter(|w| w["customer_id"].as_i64() == Some(cid)).collect();
    let ids: HashSet<i64> = items.iter().filter_map(|w| w["id"].as_i64()).collect();
    let titles: BTreeMap<i64, &Value> = items.iter().filter_map(|w| Some((w["id"].as_i64()?, &w["title"]))).collect();
    let entries: Vec<Value> = arr(entries?).into_iter().filter(|e| e["work_item_id"].as_i64().is_some_and(|i| ids.contains(&i))).collect();

    let mut open: Vec<&Value> = items.iter().filter(|w| !closed(w)).collect();
    open.sort_by_key(|w| w["created_at"].as_str().unwrap_or("").to_string());
    let done: Vec<&Value> = items
        .iter()
        .filter(|w| w["status"] == "done" && w["completed_at"].as_str().and_then(|s| s.get(..10)).is_some_and(|d| d >= f.as_str() && d <= t.as_str()))
        .collect();
    let created = items.iter().filter(|w| w["created_at"].as_str().and_then(|s| s.get(..10)).is_some_and(|d| d >= f.as_str() && d <= t.as_str())).count();

    let mut total = 0.0;
    let mut per_user: BTreeMap<String, f64> = BTreeMap::new();
    let mut per_item: BTreeMap<i64, f64> = BTreeMap::new();
    for e in &entries {
        let h = e["hours"].as_f64().unwrap_or(0.0);
        total += h;
        *per_user.entry(r.user(&e["user_id"]).as_str().unwrap_or("?").to_string()).or_default() += h;
        *per_item.entry(e["work_item_id"].as_i64().unwrap_or(0)).or_default() += h;
    }
    let mut out = json!({
        "cliente": compact(json!({
            "id": c["id"], "nome": c["name"], "referente": c["contact"], "email": c["email"], "telefono": c["phone"],
            "note": c["notes"], "archiviato": c["archived"],
        })),
        "periodo": { "dal": f, "al": t },
        "progetti": r.projects.iter().filter(|p| p["customer_id"].as_i64() == Some(cid)).map(|p| compact(json!({
            "id": p["id"], "nome": p["name"], "stato": label(PROJECT_STATUS, &p["status"]), "fine": p["end_date"],
            "lavori_aperti": p["open_items"], "lavori_totali": p["total_items"],
        }))).collect::<Vec<_>>(),
        "aperti": { "totale": open.len(), "lavori": open.iter().map(|w| brief(w, &r, today)).collect::<Vec<_>>() },
        "completati_nel_periodo": { "totale": done.len(), "lavori": done.iter().map(|w| brief(w, &r, today)).collect::<Vec<_>>() },
        "creati_nel_periodo": created,
        "ore": {
            "totale": round(total),
            "per_persona": per_user.iter().map(|(k, v)| json!({ "persona": k, "ore": round(*v) })).collect::<Vec<_>>(),
            "per_lavoro": per_item.iter().map(|(k, v)| json!({ "lavoro": format!("EF-{k}"), "titolo": titles.get(k), "ore": round(*v) })).collect::<Vec<_>>(),
        },
    });
    if a.get("dettaglio_ore").and_then(Value::as_bool).unwrap_or(true) {
        out["ore"]["dettaglio"] = json!(entries
            .iter()
            .map(|e| compact(json!({
                "id": e["id"], "data": e["date"], "persona": r.user(&e["user_id"]),
                "lavoro": format!("EF-{}", e["work_item_id"]), "ore": e["hours"], "nota": e["note"],
            })))
            .collect::<Vec<_>>());
    }
    Ok(out)
}

async fn ore_per_cliente(ctx: &Ctx, a: &Args) -> Result<Value, String> {
    let today = today_d();
    let (from, to) = period(a, month_start(today), today)?;
    let r = Refs::load(ctx).await?;
    let mut q = format!("/time-entries?from={from}&to={to}");
    if let Some(p) = person_arg(a, &r)? {
        q.push_str(&format!("&user_id={p}"));
    }
    let (items, entries) = tokio::join!(ctx.get("/work-items?scope=all"), ctx.get(&q));
    let items = arr(items?);
    let by_id: BTreeMap<i64, &Value> = items.iter().filter_map(|w| Some((w["id"].as_i64()?, w))).collect();
    #[derive(Default)]
    struct Acc {
        hours: f64,
        people: BTreeMap<String, f64>,
        projects: BTreeMap<String, f64>,
        items: HashSet<i64>,
    }
    let mut per: BTreeMap<String, Acc> = BTreeMap::new();
    let mut total = 0.0;
    for e in arr(entries?) {
        let h = e["hours"].as_f64().unwrap_or(0.0);
        total += h;
        let w = e["work_item_id"].as_i64().and_then(|i| by_id.get(&i));
        let customer = w.map(|w| r.customer(&w["customer_id"])).and_then(|c| c.as_str().map(String::from)).unwrap_or("Senza cliente".into());
        let acc = per.entry(customer).or_default();
        acc.hours += h;
        *acc.people.entry(r.user(&e["user_id"]).as_str().unwrap_or("?").into()).or_default() += h;
        let project = w.and_then(|w| r.project(&w["project_id"]).as_str().map(String::from)).unwrap_or("Senza progetto".into());
        *acc.projects.entry(project).or_default() += h;
        if let Some(i) = e["work_item_id"].as_i64() {
            acc.items.insert(i);
        }
    }
    let mut list: Vec<(String, Acc)> = per.into_iter().collect();
    list.sort_by(|x, y| y.1.hours.total_cmp(&x.1.hours));
    let pairs = |m: &BTreeMap<String, f64>, k: &str| {
        let mut v: Vec<(&String, &f64)> = m.iter().collect();
        v.sort_by(|x, y| y.1.total_cmp(x.1));
        v.into_iter().map(|(n, h)| json!({ k: n, "ore": round(*h) })).collect::<Vec<_>>()
    };
    Ok(json!({
        "periodo": { "dal": from.to_string(), "al": to.to_string() },
        "totale_ore": round(total),
        "clienti": list.iter().map(|(name, acc)| json!({
            "cliente": name, "ore": round(acc.hours), "lavori": acc.items.len(),
            "per_persona": pairs(&acc.people, "persona"), "per_progetto": pairs(&acc.projects, "progetto"),
        })).collect::<Vec<_>>(),
    }))
}

async fn carico_team(ctx: &Ctx, a: &Args) -> Result<Value, String> {
    let today = today_d();
    let monday = today - Duration::days(today.weekday().num_days_from_monday() as i64);
    let (from, to) = period(a, monday, monday + Duration::days(6))?;
    let (f, t) = (from.to_string(), to.to_string());
    let r = Refs::load(ctx).await?;
    let tq = format!("/time-entries?from={f}&to={t}");
    let (items, entries) = tokio::join!(ctx.get("/work-items"), ctx.get(&tq));
    let (items, entries) = (arr(items?), arr(entries?));
    let (td, now) = (today.to_string(), now_hm());
    let people: Vec<Value> = r
        .users
        .iter()
        .filter(|u| u["active"] != json!(false))
        .map(|u| {
            let id = u["id"].as_i64().unwrap_or(0);
            let mine: Vec<&Value> = items.iter().filter(|w| involves(w, id)).collect();
            let owned = mine.iter().filter(|w| w["owner_id"].as_i64() == Some(id)).count();
            let late = mine.iter().filter(|w| is_late(w, &td, &now)).count();
            let due = mine.iter().filter(|w| w["due_date"].as_str().is_some_and(|d| d >= f.as_str() && d <= t.as_str())).count();
            let remaining: f64 = mine
                .iter()
                .filter(|w| w["owner_id"].as_i64() == Some(id))
                .map(|w| (w["estimate_hours"].as_f64().unwrap_or(0.0) - w["actual_hours"].as_f64().unwrap_or(0.0)).max(0.0))
                .sum();
            let logged: f64 = entries.iter().filter(|e| e["user_id"].as_i64() == Some(id)).filter_map(|e| e["hours"].as_f64()).sum();
            json!({
                "persona": u["name"], "id": id, "lavori_aperti": mine.len(), "come_responsabile": owned,
                "come_collaboratore": mine.len() - owned, "scaduti": late, "in_scadenza_nel_periodo": due,
                "in_corso": mine.iter().filter(|w| w["status"] == "in_progress").count(),
                "ore_stimate_da_fare": round(remaining), "ore_registrate_nel_periodo": round(logged),
                "ore_settimanali_previste": u["capacity_hours"],
            })
        })
        .collect();
    let unassigned: Vec<Value> = items.iter().filter(|w| w["owner_id"].is_null()).map(|w| brief(w, &r, today)).collect();
    Ok(json!({
        "periodo": { "dal": f, "al": t },
        "persone": people,
        "senza_responsabile": { "totale": unassigned.len(), "lavori": unassigned.into_iter().take(20).collect::<Vec<_>>() },
    }))
}

async fn dettaglio_progetto(ctx: &Ctx, a: &Args) -> Result<Value, String> {
    let id = need_i64(a, "id")?;
    let r = Refs::load(ctx).await?;
    let p = ctx.get(&format!("/projects/{id}")).await?;
    let (iq, kq) = (format!("/work-items?scope=all&project_id={id}"), format!("/tasks?project_id={id}"));
    let (items, tasks) = tokio::join!(ctx.get(&iq), ctx.get(&kq));
    let (items, tasks) = (arr(items?), arr(tasks?));
    let today = today_d();
    let (tasks_done, tasks_total) = (tasks.iter().filter(|k| k["done"] == json!(true)).count(), tasks.len());
    let (done, total) = (p["done_items"].as_i64().unwrap_or(0), p["total_items"].as_i64().unwrap_or(0));
    // Come nell'app (`lib/progress.ts`): sulle attività se ci sono, altrimenti sui lavori.
    let progress = if tasks_total > 0 {
        (tasks_done * 100 / tasks_total) as i64
    } else if total > 0 {
        done * 100 / total
    } else {
        0
    };
    let titles: BTreeMap<i64, &Value> = items.iter().filter_map(|w| Some((w["id"].as_i64()?, &w["title"]))).collect();
    let late_tasks: Vec<Value> = tasks
        .iter()
        .filter(|k| k["done"] != json!(true))
        .filter_map(|k| {
            let start = k["start_date"].as_str().and_then(day)?;
            let end = start + Duration::days((k["duration_days"].as_i64().unwrap_or(1) - 1).max(0));
            (end < today).then(|| compact(json!({
                "id": k["id"], "attivita": k["title"], "fine_prevista": end.to_string(),
                "lavoro": format!("EF-{}", k["work_item_id"]), "titolo_lavoro": k["work_item_id"].as_i64().and_then(|i| titles.get(&i)),
                "assegnata_a": r.user(&k["assignee_id"]),
            })))
        })
        .collect();
    let mut open: Vec<&Value> = items.iter().filter(|w| !closed(w)).collect();
    open.sort_by_key(|w| w["due_date"].as_str().unwrap_or("9999").to_string());
    let end_days = p["end_date"].as_str().and_then(day).map(|e| (e - today).num_days());
    let mut out = project_out(&p, &r);
    out["descrizione"] = p["description"].clone();
    out["scadenza"] = json!(match end_days {
        Some(d) if d < 0 && p["status"] != "done" => format!("in ritardo di {} giorni", -d),
        Some(0) => "oggi".to_string(),
        Some(d) if d > 0 => format!("tra {d} giorni"),
        _ => String::new(),
    });
    out["avanzamento_percento"] = json!(progress);
    out["lavori"] = json!({ "aperti": open.len(), "completati": done, "totali": total });
    out["attivita"] = json!({ "fatte": tasks_done, "totali": tasks_total });
    out["ore"] = json!({ "stimate": p["estimate_hours"], "registrate": round(p["actual_hours"].as_f64().unwrap_or(0.0)) });
    out["traguardi"] = json!(arr(p["milestones"].clone())
        .iter()
        .map(|m| json!({ "id": m["id"], "titolo": m["title"], "data": m["date"], "fatto": m["done"] }))
        .collect::<Vec<_>>());
    out["lavori_aperti"] = json!(open.iter().map(|w| brief(w, &r, today)).collect::<Vec<_>>());
    out["attivita_in_ritardo"] = json!(late_tasks);
    Ok(compact(out))
}

async fn crea_lavori(ctx: &Ctx, a: &Args) -> Result<Value, String> {
    let list = a.get("lavori").and_then(Value::as_array).ok_or("Manca l'elenco «lavori»")?;
    if list.is_empty() || list.len() > 50 {
        return Err("Da 1 a 50 lavori per volta".into());
    }
    let r = Refs::load(ctx).await?;
    let today = today_d();
    let (mut created, mut errors) = (Vec::new(), Vec::new());
    for (i, one) in list.iter().enumerate() {
        let res: Result<Value, String> = async {
            let a = one.as_object().ok_or("ogni lavoro deve essere un oggetto")?;
            if arg_str(a, "titolo").is_none() {
                return Err("manca il titolo".into());
            }
            let collab = collab_arg(a)?;
            let body = item_fields(a, &r, true)?;
            let w = ctx.call(Method::POST, "/work-items", Some(Value::Object(body))).await?;
            let id = w["id"].as_i64().unwrap_or_default();
            if let Some(c) = collab {
                ctx.call(Method::PUT, &format!("/work-items/{id}/collaborators"), Some(c)).await?;
            }
            Ok(brief(&w, &r, today))
        }
        .await;
        match res {
            Ok(v) => created.push(v),
            Err(e) => errors.push(json!({ "riga": i + 1, "titolo": one["titolo"], "errore": e })),
        }
    }
    Ok(json!({ "creati": created.len(), "lavori": created, "errori": errors }))
}

async fn aggiorna_lavori(ctx: &Ctx, a: &Args) -> Result<Value, String> {
    let ids: Vec<i64> = a.get("ids").and_then(Value::as_array).map(|v| v.iter().filter_map(Value::as_i64).collect()).unwrap_or_default();
    if ids.is_empty() || ids.len() > 100 {
        return Err("Indica da 1 a 100 id di lavori".into());
    }
    let r = Refs::load(ctx).await?;
    let mut fields = a.clone();
    fields.remove("ids");
    let body = item_fields(&fields, &r, false)?;
    if body.is_empty() {
        return Err("Indica almeno un campo da modificare".into());
    }
    let today = today_d();
    let (mut done, mut errors) = (Vec::new(), Vec::new());
    for id in ids {
        match ctx.call(Method::PATCH, &format!("/work-items/{id}"), Some(Value::Object(body.clone()))).await {
            Ok(w) => done.push(brief(&w, &r, today)),
            Err(e) => errors.push(json!({ "lavoro": format!("EF-{id}"), "errore": String::from(e) })),
        }
    }
    Ok(json!({ "aggiornati": done.len(), "lavori": done, "errori": errors }))
}

async fn crea_progetto(ctx: &Ctx, a: &Args) -> Result<Value, String> {
    arg_str(a, "nome").ok_or("Manca il nome del progetto")?;
    let r = Refs::load(ctx).await?;
    let p = ctx.call(Method::POST, "/projects", Some(Value::Object(project_body(a, &r)?))).await?;
    Ok(json!({ "progetto_creato": project_out(&p, &r) }))
}

async fn aggiorna_progetto(ctx: &Ctx, a: &Args) -> Result<Value, String> {
    let id = need_i64(a, "id")?;
    let r = Refs::load(ctx).await?;
    let body = project_body(a, &r)?;
    if body.is_empty() {
        return Err("Indica almeno un campo da modificare".into());
    }
    let p = ctx.call(Method::PATCH, &format!("/projects/{id}"), Some(Value::Object(body))).await?;
    Ok(json!({ "progetto": project_out(&p, &r) }))
}

async fn aggiungi_traguardo(ctx: &Ctx, a: &Args) -> Result<Value, String> {
    let id = need_i64(a, "progetto_id")?;
    let title = arg_str(a, "titolo").ok_or("Manca il titolo")?;
    let date = arg_str(a, "data").ok_or("Manca la data")?;
    let m = ctx.call(Method::POST, &format!("/projects/{id}/milestones"), Some(json!({ "title": title, "date": date }))).await?;
    Ok(json!({ "traguardo_creato": { "id": m["id"], "titolo": m["title"], "data": m["date"] } }))
}

async fn aggiorna_traguardo(ctx: &Ctx, a: &Args) -> Result<Value, String> {
    let id = need_i64(a, "id")?;
    if a.get("elimina").and_then(Value::as_bool).unwrap_or(false) {
        ctx.call(Method::DELETE, &format!("/milestones/{id}"), None).await?;
        return Ok(json!(format!("Traguardo {id} eliminato")));
    }
    let body = rename(a, &[("titolo", "title"), ("data", "date"), ("fatto", "done")]);
    if body.is_empty() {
        return Err("Indica almeno un campo da modificare".into());
    }
    let m = ctx.call(Method::PATCH, &format!("/milestones/{id}"), Some(Value::Object(body))).await?;
    Ok(json!({ "traguardo": { "id": m["id"], "titolo": m["title"], "data": m["date"], "fatto": m["done"] } }))
}

async fn aggiorna_cliente(ctx: &Ctx, a: &Args) -> Result<Value, String> {
    let r = Refs::load(ctx).await?;
    let id = match arg_i64(a, "id") {
        Some(id) => id,
        None => customer_id_by_name(&r, arg_str(a, "cliente").ok_or("Indica il cliente (id o cliente)")?)?,
    };
    let body = rename(
        a,
        &[("nome", "name"), ("referente", "contact"), ("email", "email"), ("telefono", "phone"), ("note", "notes"), ("archiviato", "archived")],
    );
    if body.is_empty() {
        return Err("Indica almeno un campo da modificare".into());
    }
    let c = ctx.call(Method::PATCH, &format!("/customers/{id}"), Some(Value::Object(body))).await?;
    Ok(json!({ "cliente": compact(json!({
        "id": c["id"], "nome": c["name"], "referente": c["contact"], "email": c["email"], "telefono": c["phone"],
        "note": c["notes"], "archiviato": c["archived"],
    })) }))
}

async fn modifica_ore(ctx: &Ctx, a: &Args) -> Result<Value, String> {
    let id = need_i64(a, "id")?;
    if a.get("elimina").and_then(Value::as_bool).unwrap_or(false) {
        ctx.call(Method::DELETE, &format!("/time-entries/{id}"), None).await?;
        return Ok(json!(format!("Registrazione di ore {id} eliminata")));
    }
    let body = rename(a, &[("ore", "hours"), ("data", "date"), ("nota", "note"), ("lavoro_id", "work_item_id")]);
    if body.is_empty() {
        return Err("Indica almeno un campo da modificare".into());
    }
    let e = ctx.call(Method::PATCH, &format!("/time-entries/{id}"), Some(Value::Object(body))).await?;
    Ok(json!({ "ore": { "id": e["id"], "lavoro": format!("EF-{}", e["work_item_id"]), "data": e["date"], "ore": e["hours"], "nota": e["note"] } }))
}

// ---------------------------------------------------------------- prompt

struct Prompt {
    name: &'static str,
    title: &'static str,
    description: &'static str,
    args: &'static [(&'static str, &'static str, bool)],
}

const PROMPTS: &[Prompt] = &[
    Prompt {
        name: "rapporto_cliente",
        title: "Rapporto per un cliente",
        description: "Rapporto degli interventi svolti per un cliente in un periodo, pronto da inviare.",
        args: &[("cliente", "Nome del cliente", true), ("periodo", "Periodo, es. «novembre 2026» (predefinito: il mese scorso)", false)],
    },
    Prompt {
        name: "riepilogo_settimana",
        title: "Riepilogo della settimana",
        description: "Cosa è stato fatto, cosa è in ritardo e cosa arriva la prossima settimana.",
        args: &[("persona", "Nome della persona (predefinito: tutto il team)", false)],
    },
    Prompt {
        name: "pianifica_giornata",
        title: "Pianifica la giornata",
        description: "Ordine consigliato delle cose da fare oggi, a partire da scadenze, appuntamenti e lavori fermi.",
        args: &[("persona", "Nome della persona (predefinito: chi è collegato)", false)],
    },
    Prompt {
        name: "da_testo_a_lavori",
        title: "Da email o appunti a lavori",
        description: "Estrae le cose da fare da un'email, un verbale o degli appunti e, dopo conferma, le crea.",
        args: &[("testo", "Il testo da cui estrarre i lavori", true)],
    },
    Prompt {
        name: "chiusura_giornata",
        title: "Chiusura della giornata",
        description: "Ricostruisce cosa hai fatto oggi e propone ore da registrare e lavori da aggiornare.",
        args: &[],
    },
    Prompt {
        name: "controllo_scadenze",
        title: "Controllo di scaduti e lavori fermi",
        description: "Lavori scaduti, fermi o senza responsabile, con una proposta di azione per ciascuno.",
        args: &[],
    },
];

pub(super) fn prompts() -> Value {
    json!(PROMPTS
        .iter()
        .map(|p| json!({
            "name": p.name, "title": p.title, "description": p.description,
            "arguments": p.args.iter().map(|(n, d, req)| json!({ "name": n, "description": d, "required": req })).collect::<Vec<_>>(),
        }))
        .collect::<Vec<_>>())
}

pub(super) fn prompt_get(params: &Value) -> Result<Value, String> {
    let name = params["name"].as_str().unwrap_or("");
    let p = PROMPTS.iter().find(|p| p.name == name).ok_or(format!("Prompt sconosciuto: {name}"))?;
    let arg = |k: &str| params["arguments"][k].as_str().map(str::trim).filter(|s| !s.is_empty()).map(String::from);
    for (n, _, req) in p.args {
        if *req && arg(n).is_none() {
            return Err(format!("Manca l'argomento «{n}»"));
        }
    }
    let who = arg("persona").map(|p| format!(" per {p}")).unwrap_or_default();
    let text = match name {
        "rapporto_cliente" => format!(
            "Prepara il rapporto degli interventi per il cliente «{}» relativo a {}.\n\n\
             1. Usa `riepilogo_cliente` con le date esatte del periodo (dal primo all'ultimo giorno).\n\
             2. Scrivi un rapporto in italiano, professionale e adatto a essere inviato al cliente:\n\
                - **Interventi svolti**: raggruppati per argomento, con data e breve descrizione (usa titoli e note delle ore, riformulandoli in modo chiaro; niente gergo interno).\n\
                - **Ore**: totale e, se utile, per persona.\n\
                - **Attività ancora aperte**: cosa resta da fare e a che punto è.\n\
                - **Prossimi passi o consigli**, se emergono dai lavori.\n\
             3. Non includere commenti interni, valutazioni sul cliente o dati di altri clienti.\n\
             Alla fine chiedimi se voglio salvarlo come commento su un lavoro o se va bene così.",
            arg("cliente").unwrap_or_default(),
            arg("periodo").unwrap_or("il mese scorso".into())
        ),
        "riepilogo_settimana" => format!(
            "Fammi il riepilogo della settimana{who}.\n\n\
             Usa `ore_registrate` e `attivita_recenti` per questa settimana (da lunedì a oggi), `panoramica` per scaduti e fermi, \
             `agenda` per la prossima settimana e `carico_team` per il carico.\n\
             Struttura: cosa è stato completato; ore per persona e per cliente; cosa è in ritardo o bloccato e perché (dai commenti); \
             cosa scade la prossima settimana; chi è sovraccarico o scarico. Breve, a punti, cita i lavori come EF-<id>."
        ),
        "pianifica_giornata" => format!(
            "Aiutami a pianificare la giornata di oggi{who}.\n\n\
             Usa `panoramica` (se non indico una persona usa solo_miei=true) e `agenda` di oggi. \
             Proponi un ordine: prima appuntamenti e scadenze con l'ora, poi scaduti e urgenti, poi lavori in corso, infine i fermi da sbloccare. \
             Per ognuno una riga con il motivo. Segnala se il carico supera le ore disponibili. \
             Non modificare niente: se proponi cambi (date, stato, assegnazioni) chiedimi conferma prima."
        ),
        "da_testo_a_lavori" => format!(
            "Dal testo qui sotto estrai le cose da fare per il team.\n\n\
             1. Usa `riferimenti` per clienti, persone, progetti e categorie.\n\
             2. Proponi una tabella: titolo breve e concreto, cliente, responsabile, scadenza (con ora se c'è), priorità, categoria, host o riferimento esterno se citati. \
             Non inventare dati che non ci sono; se un cliente non esiste dimmelo.\n\
             3. Controlla con `cerca_lavori` se esiste già un lavoro aperto simile e segnalalo.\n\
             4. Aspetta la mia conferma, poi crea tutto con `crea_lavori` e mostrami i codici TF.\n\n\
             Testo:\n---\n{}\n---",
            arg("testo").unwrap_or_default()
        ),
        "chiusura_giornata" => "Aiutami a chiudere la giornata.\n\n\
             Usa `attivita_recenti` (le mie modifiche di oggi), `ore_registrate` di oggi per me e `panoramica` con solo_miei=true. \
             Dimmi: cosa ho fatto oggi, quante ore ho già registrato, su quali lavori ho lavorato senza registrare ore, \
             quali lavori in corso andrebbero aggiornati (stato, commento) e cosa ho in scadenza domani. \
             Proponi le registrazioni di ore e gli aggiornamenti e falli solo dopo la mia conferma."
            .to_string(),
        "controllo_scadenze" => "Fai il controllo di scaduti e lavori fermi.\n\n\
             Usa `panoramica` per tutto il team. Per ogni lavoro scaduto, fermo o senza responsabile leggi se serve `dettaglio_lavoro` \
             (ultimi commenti) e proponi un'azione: nuova scadenza, riassegnazione, sollecito al cliente, chiusura o annullamento. \
             Presentali in una tabella e applica le modifiche (anche con `aggiorna_lavori`) solo dopo la mia conferma."
            .to_string(),
        _ => unreachable!(),
    };
    Ok(json!({
        "description": p.description,
        "messages": [{ "role": "user", "content": { "type": "text", "text": text } }],
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nomi_dei_clienti() {
        assert_eq!(norm_name("Talenti S.r.l."), "talenti");
        assert_eq!(norm_name("ACME S.p.A"), "acme");
        assert_eq!(norm_name("Città di Prova SRL"), "citta di prova");
        assert_eq!(norm_name("Rossi & C. snc"), "rossi");
    }

    #[test]
    fn prefisso_del_cliente() {
        let r = Refs {
            users: vec![],
            customers: vec![
                json!({ "id": 1, "name": "Talenti Srl", "archived": false }),
                json!({ "id": 2, "name": "Studio Rossi", "archived": false }),
                json!({ "id": 3, "name": "Studio Bianchi", "archived": false }),
            ],
            projects: vec![],
            categories: vec![],
        };
        assert_eq!(customer_prefix(&r, "talenti: cambio telefono interno 200"), Some((1, "Cambio telefono interno 200".into())));
        assert_eq!(customer_prefix(&r, "Studio: ambiguo"), None);
        assert_eq!(customer_prefix(&r, "ore 9: riunione"), None);
        assert_eq!(customer_prefix(&r, "https://esempio.it"), None);
        assert_eq!(customer_id_by_name(&r, "rossi").ok(), Some(2));
        assert!(customer_id_by_name(&r, "studio").is_err());
    }
}
