//! I ticket di Zammad dentro EasyFlow: le viste dell'agente con i conteggi, il ticket con tutta la conversazione
//! (allegati e immagini compresi), le risposte (nota interna, email al cliente, telefonata) con tempo contabilizzato
//! e allegati, stato / attesa fino al / priorità / responsabile / gruppo / titolo / tag, unione, cronologia,
//! risposte predefinite, nuovi ticket e nuovi clienti di Zammad. Tutto con il token personale di chi lo fa
//! (`zammad.rs`), quindi in Zammad ogni azione porta il suo nome e vale con i suoi permessi.
//!
//! Le chiamate a Zammad sono quelle già provate in EasyIsland (`ticket_overviews`, `tickets/{id}?all=true` con
//! `form_meta` per i responsabili ammessi in ogni gruppo, `ticket_articles/by_ticket?expand=true`,
//! `ticket_attachment`), più quelle per le funzioni in più.

use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, Instant},
};

use axum::{
    body::Body,
    extract::{Path, Query, State},
    http::header,
    response::{IntoResponse, Response},
    Json,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sqlx::SqlitePool;

use crate::{
    auth::CurrentUser,
    error::{bad, AppError, AppResult},
    zammad::{deny_keys, html_to_text, person_name, require_client, Zammad},
    AppState,
};

// ---------------------------------------------------------------- stati, priorità e chi sono

/// Una scelta di un elenco (stato, priorità, gruppo, agente).
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Opt {
    pub id: i64,
    pub name: String,
    /// Tipo di uno stato: new, open, pending, closed, hidden (unito, rimosso). Vuoto per il resto.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub kind: String,
}

#[derive(Clone)]
struct Meta {
    at: Instant,
    states: Vec<Opt>,
    priorities: Vec<Opt>,
}

/// Stati e priorità di ogni Zammad, letti al massimo ogni 10 minuti.
static META: Mutex<Option<HashMap<String, Meta>>> = Mutex::new(None);

async fn meta(z: &Zammad) -> Result<Meta, AppError> {
    if let Some(m) = META.lock().unwrap().as_ref().and_then(|m| m.get(z.base())).filter(|m| m.at.elapsed() < Duration::from_secs(600)) {
        return Ok(m.clone());
    }
    let states = options(&z.get("/api/v1/ticket_states", &[("expand", "true".into())]).await?, true);
    let priorities = options(&z.get("/api/v1/ticket_priorities", &[]).await?, false);
    let m = Meta { at: Instant::now(), states, priorities };
    META.lock().unwrap().get_or_insert_with(HashMap::new).insert(z.base().to_string(), m.clone());
    Ok(m)
}

fn options(list: &Value, states: bool) -> Vec<Opt> {
    list.as_array()
        .into_iter()
        .flatten()
        .filter(|o| o["active"].as_bool() != Some(false))
        .filter_map(|o| {
            let name = o["name"].as_str()?.to_string();
            let kind = if states { state_kind(o["state_type"].as_str().unwrap_or(&name)).to_string() } else { String::new() };
            Some(Opt { id: o["id"].as_i64()?, name, kind })
        })
        .collect()
}

/// Il tipo di stato di Zammad: new, open, pending, closed o hidden (unito, rimosso).
pub(crate) fn state_kind(kind: &str) -> &'static str {
    let k = kind.to_lowercase();
    if k.starts_with("pending") || k.contains("attesa") {
        "pending"
    } else if k == "new" || k == "nuovo" {
        "new"
    } else if k.contains("closed") || k.contains("chius") {
        "closed"
    } else if k == "merged" || k == "removed" || k.contains("unit") {
        "hidden"
    } else {
        "open"
    }
}

/// Il mio id in Zammad (salvato quando si collega il token).
async fn my_zammad_id(db: &SqlitePool, user: i64) -> AppResult<i64> {
    Ok(sqlx::query_scalar::<_, Option<i64>>("SELECT zammad_user_id FROM zammad_tokens WHERE user_id = ?")
        .bind(user)
        .fetch_optional(db)
        .await?
        .flatten()
        .unwrap_or(0))
}

async fn client(s: &AppState, u: &CurrentUser) -> AppResult<Zammad> {
    deny_keys(u)?;
    require_client(s, u).await
}

fn i(v: &Value) -> i64 {
    v.as_i64().or_else(|| v.as_str().and_then(|s| s.parse().ok())).unwrap_or(0)
}

fn s(v: &Value) -> String {
    match v {
        Value::String(x) => x.trim().to_string(),
        Value::Number(n) => n.to_string(),
        _ => String::new(),
    }
}

fn asset<'a>(data: &'a Value, kind: &str, id: i64) -> Option<&'a Value> {
    data.pointer(&format!("/assets/{kind}/{id}"))
}

fn user_of(data: &Value, id: i64) -> String {
    asset(data, "User", id).map(person_name).unwrap_or_default()
}

fn name_of(list: &[Opt], id: i64) -> String {
    list.iter().find(|o| o.id == id).map(|o| o.name.clone()).unwrap_or_default()
}

// ---------------------------------------------------------------- viste ed elenchi

#[derive(Serialize)]
pub struct Overview {
    pub link: String,
    pub name: String,
    pub count: i64,
}

/// Le viste dell'agente (a sinistra in Zammad) con il numero di ticket.
pub async fn overviews(State(st): State<AppState>, u: CurrentUser) -> AppResult<Json<Value>> {
    let z = client(&st, &u).await?;
    let list = z.get("/api/v1/ticket_overviews", &[]).await?;
    let out: Vec<Overview> = list
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|o| {
            Some(Overview { link: o["link"].as_str()?.to_string(), name: s(&o["name"]), count: o["count"].as_i64().unwrap_or(0) })
        })
        .collect();
    Ok(Json(json!({ "overviews": out, "url": z.base() })))
}

/// Un ticket in un elenco.
#[derive(Debug, Serialize, PartialEq)]
pub struct Row {
    pub id: i64,
    pub number: String,
    pub title: String,
    /// L'organizzazione, altrimenti il cliente.
    pub who: String,
    pub customer: String,
    pub state: String,
    pub kind: String,
    pub priority: String,
    pub priority_id: i64,
    /// Vuoto se non è di nessuno (responsabile 1 in Zammad).
    pub owner: String,
    pub owner_id: i64,
    pub group: String,
    pub created_at: String,
    pub updated_at: String,
    pub articles: i64,
    /// Scaduto il tempo di risposta o di soluzione (SLA).
    pub escalated: bool,
    pub work_item_id: Option<i64>,
}

fn escalated(tk: &Value, kind: &str) -> bool {
    let at = s(&tk["escalation_at"]);
    !at.is_empty() && matches!(kind, "new" | "open") && chrono::DateTime::parse_from_rfc3339(&at).is_ok_and(|t| t < chrono::Utc::now())
}

fn row(data: &Value, tk: &Value, m: &Meta) -> Option<Row> {
    let id = tk["id"].as_i64()?;
    let state = m.states.iter().find(|o| o.id == i(&tk["state_id"]));
    let kind = state.map(|o| o.kind.clone()).unwrap_or_else(|| "open".into());
    let customer = user_of(data, i(&tk["customer_id"]));
    let org = asset(data, "Organization", i(&tk["organization_id"])).map(|o| s(&o["name"])).unwrap_or_default();
    let owner_id = i(&tk["owner_id"]);
    Some(Row {
        id,
        number: s(&tk["number"]),
        title: s(&tk["title"]),
        who: if org.is_empty() { customer.clone() } else { org },
        customer,
        state: state.map(|o| o.name.clone()).unwrap_or_else(|| s(&tk["state"])),
        escalated: escalated(tk, &kind),
        kind,
        priority: name_of(&m.priorities, i(&tk["priority_id"])),
        priority_id: i(&tk["priority_id"]),
        owner: if owner_id > 1 { user_of(data, owner_id) } else { String::new() },
        owner_id,
        group: asset(data, "Group", i(&tk["group_id"])).map(|g| s(&g["name"])).unwrap_or_default(),
        created_at: s(&tk["created_at"]),
        updated_at: s(&tk["updated_at"]),
        articles: i(&tk["article_count"]),
        work_item_id: None,
    })
}

/// I ticket di una risposta con `assets`, nell'ordine dato dagli id (`index.tickets` delle viste, `tickets` della
/// ricerca). La ricerca con `expand=true` dà invece direttamente un elenco.
fn rows(data: &Value, ids: Option<&Vec<Value>>, m: &Meta) -> Vec<Row> {
    if let Some(list) = data.as_array() {
        return list.iter().filter_map(|tk| row(&Value::Null, tk, m)).collect();
    }
    ids.into_iter()
        .flatten()
        .filter_map(|x| x["id"].as_i64().or_else(|| x.as_i64()))
        .filter_map(|id| asset(data, "Ticket", id).and_then(|tk| row(data, tk, m)))
        .collect()
}

async fn mark(db: &SqlitePool, list: &mut [Row]) -> AppResult<()> {
    for r in list.iter_mut() {
        r.work_item_id =
            sqlx::query_scalar("SELECT work_item_id FROM zammad_links WHERE ticket_id = ?").bind(r.id).fetch_optional(db).await?;
    }
    Ok(())
}

pub async fn overview(State(st): State<AppState>, u: CurrentUser, Path(link): Path<String>) -> AppResult<Json<Value>> {
    if link.is_empty() || link.len() > 80 || !link.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
        return Err(bad("Vista non valida"));
    }
    let z = client(&st, &u).await?;
    let m = meta(&z).await?;
    let data = z.get("/api/v1/ticket_overviews", &[("view", link)]).await?;
    let mut list = rows(&data, data.pointer("/index/tickets").and_then(Value::as_array), &m);
    mark(&st.db, &mut list).await?;
    Ok(Json(json!({ "tickets": list, "me": my_zammad_id(&st.db, u.id).await? })))
}

#[derive(Deserialize)]
pub struct FindQuery {
    #[serde(default)]
    q: String,
}

/// Ricerca: numero, titolo e (con Elasticsearch) testo, cliente, organizzazione.
pub async fn find(State(st): State<AppState>, u: CurrentUser, Query(q): Query<FindQuery>) -> AppResult<Json<Value>> {
    let z = client(&st, &u).await?;
    let text = q.q.trim();
    if text.is_empty() || text.chars().count() > 120 {
        return Ok(Json(json!({ "tickets": [] })));
    }
    let m = meta(&z).await?;
    let data = z.get("/api/v1/tickets/search", &[("query", text.to_string()), ("limit", "50".into())]).await?;
    let mut list = rows(&data, data.get("tickets").and_then(Value::as_array), &m);
    mark(&st.db, &mut list).await?;
    Ok(Json(json!({ "tickets": list })))
}

// ---------------------------------------------------------------- il ticket

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Attachment {
    pub id: i64,
    pub name: String,
    pub size: i64,
    pub mime: String,
    /// Immagine dentro il testo (una riga `[[img:ID]]`), non elencata di nuovo sotto.
    pub inline: bool,
}

#[derive(Debug, Serialize)]
pub struct Article {
    pub id: i64,
    pub from: String,
    pub to: String,
    pub cc: String,
    /// Customer, Agent o System.
    pub sender: String,
    /// email, note, phone, web, sms…
    pub kind: String,
    pub internal: bool,
    pub created_at: String,
    pub subject: String,
    pub text: String,
    pub attachments: Vec<Attachment>,
    pub time_unit: Option<f64>,
}

fn attachment_of(f: &Value) -> Option<Attachment> {
    let pref = |k: &str| f.pointer(&format!("/preferences/{k}")).and_then(Value::as_str).unwrap_or_default().to_string();
    let mime = [pref("Content-Type"), pref("Mime-Type")].into_iter().find(|m| !m.is_empty()).unwrap_or_default();
    Some(Attachment {
        id: f["id"].as_i64()?,
        name: f["filename"].as_str().unwrap_or("file").to_string(),
        size: i(&f["size"]),
        mime: mime.split(';').next().unwrap_or_default().trim().to_lowercase(),
        inline: false,
    })
}

/// Il valore di `src` di un tag `<img …>`.
fn img_src(tag: &str) -> String {
    let low = tag.to_lowercase();
    let Some(at) = low.find("src=") else {
        return String::new();
    };
    let rest = tag.get(at + 4..).unwrap_or_default();
    let (quote, rest) = match rest.chars().next() {
        Some(q @ ('"' | '\'')) => (Some(q), rest.get(1..).unwrap_or_default()),
        _ => (None, rest),
    };
    let end = match quote {
        Some(q) => rest.find(q),
        None => rest.find(|c: char| c.is_whitespace() || c == '>'),
    }
    .unwrap_or(rest.len());
    rest.get(..end).unwrap_or_default().trim().replace("&amp;", "&")
}

/// L'HTML del messaggio con ogni immagine al posto di una riga `[[img:ID]]` (il suo allegato, segnato «inline») o
/// «[immagine]» quando non è uno dei suoi file: un'immagine esterna non si carica mai (direbbe al mittente che la
/// mail è stata letta).
fn images_as_marks(html: &str, raw: &[Value], files: &mut [Attachment]) -> String {
    let mut out = String::with_capacity(html.len());
    let mut rest = html;
    loop {
        let low = rest.to_lowercase();
        let Some(start) = low.find("<img") else { break };
        let end = low.get(start..).and_then(|x| x.find('>')).map(|e| start + e + 1).unwrap_or(rest.len());
        out.push_str(rest.get(..start).unwrap_or_default());
        let src = img_src(rest.get(start..end).unwrap_or_default());
        let id = if let Some(cid) = src.strip_prefix("cid:") {
            raw.iter().find_map(|f| {
                let c = f.pointer("/preferences/Content-ID").and_then(Value::as_str)?.trim().trim_matches(['<', '>']);
                (c == cid.trim()).then(|| f["id"].as_i64()).flatten()
            })
        } else if src.contains("/ticket_attachment/") {
            src.split('?').next().unwrap_or_default().rsplit('/').next().and_then(|x| x.parse::<i64>().ok())
        } else {
            None
        };
        match id.and_then(|id| files.iter_mut().find(|f| f.id == id)) {
            Some(f) => {
                f.inline = true;
                out.push_str(&format!("<br>[[img:{}]]<br>", f.id));
            }
            None => out.push_str("<br>[immagine]<br>"),
        }
        rest = rest.get(end..).unwrap_or_default();
    }
    out.push_str(rest);
    out
}

fn articles(list: &Value) -> Vec<Article> {
    let mut out: Vec<Article> = list
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|a| {
            let raw: Vec<Value> = a["attachments"].as_array().cloned().unwrap_or_default();
            let mut files: Vec<Attachment> = raw.iter().filter_map(attachment_of).collect();
            let body = a["body"].as_str().unwrap_or_default();
            let text = if s(&a["content_type"]).contains("html") {
                html_to_text(&images_as_marks(body, &raw, &mut files))
            } else {
                html_to_text(&body.replace('&', "&amp;").replace('<', "&lt;"))
            };
            let time = a["time_unit"].as_f64().or_else(|| a["time_unit"].as_str().and_then(|x| x.parse().ok()));
            Some(Article {
                id: a["id"].as_i64()?,
                from: s(&a["from"]),
                to: s(&a["to"]),
                cc: s(&a["cc"]),
                sender: s(&a["sender"]),
                kind: s(&a["type"]),
                internal: a["internal"].as_bool() == Some(true),
                created_at: s(&a["created_at"]),
                subject: s(&a["subject"]),
                text,
                attachments: files,
                time_unit: time.filter(|t| *t > 0.0),
            })
        })
        .collect();
    out.sort_by_key(|a| a.id);
    out
}

/// L'indirizzo di una risposta via email: l'ultimo messaggio del cliente (reply_to, altrimenti from).
fn reply_address(list: &[Article], raw: &Value) -> String {
    let reply_to = |id: i64| -> String {
        raw.as_array().into_iter().flatten().find(|a| a["id"].as_i64() == Some(id)).map(|a| s(&a["reply_to"])).unwrap_or_default()
    };
    list.iter()
        .rev()
        .filter(|a| a.sender == "Customer" && !a.internal)
        .map(|a| {
            let r = reply_to(a.id);
            if r.is_empty() {
                a.from.clone()
            } else {
                r
            }
        })
        .find(|x| x.contains('@'))
        .unwrap_or_default()
}

fn ids_at(all: &Value, pointer: &str) -> Vec<i64> {
    all.pointer(pointer).and_then(Value::as_array).into_iter().flatten().map(i).filter(|x| *x > 0).collect()
}

/// Gli agenti che possono avere un ticket del gruppo: `form_meta` di `?all=true`.
fn owners_allowed(all: &Value, group: i64) -> Vec<i64> {
    ids_at(all, &format!("/form_meta/dependencies/group_id/{group}/owner_id")).into_iter().filter(|x| *x > 1).collect()
}

/// Gli stati che il ticket può prendere: il filtro di `form_meta`, altrimenti tutti quelli visibili.
fn states_allowed(all: &Value, states: &[Opt], current: i64) -> Vec<Opt> {
    let filter = ids_at(all, "/form_meta/filter/state_id");
    states
        .iter()
        .filter(|o| o.id == current || if filter.is_empty() { o.kind != "hidden" } else { filter.contains(&o.id) })
        .cloned()
        .collect()
}

#[derive(Serialize)]
pub struct Person {
    pub id: i64,
    pub name: String,
    pub email: String,
    pub phone: String,
}

#[derive(Serialize)]
pub struct Detail {
    pub id: i64,
    pub number: String,
    pub title: String,
    pub url: String,
    pub customer: Person,
    pub org_id: Option<i64>,
    pub org: String,
    pub group_id: i64,
    pub group: String,
    pub state_id: i64,
    pub kind: String,
    pub priority_id: i64,
    pub owner_id: i64,
    pub pending_time: String,
    pub created_at: String,
    pub updated_at: String,
    pub escalation_at: String,
    pub escalated: bool,
    /// Tempo contabilizzato in tutto (nell'unità scelta in Zammad).
    pub time_unit: f64,
    pub tags: Vec<String>,
    pub states: Vec<Opt>,
    pub priorities: Vec<Opt>,
    pub owners: Vec<Opt>,
    pub groups: Vec<Opt>,
    pub articles: Vec<Article>,
    pub me: i64,
    pub reply_to: String,
    /// Indirizzi email di Zammad (le caselle dell'assistenza): «Rispondi a tutti» non li mette in copia.
    pub own_addresses: Vec<String>,
    pub work_item_id: Option<i64>,
}

async fn agents(z: &Zammad) -> Vec<Opt> {
    let found = z.get("/api/v1/users/search", &[("query", "*".into()), ("limit", "200".into()), ("role_ids[]", "2".into())]).await;
    found
        .ok()
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default()
        .iter()
        .filter(|u| u["active"].as_bool() != Some(false))
        .filter_map(|u| Some(Opt { id: u["id"].as_i64()?, name: person_name(u), kind: String::new() }))
        .filter(|o| o.id > 1)
        .collect()
}

async fn groups_list(z: &Zammad) -> Vec<Opt> {
    z.get("/api/v1/groups", &[]).await.map(|v| options(&v, false)).unwrap_or_default()
}

async fn detail(st: &AppState, u: &CurrentUser, z: &Zammad, id: i64) -> AppResult<Detail> {
    let all = z.get(&format!("/api/v1/tickets/{id}"), &[("all", "true".into())]).await?;
    let tk = asset(&all, "Ticket", id).cloned().ok_or(AppError::NotFound)?;
    let n = |k: &str| i(&tk[k]);
    let m = meta(z).await?;
    let raw = z.get(&format!("/api/v1/ticket_articles/by_ticket/{id}"), &[("expand", "true".into())]).await.unwrap_or(Value::Null);
    let list = articles(&raw);
    let me = my_zammad_id(&st.db, u.id).await?;

    // Chi può averlo: gli agenti del gruppo, altrimenti tutti gli agenti attivi; con me e il responsabile attuale.
    let group = n("group_id");
    let mut owners: Vec<Opt> =
        owners_allowed(&all, group).into_iter().map(|uid| Opt { id: uid, name: user_of(&all, uid), kind: String::new() }).collect();
    if owners.is_empty() || owners.iter().any(|o| o.name.is_empty()) {
        let everyone = agents(z).await;
        if owners.is_empty() {
            owners = everyone;
        } else {
            for o in owners.iter_mut().filter(|o| o.name.is_empty()) {
                o.name = name_of(&everyone, o.id);
            }
        }
    }
    for uid in [n("owner_id"), me] {
        if uid > 1 && !owners.iter().any(|o| o.id == uid) {
            owners.push(Opt { id: uid, name: user_of(&all, uid), kind: String::new() });
        }
    }
    for o in owners.iter_mut().filter(|o| o.name.is_empty()) {
        o.name = format!("#{}", o.id);
    }
    owners.sort_by_key(|o| o.name.to_lowercase());
    owners.insert(0, Opt { id: 1, name: "— nessuno —".into(), kind: String::new() });

    // Gruppi in cui si può spostare: quelli di `form_meta`, con i nomi dagli assets o dall'elenco dei gruppi.
    let mut groups: Vec<Opt> = all
        .pointer("/form_meta/dependencies/group_id")
        .and_then(Value::as_object)
        .map(|o| o.keys().filter_map(|k| k.parse::<i64>().ok()).filter(|g| *g > 0).collect::<Vec<_>>())
        .unwrap_or_default()
        .into_iter()
        .map(|g| Opt { id: g, name: asset(&all, "Group", g).map(|x| s(&x["name"])).unwrap_or_default(), kind: String::new() })
        .collect();
    if groups.is_empty() || groups.iter().any(|g| g.name.is_empty()) {
        let known = groups_list(z).await;
        if groups.is_empty() {
            groups = known;
        } else {
            for g in groups.iter_mut().filter(|g| g.name.is_empty()) {
                g.name = name_of(&known, g.id);
            }
            groups.retain(|g| !g.name.is_empty());
        }
    }
    if !groups.iter().any(|g| g.id == group) {
        groups.push(Opt {
            id: group,
            name: asset(&all, "Group", group).map(|x| s(&x["name"])).unwrap_or_else(|| format!("#{group}")),
            kind: String::new(),
        });
    }
    groups.sort_by_key(|g| g.name.to_lowercase());

    let cid = n("customer_id");
    let cu = asset(&all, "User", cid);
    let field = |k: &str| cu.map(|c| s(&c[k])).unwrap_or_default();
    let mut reply_to = reply_address(&list, &raw);
    if reply_to.is_empty() {
        reply_to = field("email");
    }
    let own_addresses = email_addresses(z).await;
    let tags: Vec<String> = z
        .get("/api/v1/tags", &[("object", "Ticket".into()), ("o_id", id.to_string())])
        .await
        .ok()
        .and_then(|v| v["tags"].as_array().cloned())
        .unwrap_or_default()
        .iter()
        .filter_map(|x| x.as_str().map(str::to_string))
        .collect();
    let state = m.states.iter().find(|o| o.id == n("state_id"));
    let kind = state.map(|o| o.kind.clone()).unwrap_or_else(|| "open".into());
    let org_id = tk["organization_id"].as_i64();
    let work_item_id =
        sqlx::query_scalar("SELECT work_item_id FROM zammad_links WHERE ticket_id = ?").bind(id).fetch_optional(&st.db).await?;
    Ok(Detail {
        id,
        number: s(&tk["number"]),
        title: s(&tk["title"]),
        url: format!("{}/#ticket/zoom/{id}", z.base()),
        customer: Person {
            id: cid,
            name: cu.map(person_name).unwrap_or_default(),
            email: field("email"),
            phone: [field("phone"), field("mobile")].into_iter().find(|p| !p.is_empty()).unwrap_or_default(),
        },
        org_id,
        org: org_id.and_then(|o| asset(&all, "Organization", o)).map(|o| s(&o["name"])).unwrap_or_default(),
        group_id: group,
        group: name_of(&groups, group),
        state_id: n("state_id"),
        escalated: escalated(&tk, &kind),
        kind,
        priority_id: n("priority_id"),
        owner_id: n("owner_id"),
        pending_time: s(&tk["pending_time"]),
        created_at: s(&tk["created_at"]),
        updated_at: s(&tk["updated_at"]),
        escalation_at: s(&tk["escalation_at"]),
        time_unit: tk["time_unit"].as_f64().or_else(|| tk["time_unit"].as_str().and_then(|x| x.parse().ok())).unwrap_or(0.0),
        tags,
        states: states_allowed(&all, &m.states, n("state_id")),
        priorities: m.priorities.clone(),
        owners,
        groups,
        articles: list,
        me,
        reply_to,
        own_addresses,
        work_item_id,
    })
}

/// Le caselle email configurate in Zammad; vuoto se l'account non può leggerle.
async fn email_addresses(z: &Zammad) -> Vec<String> {
    z.get("/api/v1/email_addresses", &[])
        .await
        .ok()
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default()
        .iter()
        .map(|a| s(&a["email"]).trim().to_lowercase())
        .filter(|e| e.contains('@'))
        .collect()
}

pub async fn get_ticket(State(st): State<AppState>, u: CurrentUser, Path(id): Path<i64>) -> AppResult<Json<Detail>> {
    let z = client(&st, &u).await?;
    Ok(Json(detail(&st, &u, &z, id).await?))
}

#[derive(Deserialize, Default)]
pub struct TicketPatch {
    title: Option<String>,
    state_id: Option<i64>,
    priority_id: Option<i64>,
    owner_id: Option<i64>,
    group_id: Option<i64>,
    /// Per gli stati «in attesa»: fino a quando (RFC 3339).
    pending_time: Option<String>,
}

fn check_pending(p: &str) -> AppResult<()> {
    chrono::DateTime::parse_from_rfc3339(p).map(|_| ()).map_err(|_| bad("Data dell'attesa non valida"))
}

/// Cambi al ticket, tutti insieme (Zammad li controlla insieme: per esempio uno stato in attesa con la sua data).
pub async fn update_ticket(
    State(st): State<AppState>,
    u: CurrentUser,
    Path(id): Path<i64>,
    Json(b): Json<TicketPatch>,
) -> AppResult<Json<Detail>> {
    let z = client(&st, &u).await?;
    let mut body = Map::new();
    if let Some(t) = b.title.as_deref().map(str::trim) {
        if t.is_empty() || t.chars().count() > 250 {
            return Err(bad("Titolo del ticket non valido"));
        }
        body.insert("title".into(), t.into());
    }
    for (k, v) in [("state_id", b.state_id), ("priority_id", b.priority_id), ("owner_id", b.owner_id), ("group_id", b.group_id)] {
        if let Some(v) = v {
            if v <= 0 {
                return Err(bad("Valore non valido"));
            }
            body.insert(k.into(), v.into());
        }
    }
    if let Some(p) = b.pending_time.as_deref().map(str::trim).filter(|p| !p.is_empty()) {
        check_pending(p)?;
        body.insert("pending_time".into(), p.into());
    }
    if !body.is_empty() {
        z.call(Method::PUT, &format!("/api/v1/tickets/{id}"), &[], Some(&Value::Object(body))).await?;
    }
    Ok(Json(detail(&st, &u, &z, id).await?))
}

// ---------------------------------------------------------------- risposte

#[derive(Deserialize)]
pub struct NewFile {
    name: String,
    #[serde(default)]
    mime: String,
    /// Contenuto in base64.
    data: String,
}

#[derive(Deserialize)]
pub struct NewArticle {
    /// note (nota interna), email (al cliente) o phone (telefonata).
    kind: String,
    text: String,
    #[serde(default)]
    to: String,
    #[serde(default)]
    cc: String,
    #[serde(default)]
    subject: String,
    /// Nota visibile anche al cliente (solo per le note).
    #[serde(default)]
    public: bool,
    /// Tempo da contabilizzare nel ticket.
    time_unit: Option<f64>,
    /// Ore da registrare anche in EasyFlow sul lavoro collegato.
    #[serde(default)]
    log_hours: Option<f64>,
    #[serde(default)]
    files: Vec<NewFile>,
    /// Il messaggio formattato (editor della risposta, firma compresa). Vuoto: si usa `text`, che resta comunque la
    /// versione in testo semplice (controlli e copia nel lavoro collegato). Zammad ripulisce l'html e trasforma le
    /// immagini incorporate (data:image/png|jpeg) in immagini nel corpo dell'email.
    #[serde(default)]
    html: String,
}

/// Massimo per gli allegati di un messaggio (somma, prima della codifica base64).
pub const MAX_UPLOAD: usize = 20 * 1024 * 1024;

/// Testo semplice come HTML di un messaggio: caratteri speciali protetti, righe mantenute.
pub(crate) fn text_html(text: &str) -> String {
    text.trim().replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace("\r\n", "\n").replace('\n', "<br>")
}

fn valid_addresses(list: &str) -> bool {
    list.split([',', ';'])
        .map(str::trim)
        .filter(|a| !a.is_empty())
        .all(|a| a.contains('@') && !a.contains(char::is_whitespace) && a.len() <= 254)
}

fn files_json(files: &[NewFile]) -> AppResult<Vec<Value>> {
    let mut total = 0usize;
    let mut out = Vec::new();
    for f in files.iter().take(20) {
        let name: String = f.name.trim().chars().filter(|c| !c.is_control() && !matches!(c, '/' | '\\')).take(200).collect();
        if name.is_empty() {
            return Err(bad("Allegato senza nome"));
        }
        let bytes = B64.decode(f.data.trim()).map_err(|_| bad(format!("Allegato «{name}» non leggibile")))?;
        total += bytes.len();
        if total > MAX_UPLOAD {
            return Err(bad("Allegati troppo grandi: al massimo 20 MB per messaggio"));
        }
        let mime =
            if f.mime.trim().is_empty() || f.mime.len() > 120 { "application/octet-stream".to_string() } else { f.mime.trim().to_string() };
        out.push(json!({ "filename": name, "data": B64.encode(&bytes), "mime-type": mime }));
    }
    Ok(out)
}

pub async fn add_article(
    State(st): State<AppState>,
    u: CurrentUser,
    Path(id): Path<i64>,
    Json(b): Json<NewArticle>,
) -> AppResult<Json<Detail>> {
    let z = client(&st, &u).await?;
    let text = b.text.trim();
    let html = b.html.trim();
    if text.is_empty() && !html.contains("<img") && b.files.is_empty() {
        return Err(bad("Scrivi il messaggio"));
    }
    if text.chars().count() > 50_000 {
        return Err(bad("Messaggio troppo lungo"));
    }
    if html.len() > MAX_UPLOAD {
        return Err(bad("Messaggio troppo grande: troppe immagini incollate"));
    }
    let mut article = json!({
        "ticket_id": id,
        "body": if html.is_empty() { text_html(text) } else { html.to_string() },
        "content_type": "text/html",
        "type": "note",
        "internal": !b.public,
        "sender": "Agent",
    });
    match b.kind.as_str() {
        "note" => {}
        "email" => {
            let to = b.to.trim();
            if to.is_empty() {
                return Err(bad("Manca l'indirizzo del cliente: scrivilo nel campo «A»"));
            }
            if !valid_addresses(to) || !valid_addresses(&b.cc) {
                return Err(bad("Indirizzo email non valido"));
            }
            article["type"] = "email".into();
            article["internal"] = false.into();
            article["to"] = to.into();
            if !b.cc.trim().is_empty() {
                article["cc"] = b.cc.trim().into();
            }
            article["subject"] = b.subject.trim().chars().take(250).collect::<String>().into();
        }
        "phone" => {
            article["type"] = "phone".into();
            article["internal"] = false.into();
        }
        _ => return Err(bad("Tipo di messaggio non valido")),
    }
    if let Some(t) = b.time_unit {
        if !(0.0..=10_000.0).contains(&t) {
            return Err(bad("Tempo non valido"));
        }
        if t > 0.0 {
            article["time_unit"] = json!(t.to_string());
        }
    }
    let files = files_json(&b.files)?;
    if !files.is_empty() {
        article["attachments"] = files.into();
    }
    z.call(Method::POST, "/api/v1/ticket_articles", &[], Some(&article)).await?;

    // Il messaggio arriva nel lavoro collegato come commento al prossimo controllo; le ore, se richieste, subito.
    let linked: Option<i64> =
        sqlx::query_scalar("SELECT work_item_id FROM zammad_links WHERE ticket_id = ?").bind(id).fetch_optional(&st.db).await?;
    if let (Some(item), Some(h)) = (linked, b.log_hours.filter(|h| *h > 0.0)) {
        if h > 24.0 {
            return Err(bad("Ore non valide"));
        }
        let what = match b.kind.as_str() {
            "email" => "Email al cliente",
            "phone" => "Telefonata",
            _ => "Nota",
        };
        sqlx::query("INSERT INTO time_entries (work_item_id, user_id, date, hours, note) VALUES (?, ?, ?, ?, ?)")
            .bind(item)
            .bind(u.id)
            .bind(chrono::Local::now().format("%Y-%m-%d").to_string())
            .bind((h * 100.0).round() / 100.0)
            .bind(format!("{what} nel ticket Zammad"))
            .execute(&st.db)
            .await?;
    }
    Ok(Json(detail(&st, &u, &z, id).await?))
}

/// Un allegato: le immagini raster si mostrano, tutto il resto si scarica (mai aperto nel browser).
pub async fn attachment(
    State(st): State<AppState>,
    u: CurrentUser,
    Path((ticket, article, file)): Path<(i64, i64, i64)>,
) -> AppResult<Response> {
    let z = client(&st, &u).await?;
    let (mime, bytes) = z.bytes(&format!("/api/v1/ticket_attachment/{ticket}/{article}/{file}"), 30 * 1024 * 1024).await?;
    let image = ["image/png", "image/jpeg", "image/jpg", "image/gif", "image/webp", "image/bmp"].contains(&mime.as_str());
    let (ctype, disp) = if image { (mime.as_str(), "inline") } else { ("application/octet-stream", "attachment") };
    Ok((
        [
            (header::CONTENT_TYPE, ctype.to_string()),
            (header::CONTENT_DISPOSITION, disp.to_string()),
            (header::CACHE_CONTROL, "private, max-age=3600".to_string()),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_string()),
        ],
        Body::from(bytes),
    )
        .into_response())
}

// ---------------------------------------------------------------- tag, unione, cronologia

#[derive(Deserialize)]
pub struct TagBody {
    tag: String,
    #[serde(default)]
    remove: bool,
}

pub async fn tag(State(st): State<AppState>, u: CurrentUser, Path(id): Path<i64>, Json(b): Json<TagBody>) -> AppResult<Json<Value>> {
    let z = client(&st, &u).await?;
    let tag = b.tag.trim();
    if tag.is_empty() || tag.chars().count() > 100 {
        return Err(bad("Tag non valido"));
    }
    let body = json!({ "object": "Ticket", "o_id": id, "item": tag });
    if b.remove {
        z.call(Method::DELETE, "/api/v1/tags/remove", &[], Some(&body)).await?;
    } else {
        z.call(Method::POST, "/api/v1/tags/add", &[], Some(&body)).await?;
    }
    let v = z.get("/api/v1/tags", &[("object", "Ticket".into()), ("o_id", id.to_string())]).await?;
    Ok(Json(json!({ "tags": v["tags"] })))
}

#[derive(Deserialize)]
pub struct MergeBody {
    /// Numero del ticket in cui unire questo.
    into: String,
}

pub async fn merge(State(st): State<AppState>, u: CurrentUser, Path(id): Path<i64>, Json(b): Json<MergeBody>) -> AppResult<Json<Value>> {
    let z = client(&st, &u).await?;
    let target = b.into.trim().trim_start_matches('#').trim();
    if target.is_empty() || target.len() > 30 || !target.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err(bad("Scrivi il numero del ticket in cui unirlo"));
    }
    let v = z.call(Method::PUT, &format!("/api/v1/ticket_merge/{id}/{target}"), &[], None).await?;
    let into = v.pointer("/target_ticket/id").and_then(Value::as_i64);
    Ok(Json(json!({ "ok": true, "into": into })))
}

#[derive(Serialize)]
pub struct HistoryLine {
    pub at: String,
    pub who: String,
    pub what: String,
}

fn attribute_label(a: &str) -> &str {
    match a {
        "state" | "state_id" => "stato",
        "priority" | "priority_id" => "priorità",
        "owner" | "owner_id" => "responsabile",
        "group" | "group_id" => "gruppo",
        "title" => "titolo",
        "pending_time" => "in attesa fino al",
        "customer" | "customer_id" => "cliente",
        "organization" | "organization_id" => "organizzazione",
        "tag" => "tag",
        other => other,
    }
}

/// Le righe della cronologia di Zammad, in italiano e dalla più recente.
pub(crate) fn history_lines(v: &Value) -> Vec<HistoryLine> {
    let mut out: Vec<HistoryLine> = v["history"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|h| {
            let kind = s(&h["type"]);
            let object = s(&h["object"]);
            let attr = s(&h["attribute"]);
            let (from, to) = (s(&h["value_from"]), s(&h["value_to"]));
            let what = match (kind.as_str(), object.as_str()) {
                ("created", "Ticket") => "ha creato il ticket".to_string(),
                ("created", "Ticket::Article") => "ha aggiunto un messaggio".to_string(),
                ("email", _) => format!("email a {to}"),
                ("added", _) if attr == "tag" => format!("ha aggiunto il tag «{}»", if to.is_empty() { &from } else { &to }),
                ("removed", _) if attr == "tag" => format!("ha tolto il tag «{}»", if from.is_empty() { &to } else { &from }),
                ("updated", "Ticket") if !attr.is_empty() => {
                    if from.is_empty() {
                        format!("{}: {to}", attribute_label(&attr))
                    } else {
                        format!("{}: {from} → {to}", attribute_label(&attr))
                    }
                }
                ("merged_into", _) => format!("unito nel ticket {to}"),
                ("received_merge", _) => format!("ha ricevuto il ticket {from}"),
                ("notification", _) => return None,
                _ => return None,
            };
            Some(HistoryLine { at: s(&h["created_at"]), who: user_of(v, i(&h["created_by_id"])), what })
        })
        .collect();
    out.reverse();
    out
}

pub async fn history(State(st): State<AppState>, u: CurrentUser, Path(id): Path<i64>) -> AppResult<Json<Vec<HistoryLine>>> {
    let z = client(&st, &u).await?;
    let v = z.get(&format!("/api/v1/ticket_history/{id}"), &[]).await?;
    Ok(Json(history_lines(&v)))
}

// ---------------------------------------------------------------- risposte predefinite, nuovi ticket e clienti

#[derive(Serialize)]
pub struct TextModule {
    pub id: i64,
    pub name: String,
    pub keywords: String,
    pub text: String,
}

pub async fn text_modules(State(st): State<AppState>, u: CurrentUser) -> AppResult<Json<Vec<TextModule>>> {
    let z = client(&st, &u).await?;
    let v = z.get("/api/v1/text_modules", &[]).await.unwrap_or(Value::Null);
    let mut list: Vec<TextModule> = v
        .as_array()
        .into_iter()
        .flatten()
        .filter(|m| m["active"].as_bool() != Some(false))
        .filter_map(|m| {
            Some(TextModule {
                id: m["id"].as_i64()?,
                name: s(&m["name"]),
                keywords: s(&m["keywords"]),
                text: html_to_text(m["content"].as_str().unwrap_or_default()),
            })
        })
        .collect();
    list.sort_by_key(|m| m.name.to_lowercase());
    Ok(Json(list))
}

#[derive(Deserialize)]
pub struct GroupQuery {
    group: i64,
}

/// La firma del gruppo in Zammad (html con i segnaposto `#{…}` ancora da riempire, null se il gruppo non ne ha) e i
/// dati di chi scrive, con cui l'interfaccia riempie i segnaposto (`web/src/lib/signature.ts`).
pub async fn group_signature(State(st): State<AppState>, u: CurrentUser, Query(q): Query<GroupQuery>) -> AppResult<Json<Value>> {
    let z = client(&st, &u).await?;
    let sid = z.get(&format!("/api/v1/groups/{}", q.group), &[]).await.ok().and_then(|g| g["signature_id"].as_i64());
    let html = match sid {
        Some(sid) => z
            .get(&format!("/api/v1/signatures/{sid}"), &[])
            .await
            .ok()
            .filter(|v| v["active"].as_bool() != Some(false))
            .map(|v| s(&v["body"]))
            .filter(|b| !b.trim().is_empty()),
        None => None,
    };
    let me = z.get("/api/v1/users/me", &[]).await.unwrap_or(Value::Null);
    let user: Map<String, Value> = ["firstname", "lastname", "email", "phone", "mobile", "fax", "department"]
        .iter()
        .map(|k| (k.to_string(), s(&me[*k]).into()))
        .collect();
    Ok(Json(json!({ "html": html, "user": user })))
}

// ---------------------------------------------------------------- la firma di ognuno

/// Firma personale, immagini incorporate comprese.
pub const MAX_SIGNATURE: usize = 2 * 1024 * 1024;

#[derive(Serialize, Deserialize)]
pub struct Signature {
    /// group (quella del gruppo in Zammad), mine (`html`) o none.
    mode: String,
    #[serde(default)]
    html: String,
}

pub async fn get_signature(State(st): State<AppState>, u: CurrentUser) -> AppResult<Json<Signature>> {
    let row: Option<(String, String)> =
        sqlx::query_as("SELECT mode, html FROM user_signature WHERE user_id = ?").bind(u.id).fetch_optional(&st.db).await?;
    Ok(Json(row.map(|(mode, html)| Signature { mode, html }).unwrap_or(Signature { mode: "group".into(), html: String::new() })))
}

pub async fn put_signature(State(st): State<AppState>, u: CurrentUser, Json(b): Json<Signature>) -> AppResult<Json<Signature>> {
    if u.api_key || u.display {
        return Err(bad("La firma si imposta dall'app, con il proprio accesso"));
    }
    if !matches!(b.mode.as_str(), "group" | "mine" | "none") {
        return Err(bad("Tipo di firma non valido"));
    }
    if b.html.len() > MAX_SIGNATURE {
        return Err(bad("Firma troppo grande: al massimo 2 MB, immagini comprese"));
    }
    sqlx::query(
        "INSERT INTO user_signature (user_id, mode, html, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET mode = excluded.mode, html = excluded.html, updated_at = excluded.updated_at",
    )
    .bind(u.id)
    .bind(&b.mode)
    .bind(b.html.trim())
    .bind(crate::api::now())
    .execute(&st.db)
    .await?;
    get_signature(State(st), u).await
}

/// Gruppi, stati e priorità per un ticket nuovo.
pub async fn form(State(st): State<AppState>, u: CurrentUser) -> AppResult<Json<Value>> {
    let z = client(&st, &u).await?;
    let m = meta(&z).await?;
    let groups = groups_list(&z).await;
    let default = crate::zammad::setting(&st.db, "zammad_group").await?;
    Ok(Json(json!({
        "groups": groups,
        "default_group": default,
        "states": m.states.iter().filter(|o| matches!(o.kind.as_str(), "new" | "open" | "closed")).collect::<Vec<_>>(),
        "priorities": m.priorities,
    })))
}

#[derive(Deserialize)]
pub struct NewTicket {
    title: String,
    group_id: i64,
    customer_id: i64,
    /// phone (telefonata ricevuta), email (email al cliente) o note (nota interna).
    kind: String,
    text: String,
    priority_id: Option<i64>,
    state_id: Option<i64>,
    #[serde(default)]
    assign_me: bool,
    #[serde(default)]
    files: Vec<NewFile>,
    /// Il primo messaggio formattato, firma compresa (come in `NewArticle`). Vuoto: si usa `text`.
    #[serde(default)]
    html: String,
}

pub async fn create(State(st): State<AppState>, u: CurrentUser, Json(b): Json<NewTicket>) -> AppResult<Json<Value>> {
    let z = client(&st, &u).await?;
    let title = b.title.trim();
    if title.is_empty() || title.chars().count() > 250 {
        return Err(bad("Scrivi il titolo del ticket"));
    }
    if b.group_id <= 0 || b.customer_id <= 0 {
        return Err(bad("Scegli il gruppo e il cliente"));
    }
    let text = b.text.trim();
    let html = b.html.trim();
    if text.is_empty() && !html.contains("<img") {
        return Err(bad("Scrivi il primo messaggio"));
    }
    if html.len() > MAX_UPLOAD {
        return Err(bad("Messaggio troppo grande: troppe immagini incollate"));
    }
    let body = if html.is_empty() { text_html(text) } else { html.to_string() };
    let mut article = json!({ "subject": title, "body": body, "content_type": "text/html" });
    match b.kind.as_str() {
        "phone" => {
            article["type"] = "phone".into();
            article["sender"] = "Customer".into();
            article["internal"] = false.into();
        }
        "email" => {
            let c = z.get(&format!("/api/v1/users/{}", b.customer_id), &[]).await?;
            let email = s(&c["email"]);
            if !email.contains('@') {
                return Err(bad("Il cliente non ha un indirizzo email: scegli «Telefonata» o «Nota interna»"));
            }
            article["type"] = "email".into();
            article["sender"] = "Agent".into();
            article["internal"] = false.into();
            article["to"] = email.into();
        }
        "note" => {
            article["type"] = "note".into();
            article["sender"] = "Agent".into();
            article["internal"] = true.into();
        }
        _ => return Err(bad("Tipo di messaggio non valido")),
    }
    let files = files_json(&b.files)?;
    if !files.is_empty() {
        article["attachments"] = files.into();
    }
    let mut ticket = json!({ "title": title, "group_id": b.group_id, "customer_id": b.customer_id, "article": article });
    if let Some(p) = b.priority_id.filter(|p| *p > 0) {
        ticket["priority_id"] = p.into();
    }
    if let Some(sid) = b.state_id.filter(|p| *p > 0) {
        ticket["state_id"] = sid.into();
    }
    if b.assign_me {
        let me = my_zammad_id(&st.db, u.id).await?;
        if me > 1 {
            ticket["owner_id"] = me.into();
        }
    }
    let v = z.call(Method::POST, "/api/v1/tickets", &[], Some(&ticket)).await?;
    let id = v["id"].as_i64().ok_or_else(|| bad("Zammad non ha restituito il ticket creato"))?;
    Ok(Json(json!({ "id": id, "number": s(&v["number"]) })))
}

#[derive(Deserialize)]
pub struct NewCustomer {
    firstname: String,
    #[serde(default)]
    lastname: String,
    #[serde(default)]
    email: String,
    #[serde(default)]
    phone: String,
    /// Nome dell'organizzazione di Zammad (deve esistere già).
    #[serde(default)]
    organization: String,
}

/// Nuovo cliente in Zammad (per aprirgli un ticket).
pub async fn create_customer(State(st): State<AppState>, u: CurrentUser, Json(b): Json<NewCustomer>) -> AppResult<Json<Value>> {
    let z = client(&st, &u).await?;
    let first = b.firstname.trim();
    if first.is_empty() && b.lastname.trim().is_empty() {
        return Err(bad("Scrivi il nome del cliente"));
    }
    let email = b.email.trim();
    if !email.is_empty() && !valid_addresses(email) {
        return Err(bad("Email non valida"));
    }
    let mut body = json!({ "firstname": first, "lastname": b.lastname.trim(), "roles": ["Customer"] });
    if !email.is_empty() {
        body["email"] = email.into();
    }
    if !b.phone.trim().is_empty() {
        body["phone"] = b.phone.trim().into();
    }
    if !b.organization.trim().is_empty() {
        body["organization"] = b.organization.trim().into();
    }
    let v = z.call(Method::POST, "/api/v1/users", &[], Some(&body)).await?;
    Ok(Json(json!({ "id": v["id"], "name": person_name(&v), "email": s(&v["email"]), "org_name": b.organization.trim() })))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn meta_of() -> Meta {
        Meta {
            at: Instant::now(),
            states: vec![
                Opt { id: 1, name: "new".into(), kind: "new".into() },
                Opt { id: 2, name: "open".into(), kind: "open".into() },
                Opt { id: 3, name: "pending reminder".into(), kind: "pending".into() },
                Opt { id: 4, name: "closed".into(), kind: "closed".into() },
                Opt { id: 5, name: "merged".into(), kind: "hidden".into() },
            ],
            priorities: vec![
                Opt { id: 2, name: "2 normal".into(), kind: String::new() },
                Opt { id: 3, name: "3 high".into(), kind: String::new() },
            ],
        }
    }

    #[test]
    fn tipi_di_stato() {
        assert_eq!(state_kind("pending reminder"), "pending");
        assert_eq!(state_kind("In attesa di chiusura"), "pending");
        assert_eq!(state_kind("new"), "new");
        assert_eq!(state_kind("closed"), "closed");
        assert_eq!(state_kind("merged"), "hidden");
        assert_eq!(state_kind("open"), "open");
        assert_eq!(state_kind("in lavorazione"), "open");
    }

    #[test]
    fn elenco_di_una_vista() {
        let data = json!({
            "index": { "tickets": [{ "id": 8 }, { "id": 7 }] },
            "assets": {
                "Ticket": {
                    "7": { "id": 7, "number": "31007", "title": "VPN", "state_id": 2, "priority_id": 3, "owner_id": 1, "customer_id": 70, "group_id": 1,
                           "escalation_at": "2020-01-01T00:00:00Z", "article_count": 3, "updated_at": "x" },
                    "8": { "id": 8, "number": "31008", "title": "Stampante", "state_id": 3, "priority_id": 2, "owner_id": 5, "customer_id": 70,
                           "organization_id": 9, "group_id": 1, "escalation_at": "2020-01-01T00:00:00Z" }
                },
                "User": { "70": { "firstname": "Mario", "lastname": "Rossi" }, "5": { "firstname": "Edo", "lastname": "M" } },
                "Organization": { "9": { "name": "Talenti" } },
                "Group": { "1": { "name": "Assistenza" } }
            }
        });
        let r = rows(&data, data.pointer("/index/tickets").and_then(Value::as_array), &meta_of());
        assert_eq!(r.iter().map(|x| x.id).collect::<Vec<_>>(), vec![8, 7]);
        assert_eq!((r[0].who.as_str(), r[0].owner.as_str(), r[0].kind.as_str(), r[0].escalated), ("Talenti", "Edo M", "pending", false));
        assert_eq!((r[1].who.as_str(), r[1].owner.as_str(), r[1].priority.as_str(), r[1].escalated), ("Mario Rossi", "", "3 high", true));
        assert_eq!(r[1].group, "Assistenza");
    }

    #[test]
    fn messaggi_con_immagini_e_allegati() {
        let raw = json!([
            { "id": 2, "from": "Mario <m@x.it>", "sender": "Customer", "type": "email", "internal": false, "content_type": "text/html",
              "body": "<p>Ecco la foto</p><img src=\"cid:abc@x\"><img src=\"https://tracker.example/p.gif\">",
              "attachments": [
                { "id": 11, "filename": "foto.png", "size": "2048", "preferences": { "Content-Type": "image/png", "Content-ID": "<abc@x>" } },
                { "id": 12, "filename": "log.txt", "size": 10, "preferences": { "Mime-Type": "text/plain; charset=utf-8" } }
              ] },
            { "id": 1, "from": "Agente", "sender": "Agent", "type": "note", "internal": true, "content_type": "text/plain", "body": "a < b", "time_unit": "15" }
        ]);
        let a = articles(&raw);
        assert_eq!(a[0].id, 1);
        assert_eq!(a[0].text, "a < b");
        assert_eq!(a[0].time_unit, Some(15.0));
        assert_eq!(a[1].text, "Ecco la foto\n\n[[img:11]]\n\n[immagine]");
        assert_eq!(
            a[1].attachments.iter().map(|f| (f.id, f.inline, f.mime.as_str(), f.size)).collect::<Vec<_>>(),
            vec![(11, true, "image/png", 2048), (12, false, "text/plain", 10)]
        );
        assert_eq!(reply_address(&a, &raw), "Mario <m@x.it>");
    }

    #[test]
    fn responsabili_e_stati_ammessi() {
        let all = json!({ "form_meta": { "dependencies": { "group_id": { "1": { "owner_id": ["5", 6, 1] } } }, "filter": { "state_id": [1, 2, 4] } } });
        assert_eq!(owners_allowed(&all, 1), vec![5, 6]);
        assert!(owners_allowed(&all, 2).is_empty());
        let m = meta_of();
        assert_eq!(states_allowed(&all, &m.states, 3).iter().map(|o| o.id).collect::<Vec<_>>(), vec![1, 2, 3, 4]);
        assert_eq!(states_allowed(&json!({}), &m.states, 2).iter().map(|o| o.id).collect::<Vec<_>>(), vec![1, 2, 3, 4]);
    }

    #[test]
    fn testo_come_html_e_indirizzi() {
        assert_eq!(text_html(" a <b> & c\nriga "), "a &lt;b&gt; &amp; c<br>riga");
        assert!(valid_addresses("a@b.it, c@d.it"));
        assert!(valid_addresses(""));
        assert!(!valid_addresses("non è un indirizzo"));
        let f = files_json(&[NewFile { name: "../x.txt".into(), mime: String::new(), data: B64.encode(b"ciao") }]).unwrap();
        assert_eq!(f[0]["filename"], "..x.txt");
        assert_eq!(f[0]["mime-type"], "application/octet-stream");
        assert!(files_json(&[NewFile { name: "a".into(), mime: String::new(), data: "%%%".into() }]).is_err());
    }

    #[test]
    fn cronologia_in_italiano() {
        let v = json!({ "history": [
            { "type": "created", "object": "Ticket", "created_by_id": 5, "created_at": "1" },
            { "type": "updated", "object": "Ticket", "attribute": "state", "value_from": "new", "value_to": "open", "created_by_id": 5, "created_at": "2" },
            { "type": "added", "object": "Ticket", "attribute": "tag", "value_to": "vip", "created_by_id": 5, "created_at": "3" },
            { "type": "notification", "object": "Ticket", "created_at": "4" }
        ], "assets": { "User": { "5": { "firstname": "Edo", "lastname": "M" } } } });
        let h = history_lines(&v);
        assert_eq!(
            h.iter().map(|l| l.what.as_str()).collect::<Vec<_>>(),
            vec!["ha aggiunto il tag «vip»", "stato: new → open", "ha creato il ticket"]
        );
        assert_eq!(h[0].who, "Edo M");
    }
}
