//! Notifiche push (Web Push): avvisano anche con EasyFlow chiuso, sul telefono e nel browser.
//!
//! Il browser si iscrive con la chiave pubblica del server (`GET /api/push/key`) e manda l'iscrizione
//! (`POST /api/push/subscriptions`, tolta con `POST /api/push/unsubscribe`). Un compito in sottofondo legge le attività nuove e manda a chi è coinvolto lo
//! stesso avviso del campanello (`web/src/lib/notify.ts`): assegnazioni, lavori creati per qualcuno, commenti,
//! menzioni e cambi di stato fatti da altri; alle 8 il promemoria delle scadenze del giorno.
//!
//! Il messaggio è cifrato per il singolo browser (RFC 8291, `aes128gcm`) e firmato con la chiave del server (VAPID,
//! RFC 8292): il servizio push di Google, Apple, Microsoft o Mozilla lo consegna senza poterlo leggere. La chiave
//! privata è generata al primo uso e resta nel database (`push_state`).

use std::collections::HashMap;
use std::time::Duration;

use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes128Gcm, Nonce,
};
use axum::{extract::State, http::HeaderMap, Json};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use chrono::{Local, Timelike};
use hkdf::Hkdf;
use p256::{
    ecdsa::{signature::Signer, Signature, SigningKey},
    elliptic_curve::sec1::ToEncodedPoint,
    PublicKey, SecretKey,
};
use rand_core::{OsRng, RngCore};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::Sha256;
use sqlx::SqlitePool;

use crate::{
    api::now,
    auth::CurrentUser,
    error::{bad, AppResult},
    AppState,
};

/// Servizi push dei browser: si accettano solo questi indirizzi (il server non manda richieste altrove).
const PUSH_HOSTS: &[&str] = &["fcm.googleapis.com", "push.services.mozilla.com", "push.apple.com", "notify.windows.com"];

fn allowed_endpoint(endpoint: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(endpoint) else { return false };
    let host = url.host_str().unwrap_or("");
    url.scheme() == "https" && endpoint.len() <= 1000 && PUSH_HOSTS.iter().any(|h| host == *h || host.ends_with(&format!(".{h}")))
}

async fn state_get(db: &SqlitePool, key: &str) -> sqlx::Result<Option<String>> {
    sqlx::query_scalar("SELECT value FROM push_state WHERE key = ?").bind(key).fetch_optional(db).await
}

async fn state_set(db: &SqlitePool, key: &str, value: &str) -> sqlx::Result<()> {
    sqlx::query("INSERT INTO push_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .bind(key)
        .bind(value)
        .execute(db)
        .await?;
    Ok(())
}

/// Chiave VAPID del server: creata la prima volta, poi sempre la stessa (cambiarla annullerebbe le iscrizioni).
async fn vapid_key(db: &SqlitePool) -> anyhow::Result<SigningKey> {
    if state_get(db, "vapid_private").await?.is_none() {
        let k = SigningKey::random(&mut OsRng);
        sqlx::query("INSERT OR IGNORE INTO push_state (key, value) VALUES ('vapid_private', ?)")
            .bind(B64.encode(k.to_bytes()))
            .execute(db)
            .await?;
    }
    let v = state_get(db, "vapid_private").await?.unwrap_or_default();
    Ok(SigningKey::from_slice(&B64.decode(v)?)?)
}

fn public_bytes(k: &SigningKey) -> Vec<u8> {
    k.verifying_key().to_encoded_point(false).as_bytes().to_vec()
}

// ---------------------------------------------------------------- API

pub async fn key(State(s): State<AppState>, _u: CurrentUser) -> AppResult<Json<Value>> {
    let k = vapid_key(&s.db).await?;
    Ok(Json(json!({ "key": B64.encode(public_bytes(&k)) })))
}

#[derive(Deserialize)]
pub struct SubKeys {
    p256dh: String,
    auth: String,
}

#[derive(Deserialize)]
pub struct Subscription {
    endpoint: String,
    keys: Option<SubKeys>,
}

pub async fn subscribe(
    State(s): State<AppState>,
    u: CurrentUser,
    headers: HeaderMap,
    Json(b): Json<Subscription>,
) -> AppResult<Json<Value>> {
    if !allowed_endpoint(&b.endpoint) {
        return Err(bad("Servizio di notifiche non riconosciuto"));
    }
    let keys = b.keys.ok_or_else(|| bad("Iscrizione senza chiavi"))?;
    let p256dh = B64.decode(keys.p256dh.trim_end_matches('=')).map_err(|_| bad("Chiave non valida"))?;
    let auth = B64.decode(keys.auth.trim_end_matches('=')).map_err(|_| bad("Chiave non valida"))?;
    if PublicKey::from_sec1_bytes(&p256dh).is_err() || auth.len() != 16 {
        return Err(bad("Chiave non valida"));
    }
    // L'indirizzo del sito fa da contatto nella firma (Apple lo richiede).
    if let Some(origin) = headers.get("origin").and_then(|v| v.to_str().ok()).filter(|o| o.starts_with("https://")) {
        state_set(&s.db, "contact", origin).await?;
    }
    // Lo stesso browser passato a un'altra persona: l'iscrizione segue chi l'ha fatta per ultimo.
    sqlx::query(
        "INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth",
    )
    .bind(u.id)
    .bind(&b.endpoint)
    .bind(B64.encode(&p256dh))
    .bind(B64.encode(&auth))
    .bind(now())
    .execute(&s.db)
    .await?;
    Ok(Json(json!({ "ok": true })))
}

pub async fn unsubscribe(State(s): State<AppState>, u: CurrentUser, Json(b): Json<Subscription>) -> AppResult<Json<Value>> {
    sqlx::query("DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?")
        .bind(&b.endpoint)
        .bind(u.id)
        .execute(&s.db)
        .await?;
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------- cifratura e invio

/// Corpo cifrato per un browser (RFC 8291, un solo record `aes128gcm`).
fn encrypt(payload: &[u8], ua_public: &[u8], auth_secret: &[u8]) -> anyhow::Result<Vec<u8>> {
    let mut salt = [0u8; 16];
    OsRng.fill_bytes(&mut salt);
    encrypt_with(payload, ua_public, auth_secret, &SecretKey::random(&mut OsRng), salt)
}

/// Come `encrypt`, con chiave temporanea e sale indicati (per provarla sull'esempio dell'RFC).
fn encrypt_with(payload: &[u8], ua_public: &[u8], auth_secret: &[u8], eph: &SecretKey, salt: [u8; 16]) -> anyhow::Result<Vec<u8>> {
    let ua = PublicKey::from_sec1_bytes(ua_public)?;
    let as_public = eph.public_key().to_encoded_point(false).as_bytes().to_vec();
    let shared = p256::ecdh::diffie_hellman(eph.to_nonzero_scalar(), ua.as_affine());

    let mut key_info = b"WebPush: info\0".to_vec();
    key_info.extend_from_slice(ua_public);
    key_info.extend_from_slice(&as_public);
    let mut ikm = [0u8; 32];
    Hkdf::<Sha256>::new(Some(auth_secret), shared.raw_secret_bytes())
        .expand(&key_info, &mut ikm)
        .map_err(|_| anyhow::anyhow!("hkdf"))?;

    let hk = Hkdf::<Sha256>::new(Some(&salt), &ikm);
    let (mut cek, mut nonce) = ([0u8; 16], [0u8; 12]);
    hk.expand(b"Content-Encoding: aes128gcm\0", &mut cek).map_err(|_| anyhow::anyhow!("hkdf"))?;
    hk.expand(b"Content-Encoding: nonce\0", &mut nonce).map_err(|_| anyhow::anyhow!("hkdf"))?;

    let mut plain = payload.to_vec();
    plain.push(2); // ultimo (e unico) record
    let cipher = Aes128Gcm::new_from_slice(&cek)?
        .encrypt(Nonce::from_slice(&nonce), plain.as_ref())
        .map_err(|_| anyhow::anyhow!("cifratura non riuscita"))?;

    let mut body = salt.to_vec();
    body.extend_from_slice(&4096u32.to_be_bytes());
    body.push(as_public.len() as u8);
    body.extend_from_slice(&as_public);
    body.extend_from_slice(&cipher);
    Ok(body)
}

/// Intestazione `Authorization` VAPID per il servizio push dell'indirizzo indicato.
fn vapid_header(key: &SigningKey, endpoint: &str, contact: &str) -> anyhow::Result<String> {
    let url = reqwest::Url::parse(endpoint)?;
    let aud = format!("{}://{}", url.scheme(), url.host_str().unwrap_or_default());
    let exp = chrono::Utc::now().timestamp() + 12 * 3600;
    let head = B64.encode(br#"{"typ":"JWT","alg":"ES256"}"#);
    let claims = B64.encode(json!({ "aud": aud, "exp": exp, "sub": contact }).to_string());
    let msg = format!("{head}.{claims}");
    let sig: Signature = key.sign(msg.as_bytes());
    Ok(format!("vapid t={msg}.{}, k={}", B64.encode(sig.to_bytes()), B64.encode(public_bytes(key))))
}

struct Sender {
    http: reqwest::Client,
    key: SigningKey,
    contact: String,
}

impl Sender {
    async fn new(db: &SqlitePool) -> anyhow::Result<Self> {
        let contact = match state_get(db, "contact").await? {
            Some(c) => c,
            None => "mailto:easyflow@example.com".into(),
        };
        Ok(Self {
            http: reqwest::Client::builder().timeout(Duration::from_secs(15)).build()?,
            key: vapid_key(db).await?,
            contact,
        })
    }

    /// Manda l'avviso a tutti i dispositivi della persona; le iscrizioni scadute vengono tolte.
    async fn send(&self, db: &SqlitePool, user: i64, msg: &Value) -> anyhow::Result<()> {
        let subs: Vec<(i64, String, String, String)> =
            sqlx::query_as("SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?").bind(user).fetch_all(db).await?;
        let payload = msg.to_string();
        for (id, endpoint, p256dh, auth) in subs {
            let body = encrypt(payload.as_bytes(), &B64.decode(&p256dh)?, &B64.decode(&auth)?)?;
            let res = self
                .http
                .post(&endpoint)
                .header("Authorization", vapid_header(&self.key, &endpoint, &self.contact)?)
                .header("Content-Encoding", "aes128gcm")
                .header("Content-Type", "application/octet-stream")
                .header("TTL", "86400")
                .header("Urgency", "normal")
                .body(body)
                .send()
                .await;
            match res {
                Ok(r) if r.status().is_success() => tracing::debug!("notifica push consegnata al servizio ({})", r.status()),
                Ok(r) if r.status().as_u16() == 404 || r.status().as_u16() == 410 => {
                    tracing::info!("iscrizione push scaduta, tolta ({})", r.status());
                    sqlx::query("DELETE FROM push_subscriptions WHERE id = ?").bind(id).execute(db).await?;
                }
                Ok(r) => {
                    let st = r.status();
                    tracing::warn!("notifica push rifiutata ({st}): {}", r.text().await.unwrap_or_default().chars().take(300).collect::<String>())
                }
                Err(e) => tracing::warn!("notifica push non inviata: {e}"),
            }
        }
        Ok(())
    }
}

// ---------------------------------------------------------------- chi avvisare

struct Act {
    id: i64,
    actor: Option<i64>,
    item: i64,
    action: String,
    detail: String,
    at: String,
    title: String,
    owner: Option<i64>,
    created_by: Option<i64>,
}

/// Una notifica da mandare: a chi, con quale etichetta (la stessa etichetta sostituisce la precedente) e cosa.
#[derive(Debug, PartialEq)]
pub struct Note {
    pub user: i64,
    pub tag: String,
    pub text: String,
    pub item: i64,
    pub title: String,
}

fn first_name(names: &HashMap<i64, String>, id: Option<i64>) -> String {
    id.and_then(|i| names.get(&i)).and_then(|n| n.split_whitespace().next()).unwrap_or("Qualcuno").to_string()
}

/// Le stesse regole del campanello (`noticesFor` in `web/src/lib/notify.ts`), mai per le proprie azioni.
fn notes_for(acts: &[Act], collabs: &HashMap<i64, Vec<i64>>, names: &HashMap<i64, String>) -> Vec<Note> {
    let mut out: Vec<Note> = Vec::new();
    for a in acts {
        let who = first_name(names, a.actor);
        let involved = |u: i64| a.owner == Some(u) || collabs.get(&a.item).is_some_and(|c| c.contains(&u));
        // Commento e menzione dello stesso commento: una sola notifica (vince la menzione, che arriva dopo).
        let comment_tag = format!("c{}-{}-{}", a.item, a.actor.unwrap_or(0), a.at);
        let mut to: Vec<(i64, String, String)> = Vec::new();
        match a.action.as_str() {
            "assigned" => {
                if let Ok(u) = a.detail.parse() {
                    to.push((u, format!("a{}", a.id), format!("{who} ti ha assegnato questo lavoro")));
                }
            }
            "created" => {
                if let Some(u) = a.owner {
                    to.push((u, format!("a{}", a.id), format!("{who} ha creato questo lavoro per te")));
                }
            }
            "commented" => {
                let mut people: Vec<i64> = a.owner.into_iter().chain(a.created_by).collect();
                people.extend(collabs.get(&a.item).cloned().unwrap_or_default());
                people.sort();
                people.dedup();
                for u in people.into_iter().filter(|u| involved(*u) || a.created_by == Some(*u)) {
                    to.push((u, comment_tag.clone(), format!("{who} ha scritto un commento")));
                }
            }
            "mentioned" => {
                if let Ok(u) = a.detail.parse() {
                    to.push((u, comment_tag.clone(), format!("{who} ti ha menzionato in un commento")));
                }
            }
            "status" => {
                if let Some((_, label)) = crate::mcp::STATUS.iter().find(|(k, _)| *k == a.detail) {
                    let mut people: Vec<i64> = a.owner.into_iter().chain(a.created_by).collect();
                    people.dedup();
                    for u in people {
                        to.push((u, format!("a{}", a.id), format!("{who} l'ha segnato come «{}»", label.to_lowercase())));
                    }
                }
            }
            _ => {}
        }
        for (user, tag, text) in to {
            if Some(user) == a.actor {
                continue;
            }
            out.retain(|n| !(n.user == user && n.tag == tag));
            out.push(Note { user, tag, text, item: a.item, title: a.title.clone() });
        }
    }
    out
}

/// Attività nuove dall'ultimo giro: manda le notifiche e ricorda fin dove è arrivato.
async fn process_activity(db: &SqlitePool, sender: &Sender) -> anyhow::Result<()> {
    let max: i64 = sqlx::query_scalar("SELECT COALESCE(MAX(id), 0) FROM activity").fetch_one(db).await?;
    let last = match state_get(db, "last_activity").await? {
        Some(v) => v.parse().unwrap_or(max),
        // Prima volta: la cronologia passata non si notifica.
        None => {
            state_set(db, "last_activity", &max.to_string()).await?;
            return Ok(());
        }
    };
    if max <= last {
        return Ok(());
    }
    let any: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM push_subscriptions)").fetch_one(db).await?;
    if any {
        // Solo novità recenti: dopo un fermo del server non si riversa tutto sui telefoni.
        let since = (chrono::Utc::now() - chrono::Duration::hours(24)).format("%Y-%m-%dT%H:%M:%SZ").to_string();
        let rows: Vec<(i64, Option<i64>, i64, String, String, String, String, Option<i64>, Option<i64>)> = sqlx::query_as(
            "SELECT a.id, a.actor_id, a.work_item_id, a.action, a.detail, a.created_at, w.title, w.owner_id, w.created_by
             FROM activity a JOIN work_items w ON w.id = a.work_item_id
             WHERE a.id > ? AND a.id <= ? AND a.created_at >= ? ORDER BY a.id",
        )
        .bind(last)
        .bind(max)
        .bind(&since)
        .fetch_all(db)
        .await?;
        let acts: Vec<Act> = rows
            .into_iter()
            .map(|(id, actor, item, action, detail, at, title, owner, created_by)| Act { id, actor, item, action, detail, at, title, owner, created_by })
            .collect();
        let mut collabs: HashMap<i64, Vec<i64>> = HashMap::new();
        for a in &acts {
            if !collabs.contains_key(&a.item) {
                let c: Vec<i64> = sqlx::query_scalar("SELECT user_id FROM collaborators WHERE work_item_id = ?").bind(a.item).fetch_all(db).await?;
                collabs.insert(a.item, c);
            }
        }
        let names: HashMap<i64, String> = sqlx::query_as("SELECT id, name FROM users").fetch_all(db).await?.into_iter().collect();
        for n in notes_for(&acts, &collabs, &names) {
            let msg = json!({
                "title": "EasyFlow",
                "body": format!("{}\nEF-{} · {}", n.text, n.item, n.title),
                "tag": n.tag,
                "url": format!("/lavori/{}", n.item),
            });
            sender.send(db, n.user, &msg).await?;
        }
    }
    state_set(db, "last_activity", &max.to_string()).await?;
    Ok(())
}

/// Alle 8 (ora del server) il promemoria con i propri lavori aperti scaduti o in scadenza oggi.
async fn daily_reminder(db: &SqlitePool, sender: &Sender) -> anyhow::Result<()> {
    let now = Local::now();
    let today = now.format("%Y-%m-%d").to_string();
    if now.hour() < 8 || state_get(db, "reminder_day").await?.as_deref() == Some(today.as_str()) {
        return Ok(());
    }
    state_set(db, "reminder_day", &today).await?;
    let users: Vec<i64> = sqlx::query_scalar("SELECT DISTINCT user_id FROM push_subscriptions").fetch_all(db).await?;
    for u in users {
        let (late, due): (i64, i64) = sqlx::query_as(
            "SELECT COALESCE(SUM(due_date < ?1), 0), COALESCE(SUM(due_date = ?1), 0) FROM work_items w
             WHERE status NOT IN ('done', 'cancelled') AND due_date IS NOT NULL
               AND (owner_id = ?2 OR EXISTS (SELECT 1 FROM collaborators c WHERE c.work_item_id = w.id AND c.user_id = ?2))",
        )
        .bind(&today)
        .bind(u)
        .fetch_one(db)
        .await?;
        if let Some(text) = reminder_text(late, due) {
            let msg = json!({ "title": "EasyFlow · scadenze", "body": text, "tag": format!("due{today}"), "url": format!("/lavori?responsabile={u}&raggruppa=scadenza") });
            sender.send(db, u, &msg).await?;
        }
    }
    Ok(())
}

/// Stesso testo del promemoria nel campanello.
pub fn reminder_text(late: i64, due: i64) -> Option<String> {
    let lavori = |n: i64| format!("{n} {}", if n == 1 { "lavoro" } else { "lavori" });
    let scaduti = |n: i64| if n == 1 { "scaduto" } else { "scaduti" };
    match (late, due) {
        (0, 0) => None,
        (0, d) => Some(format!("Hai {} in scadenza oggi", lavori(d))),
        (l, 0) => Some(format!("Hai {} {}", lavori(l), scaduti(l))),
        (l, d) => Some(format!("Hai {} in scadenza oggi e {l} {}", lavori(d), scaduti(l))),
    }
}

/// Compito in sottofondo: ogni 15 secondi controlla le attività nuove e l'ora del promemoria.
pub fn spawn(db: SqlitePool) {
    tokio::spawn(async move {
        let mut sender: Option<Sender> = None;
        loop {
            tokio::time::sleep(Duration::from_secs(15)).await;
            if sender.is_none() {
                match Sender::new(&db).await {
                    Ok(s) => sender = Some(s),
                    Err(e) => {
                        tracing::warn!("notifiche push non disponibili: {e:#}");
                        continue;
                    }
                }
            }
            let s = sender.as_mut().expect("impostato sopra");
            // Il contatto può essere arrivato con la prima iscrizione.
            if let Ok(Some(c)) = state_get(&db, "contact").await {
                s.contact = c;
            }
            if let Err(e) = process_activity(&db, s).await {
                tracing::warn!("notifiche push: {e:#}");
            }
            if let Err(e) = daily_reminder(&db, s).await {
                tracing::warn!("promemoria push: {e:#}");
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn act(id: i64, actor: i64, action: &str, detail: &str) -> Act {
        Act {
            id,
            actor: Some(actor),
            item: 10,
            action: action.into(),
            detail: detail.into(),
            at: "2026-12-08T09:00:00Z".into(),
            title: "Firewall".into(),
            owner: Some(1),
            created_by: Some(2),
        }
    }

    #[test]
    fn regole_come_il_campanello() {
        let names = HashMap::from([(1, "Anna Rossi".to_string()), (2, "Bruno Verdi".to_string()), (3, "Carla Neri".to_string())]);
        let collabs = HashMap::from([(10, vec![3])]);
        let acts = vec![
            act(1, 2, "assigned", "1"),
            act(2, 2, "commented", ""),
            act(3, 2, "mentioned", "1"),
            act(4, 1, "status", "blocked"),
            act(5, 2, "updated", ""),
        ];
        let n = notes_for(&acts, &collabs, &names);
        let got: Vec<(i64, &str)> = n.iter().map(|x| (x.user, x.text.as_str())).collect();
        assert_eq!(
            got,
            vec![
                (1, "Bruno ti ha assegnato questo lavoro"),
                (3, "Bruno ha scritto un commento"),
                (1, "Bruno ti ha menzionato in un commento"),
                (2, "Anna l'ha segnato come «bloccato»"),
            ]
        );
    }

    #[test]
    fn testo_del_promemoria() {
        assert_eq!(reminder_text(0, 0), None);
        assert_eq!(reminder_text(1, 1).unwrap(), "Hai 1 lavoro in scadenza oggi e 1 scaduto");
        assert_eq!(reminder_text(3, 0).unwrap(), "Hai 3 lavori scaduti");
    }

    #[test]
    fn solo_servizi_push_noti() {
        assert!(allowed_endpoint("https://fcm.googleapis.com/fcm/send/abc"));
        assert!(allowed_endpoint("https://web.push.apple.com/QH"));
        assert!(allowed_endpoint("https://wns2-db5p.notify.windows.com/w/?token=x"));
        assert!(!allowed_endpoint("http://fcm.googleapis.com/x"));
        assert!(!allowed_endpoint("https://evilpush.apple.com.example.org/x"));
        assert!(!allowed_endpoint("https://127.0.0.1/x"));
    }

    /// Esempio dell'RFC 8291, appendice A: stesso risultato byte per byte.
    #[test]
    fn cifratura_come_rfc_8291() {
        let d = |x: &str| B64.decode(x).unwrap();
        let eph = SecretKey::from_slice(&d("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw")).unwrap();
        let salt: [u8; 16] = d("DGv6ra1nlYgDCS1FRnbzlw").try_into().unwrap();
        let body = encrypt_with(
            b"When I grow up, I want to be a watermelon",
            &d("BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4"),
            &d("BTBZMqHH6r4Tts7J_aSIgg"),
            &eph,
            salt,
        )
        .unwrap();
        assert_eq!(
            B64.encode(body),
            "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN"
        );
    }

    #[test]
    fn firma_vapid_verificabile() {
        use p256::ecdsa::{signature::Verifier, VerifyingKey};
        let k = SigningKey::random(&mut OsRng);
        let h = vapid_header(&k, "https://fcm.googleapis.com/fcm/send/abc", "https://esempio.it").unwrap();
        let t = h.strip_prefix("vapid t=").unwrap().split(", k=").next().unwrap();
        let (msg, sig) = t.rsplit_once('.').unwrap();
        let claims: Value = serde_json::from_slice(&B64.decode(msg.split('.').nth(1).unwrap()).unwrap()).unwrap();
        assert_eq!(claims["aud"], "https://fcm.googleapis.com");
        let sig = Signature::from_slice(&B64.decode(sig).unwrap()).unwrap();
        VerifyingKey::from(&k).verify(msg.as_bytes(), &sig).unwrap();
    }

    #[test]
    fn cifratura_ha_il_formato_giusto() {
        let ua = p256::SecretKey::random(&mut OsRng);
        let ua_pub = ua.public_key().to_encoded_point(false).as_bytes().to_vec();
        let body = encrypt(b"ciao", &ua_pub, &[7u8; 16]).unwrap();
        // sale (16) + dimensione record (4) + lunghezza chiave (1) + chiave (65) + testo (4 + 1) + tag (16)
        assert_eq!(body.len(), 16 + 4 + 1 + 65 + 5 + 16);
        assert_eq!(&body[16..20], &4096u32.to_be_bytes());
        assert_eq!(body[20], 65);
    }
}
