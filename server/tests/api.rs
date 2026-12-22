//! Test dell'API e della sincronizzazione: ogni test usa un database SQLite nuovo in una cartella temporanea
//! e chiama il router direttamente (senza rete). Le password sono generate a ogni esecuzione.
//!
//! `cargo test -p easyflow-server` (serve `web/dist`: prima `npm run build` in `web/`).

use axum::{
    body::Body,
    http::{Request, StatusCode},
    Router,
};
use serde_json::{json, Value};
use tower::ServiceExt;

// ------------------------------------------------------------------ ambiente di prova

struct App {
    router: Router,
    admin: String,
    path: std::path::PathBuf,
    files_dir: std::path::PathBuf,
}

impl Drop for App {
    fn drop(&mut self) {
        for ext in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{ext}", self.path.display()));
        }
        let _ = std::fs::remove_dir_all(&self.files_dir);
    }
}

fn password() -> String {
    format!("P{}", uuid::Uuid::new_v4().simple())
}

async fn app() -> App {
    let path = std::env::temp_dir().join(format!("easyflow-test-{}.db", uuid::Uuid::new_v4().simple()));
    let db = easyflow_server::open_db(&path).await.expect("database di prova");
    // Cartella propria per ogni prova: accanto agli allegati EasyFlow tiene anche `update/`.
    let files_dir = std::env::temp_dir().join(format!("easyflow-test-{}", uuid::Uuid::new_v4().simple())).join("attachments");
    let router = easyflow_server::router(easyflow_server::AppState { db, secure_cookies: false, files_dir: files_dir.clone() }, &[]);
    let pw = password();
    let (st, v) = call(
        &router,
        "POST",
        "/api/setup",
        None,
        Some(json!({ "name": "Admin Prova", "email": "admin@prova.test", "password": pw, "team_name": "Prova", "demo": false })),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "setup: {v}");
    // La configurazione non apre la sessione: si configura la verifica in due passaggi, poi si accede con il codice.
    assert_eq!(v["otp"], "setup", "setup: {v}");
    assert!(v.get("token").is_none());
    let admin = login_with_code(&router, "admin@prova.test", &pw, v["secret"].as_str().unwrap()).await;
    App { router, admin, path, files_dir }
}

/// Accesso con la verifica già proposta: codice dell'intervallo attuale calcolato dal segreto.
async fn login_with_code(router: &Router, email: &str, pw: &str, secret: &str) -> String {
    let code = easyflow_server::otp::code_at(secret, easyflow_server::otp::now_step()).unwrap();
    let (st, v) = call(router, "POST", "/api/auth/login", None, Some(json!({ "email": email, "password": pw, "code": code }))).await;
    assert_eq!(st, StatusCode::OK, "login con codice: {v}");
    v["token"].as_str().expect("sessione dopo il codice").to_string()
}

async fn send(
    router: &Router,
    method: &str,
    path: &str,
    token: Option<&str>,
    body: Option<Value>,
    mutation: Option<&str>,
) -> (StatusCode, Value) {
    let mut req = Request::builder().method(method).uri(path);
    if let Some(t) = token {
        req = req.header("Authorization", format!("Bearer {t}"));
    }
    if let Some(m) = mutation {
        req = req.header("X-Mutation-Id", m);
    }
    let req = match body {
        Some(b) => req.header("Content-Type", "application/json").body(Body::from(b.to_string())),
        None => req.body(Body::empty()),
    }
    .unwrap();
    let res = router.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let bytes = axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

async fn call(router: &Router, method: &str, path: &str, token: Option<&str>, body: Option<Value>) -> (StatusCode, Value) {
    send(router, method, path, token, body, None).await
}

impl App {
    async fn req(&self, method: &str, path: &str, body: Option<Value>) -> (StatusCode, Value) {
        call(&self.router, method, path, Some(&self.admin), body).await
    }

    /// Richiesta che deve riuscire: restituisce il JSON della risposta.
    async fn ok(&self, method: &str, path: &str, body: Option<Value>) -> Value {
        let (st, v) = self.req(method, path, body).await;
        assert!(st.is_success(), "{method} {path}: {st} {v}");
        v
    }

    /// Seconda persona (membro) con la sua sessione.
    async fn member(&self, email: &str) -> (i64, String) {
        let pw = password();
        let u = self.ok("POST", "/api/users", Some(json!({ "name": "Membro Prova", "email": email, "password": pw }))).await;
        let (st, v) = call(&self.router, "POST", "/api/auth/login", None, Some(json!({ "email": email, "password": pw }))).await;
        assert_eq!(st, StatusCode::OK, "login: {v}");
        assert_eq!(v["otp"], "setup", "primo accesso: {v}");
        let token = login_with_code(&self.router, email, &pw, v["secret"].as_str().unwrap()).await;
        (u["id"].as_i64().unwrap(), token)
    }

    async fn item(&self, body: Value) -> i64 {
        self.ok("POST", "/api/work-items", Some(body)).await["id"].as_i64().unwrap()
    }

    async fn task(&self, item: i64, body: Value) -> Value {
        self.ok("POST", &format!("/api/work-items/{item}/tasks"), Some(body)).await
    }

    async fn sync(&self, since: i64) -> Value {
        self.ok("GET", &format!("/api/sync?since={since}"), None).await
    }
}

fn ids(v: &Value) -> Vec<i64> {
    let mut out: Vec<i64> = v.as_array().unwrap().iter().map(|x| x.as_i64().unwrap_or_else(|| x["id"].as_i64().unwrap())).collect();
    out.sort();
    out
}

// ------------------------------------------------------------------ sincronizzazione

#[tokio::test]
async fn sincronizzazione_iniziale_e_incrementale() {
    let a = app().await;
    let first = a.item(json!({ "title": "Primo", "status": "planned" })).await;

    let full = a.sync(0).await;
    assert_eq!(full["full"], true);
    assert_eq!(ids(&full["changes"]["work_items"]["upsert"]), vec![first]);
    let c1 = full["cursor"].as_i64().unwrap();
    assert!(c1 > 0);

    // Niente di nuovo: risposta incrementale vuota.
    let none = a.sync(c1).await;
    assert_eq!(none["full"], false);
    assert!(none["changes"]["work_items"]["upsert"].as_array().unwrap().is_empty());

    // Solo le righe cambiate dopo il cursore.
    let second = a.item(json!({ "title": "Secondo" })).await;
    a.ok("PATCH", &format!("/api/work-items/{first}"), Some(json!({ "title": "Primo (rinominato)" }))).await;
    let inc = a.sync(c1).await;
    assert_eq!(inc["full"], false);
    assert_eq!(ids(&inc["changes"]["work_items"]["upsert"]), vec![first, second]);
    let c2 = inc["cursor"].as_i64().unwrap();

    // Le cancellazioni arrivano come elenco di id.
    a.ok("DELETE", &format!("/api/work-items/{second}"), None).await;
    let del = a.sync(c2).await;
    assert_eq!(ids(&del["changes"]["work_items"]["delete"]), vec![second]);
    assert!(del["changes"]["work_items"]["upsert"].as_array().unwrap().is_empty());

    // Un cursore più avanti di quello del server (database ripristinato) forza la copia completa.
    assert_eq!(a.sync(c2 + 1000).await["full"], true);
}

#[tokio::test]
async fn eliminazione_di_un_lavoro_e_delle_sue_dipendenze() {
    let a = app().await;
    let p = a.ok("POST", "/api/projects", Some(json!({ "name": "Progetto prova" }))).await["id"].as_i64().unwrap();
    let x = a.item(json!({ "title": "Da cancellare", "project_id": p, "status": "planned" })).await;
    let y = a.item(json!({ "title": "Resta", "project_id": p, "status": "planned" })).await;
    let tx = a.task(x, json!({ "title": "Attività di X", "start_date": "2026-12-07", "duration_days": 2 })).await["id"].as_i64().unwrap();
    let ty = a.task(y, json!({ "title": "Segue X", "start_date": "2026-12-09", "duration_days": 1, "predecessor_id": tx })).await["id"]
        .as_i64()
        .unwrap();
    let c = a.ok("POST", &format!("/api/work-items/{x}/comments"), Some(json!({ "body": "commento" }))).await["id"].as_i64().unwrap();
    let me = a.ok("GET", "/api/auth/me", None).await["id"].as_i64().unwrap();
    let t = a.ok("POST", "/api/time-entries", Some(json!({ "work_item_id": x, "user_id": me, "date": "2026-12-03", "hours": 1.5 }))).await
        ["id"]
        .as_i64()
        .unwrap();
    let cur = a.sync(0).await["cursor"].as_i64().unwrap();

    a.ok("DELETE", &format!("/api/work-items/{x}"), None).await;
    let s = a.sync(cur).await;
    let ch = &s["changes"];
    assert_eq!(ids(&ch["work_items"]["delete"]), vec![x]);
    assert_eq!(ids(&ch["tasks"]["delete"]), vec![tx]);
    assert_eq!(ids(&ch["comments"]["delete"]), vec![c]);
    assert_eq!(ids(&ch["time_entries"]["delete"]), vec![t]);
    // L'attività che dipendeva da quella cancellata resta, senza predecessore.
    let ty_row = ch["tasks"]["upsert"].as_array().unwrap().iter().find(|r| r["id"] == ty).expect("attività aggiornata").clone();
    assert_eq!(ty_row["predecessor_id"], Value::Null);
}

// ------------------------------------------------------------------ idempotenza

#[tokio::test]
async fn reinvio_della_stessa_modifica() {
    let a = app().await;
    let body = json!({ "title": "Inviato due volte" });
    let (s1, v1) = send(&a.router, "POST", "/api/work-items", Some(&a.admin), Some(body.clone()), Some("chiave-1")).await;
    let (s2, v2) = send(&a.router, "POST", "/api/work-items", Some(&a.admin), Some(body), Some("chiave-1")).await;
    assert_eq!((s1, s2), (StatusCode::OK, StatusCode::OK));
    assert_eq!(v1["id"], v2["id"], "il reinvio restituisce lo stesso elemento");
    let all = a.ok("GET", "/api/work-items?scope=all", None).await;
    assert_eq!(all.as_array().unwrap().iter().filter(|i| i["title"] == "Inviato due volte").count(), 1);

    // Anche un rifiuto definitivo viene ripetuto uguale.
    let bad = json!({ "title": "Data impossibile", "start_date": "2026-02-30" });
    let (r1, e1) = send(&a.router, "POST", "/api/work-items", Some(&a.admin), Some(bad.clone()), Some("chiave-2")).await;
    let (r2, e2) = send(&a.router, "POST", "/api/work-items", Some(&a.admin), Some(bad), Some("chiave-2")).await;
    assert_eq!((r1, r2), (StatusCode::BAD_REQUEST, StatusCode::BAD_REQUEST));
    assert_eq!(e1, e2);
}

#[tokio::test]
async fn chiavi_di_modifica_separate_per_utente() {
    let a = app().await;
    let (member, token) = a.member("membro@prova.test").await;
    let (_, v1) = send(&a.router, "POST", "/api/work-items", Some(&a.admin), Some(json!({ "title": "Dell'admin" })), Some("stessa")).await;
    let (st, v2) = send(&a.router, "POST", "/api/work-items", Some(&token), Some(json!({ "title": "Del membro" })), Some("stessa")).await;
    assert_eq!(st, StatusCode::OK);
    assert_ne!(v1["id"], v2["id"], "la chiave di un altro utente non restituisce la sua risposta");
    assert_eq!(v2["title"], "Del membro");
    assert_eq!(v2["created_by"], member);
}

#[tokio::test]
async fn stessa_modifica_in_contemporanea() {
    let a = app().await;
    let body = json!({ "title": "In parallelo" });
    let calls = (0..8)
        .map(|_| {
            let (router, token, body) = (a.router.clone(), a.admin.clone(), body.clone());
            async move { send(&router, "POST", "/api/work-items", Some(&token), Some(body), Some("parallela")).await }
        })
        .collect();
    let results = futures_join(calls).await;
    for (st, v) in &results {
        assert!(*st == StatusCode::OK || *st == StatusCode::SERVICE_UNAVAILABLE, "{st} {v}");
    }
    assert!(results.iter().any(|(st, _)| *st == StatusCode::OK));
    let all = a.ok("GET", "/api/work-items?scope=all", None).await;
    assert_eq!(all.as_array().unwrap().iter().filter(|i| i["title"] == "In parallelo").count(), 1, "eseguita una volta sola");

    // Dopo la prima esecuzione ogni reinvio riceve la risposta registrata.
    let (st, v) = send(&a.router, "POST", "/api/work-items", Some(&a.admin), Some(body), Some("parallela")).await;
    assert_eq!(st, StatusCode::OK);
    let ok_id = results.iter().find(|(st, _)| *st == StatusCode::OK).unwrap().1["id"].clone();
    assert_eq!(v["id"], ok_id);
}

/// Esegue i futuri in parallelo su task separati.
async fn futures_join<F>(futs: Vec<F>) -> Vec<(StatusCode, Value)>
where
    F: std::future::Future<Output = (StatusCode, Value)> + Send + 'static,
{
    let handles: Vec<_> = futs.into_iter().map(tokio::spawn).collect();
    let mut out = Vec::new();
    for h in handles {
        out.push(h.await.unwrap());
    }
    out
}

#[tokio::test]
async fn modifiche_concorrenti_su_campi_diversi() {
    let a = app().await;
    let (_, token) = a.member("collega@prova.test").await;
    let id = a.item(json!({ "title": "Condiviso", "priority": "normal" })).await;
    a.ok("PATCH", &format!("/api/work-items/{id}"), Some(json!({ "title": "Titolo dell'admin" }))).await;
    let (st, _) = call(&a.router, "PATCH", &format!("/api/work-items/{id}"), Some(&token), Some(json!({ "priority": "high" }))).await;
    assert_eq!(st, StatusCode::OK);
    let w = a.ok("GET", &format!("/api/work-items/{id}"), None).await;
    assert_eq!(w["title"], "Titolo dell'admin", "la modifica del collega non cancella quella dell'admin");
    assert_eq!(w["priority"], "high");
}

// ------------------------------------------------------------------ validazione (stessi casi della copia locale)

const CASES: &str = include_str!("fixtures/validation.json");

#[tokio::test]
async fn validazione_di_date_ore_e_intervalli() {
    let cases: Value = serde_json::from_str(CASES).unwrap();
    let a = app().await;
    for d in cases["dates"]["valid"].as_array().unwrap() {
        let d = d.as_str().unwrap();
        assert!(easyflow_server::api::valid_date(d), "{d} dovrebbe essere valida");
        let (st, v) = a.req("POST", "/api/work-items", Some(json!({ "title": "data", "start_date": d }))).await;
        assert_eq!(st, StatusCode::OK, "{d}: {v}");
    }
    for d in cases["dates"]["invalid"].as_array().unwrap() {
        let d = d.as_str().unwrap();
        assert!(!easyflow_server::api::valid_date(d), "{d:?} non dovrebbe essere valida");
        let (st, _) = a.req("POST", "/api/work-items", Some(json!({ "title": "data", "due_date": d }))).await;
        assert_eq!(st, StatusCode::BAD_REQUEST, "{d:?}");
        let (st, _) = a.req("POST", "/api/time-entries", Some(json!({ "work_item_id": 1, "user_id": 1, "date": d, "hours": 1 }))).await;
        assert_eq!(st, StatusCode::BAD_REQUEST, "ore con data {d:?}");
    }
    for t in cases["times"]["valid"].as_array().unwrap() {
        let (input, norm) = (t[0].as_str().unwrap(), t[1].as_str().unwrap());
        assert_eq!(easyflow_server::api::parse_time(input).as_deref(), Some(norm));
        let w = a.ok("POST", "/api/work-items", Some(json!({ "title": "ora", "due_date": "2026-12-03", "due_time": input }))).await;
        assert_eq!(w["due_time"], norm);
    }
    for t in cases["times"]["invalid"].as_array().unwrap() {
        let t = t.as_str().unwrap();
        assert_eq!(easyflow_server::api::parse_time(t), None, "{t:?}");
        let (st, _) = a.req("POST", "/api/work-items", Some(json!({ "title": "ora", "due_date": "2026-12-03", "due_time": t }))).await;
        assert_eq!(st, StatusCode::BAD_REQUEST, "{t:?}");
    }
    for r in cases["ranges"]["valid"].as_array().unwrap() {
        let (st, v) = a.req("POST", "/api/work-items", Some(json!({ "title": "intervallo", "start_date": r[0], "due_date": r[1] }))).await;
        assert_eq!(st, StatusCode::OK, "{r}: {v}");
    }
    for r in cases["ranges"]["invalid"].as_array().unwrap() {
        let (st, _) = a.req("POST", "/api/work-items", Some(json!({ "title": "intervallo", "start_date": r[0], "due_date": r[1] }))).await;
        assert_eq!(st, StatusCode::BAD_REQUEST, "{r}");
        let (st, _) = a.req("POST", "/api/projects", Some(json!({ "name": "intervallo", "start_date": r[0], "end_date": r[1] }))).await;
        assert_eq!(st, StatusCode::BAD_REQUEST, "progetto {r}");
    }
}

// ------------------------------------------------------------------ Gantt e dipendenze

async fn start_of(a: &App, id: i64) -> String {
    let all = a.ok("GET", "/api/tasks", None).await;
    all.as_array().unwrap().iter().find(|t| t["id"] == id).unwrap()["start_date"].as_str().unwrap().to_string()
}

#[tokio::test]
async fn dipendenze_del_gantt() {
    let a = app().await;
    // Lavoro autonomo (senza progetto) con le sue attività: A → B → C, con due giorni di margine tra B e C.
    let w = a.item(json!({ "title": "Migrazione server", "status": "planned" })).await;
    let ta = a.task(w, json!({ "title": "A", "start_date": "2026-12-07", "duration_days": 3 })).await["id"].as_i64().unwrap();
    let tb = a.task(w, json!({ "title": "B", "start_date": "2026-12-10", "duration_days": 2, "predecessor_id": ta })).await["id"]
        .as_i64()
        .unwrap();
    let tc = a.task(w, json!({ "title": "C", "start_date": "2026-12-14", "duration_days": 1, "predecessor_id": tb })).await["id"]
        .as_i64()
        .unwrap();

    // Niente cicli, niente auto-dipendenze.
    let (st, v) = a.req("PATCH", &format!("/api/tasks/{ta}"), Some(json!({ "predecessor_id": tc }))).await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "ciclo A → B → C → A accettato: {v}");
    let (st, _) = a.req("PATCH", &format!("/api/tasks/{ta}"), Some(json!({ "predecessor_id": ta }))).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);

    // Il predecessore deve essere dello stesso lavoro (o dello stesso progetto).
    let other = a.item(json!({ "title": "Altro lavoro", "status": "planned" })).await;
    let (st, _) = a.req("POST", &format!("/api/work-items/{other}/tasks"), Some(json!({ "title": "Z", "predecessor_id": ta }))).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let (st, _) = a.req("POST", &format!("/api/work-items/{other}/tasks"), Some(json!({ "title": "Z", "predecessor_id": 999_999 }))).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);

    // A finisce due giorni dopo: B e C si spostano di due giorni, il margine resta.
    a.ok("PATCH", &format!("/api/tasks/{ta}"), Some(json!({ "duration_days": 5 }))).await;
    assert_eq!(start_of(&a, tb).await, "2026-12-12");
    assert_eq!(start_of(&a, tc).await, "2026-12-16");

    // A anticipa di sei giorni: anche le successive anticipano.
    a.ok("PATCH", &format!("/api/tasks/{ta}"), Some(json!({ "start_date": "2026-12-01" }))).await;
    assert_eq!(start_of(&a, tb).await, "2026-12-06");
    assert_eq!(start_of(&a, tc).await, "2026-12-10");

    // Un'attività completata non si sposta più (e non sposta le sue successive).
    a.ok("PATCH", &format!("/api/tasks/{tb}"), Some(json!({ "done": true }))).await;
    a.ok("PATCH", &format!("/api/tasks/{ta}"), Some(json!({ "start_date": "2026-12-03" }))).await;
    assert_eq!(start_of(&a, tb).await, "2026-12-06");
    assert_eq!(start_of(&a, tc).await, "2026-12-10");

    // Se lo spostamento farebbe iniziare il successivo prima della fine del predecessore, parte il giorno dopo.
    a.ok("PATCH", &format!("/api/tasks/{tb}"), Some(json!({ "done": false }))).await;
    a.ok("PATCH", &format!("/api/tasks/{tc}"), Some(json!({ "start_date": "2026-12-08" }))).await; // margine 0
    a.ok("PATCH", &format!("/api/tasks/{tb}"), Some(json!({ "duration_days": 4 }))).await; // B finisce il 9
    assert_eq!(start_of(&a, tc).await, "2026-12-10");
}

// ------------------------------------------------------------------ schermo in ufficio

#[tokio::test]
async fn lo_schermo_in_ufficio_legge_soltanto() {
    let a = app().await;
    let d = a.ok("POST", "/api/displays", Some(json!({ "name": "TV" }))).await;
    let key = d["token"].as_str().unwrap().to_string();
    let (st, v) = call(&a.router, "GET", "/api/sync?since=0", Some(&key), None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v["display"], true);
    let (st, _) = call(&a.router, "POST", "/api/work-items", Some(&key), Some(json!({ "title": "no" }))).await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    let (st, _) = call(&a.router, "GET", "/api/auth/me", Some(&key), None).await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    let (st, _) = call(&a.router, "GET", "/api/displays", Some(&key), None).await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    // Le chiavi degli schermi non compaiono tra quelle personali e si revocano.
    assert!(a.ok("GET", "/api/tokens", None).await.as_array().unwrap().is_empty());
    a.ok("DELETE", &format!("/api/displays/{}", d["id"]), None).await;
    let (st, _) = call(&a.router, "GET", "/api/sync?since=0", Some(&key), None).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn colore_delle_persone() {
    let a = app().await;
    let u = a.ok("POST", "/api/users", Some(json!({ "name": "Luca", "email": "luca@prova.test", "color": "teal" }))).await;
    assert_eq!(u["color"], "teal");
    let id = u["id"].as_i64().unwrap();
    let u = a.ok("PATCH", &format!("/api/users/{id}"), Some(json!({ "color": "orange" }))).await;
    assert_eq!(u["color"], "orange");
    let (st, _) = call(&a.router, "PATCH", &format!("/api/users/{id}"), Some(&a.admin), Some(json!({ "color": "#ff0000" }))).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    // Vuoto = automatico; arriva a tutti i dispositivi con la sincronizzazione.
    a.ok("PATCH", &format!("/api/users/{id}"), Some(json!({ "color": "" }))).await;
    let (_, v) = call(&a.router, "GET", "/api/sync?since=0", Some(&a.admin), None).await;
    let users = v["users"].as_array().expect("utenti nella sincronizzazione");
    assert!(users.iter().any(|x| x["id"] == id && x["color"] == ""));
}

// ------------------------------------------------------------------ host, riferimento esterno e allegati

#[tokio::test]
async fn host_e_riferimento_esterno() {
    let a = app().await;
    let w = a.ok("POST", "/api/work-items", Some(json!({ "title": "x", "host": "  srv-fs01, 10.0.1.12 ", "external_ref": "   " }))).await;
    assert_eq!(w["host"], "srv-fs01, 10.0.1.12");
    assert_eq!(w["external_ref"], Value::Null);
    let id = w["id"].as_i64().unwrap();
    let (st, _) = a.req("PATCH", &format!("/api/work-items/{id}"), Some(json!({ "external_ref": "x".repeat(201) }))).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let (st, _) = a.req("PATCH", &format!("/api/work-items/{id}"), Some(json!({ "external_ref": "è".repeat(200) }))).await;
    assert_eq!(st, StatusCode::OK, "200 caratteri (non byte) sono ammessi");
    // Il campo arriva anche con la sincronizzazione.
    let s = a.sync(0).await;
    assert_eq!(s["changes"]["work_items"]["upsert"][0]["host"], "srv-fs01, 10.0.1.12");
}

async fn raw(
    a: &App,
    method: &str,
    path: &str,
    token: &str,
    headers: &[(&str, &str)],
    body: Vec<u8>,
) -> (StatusCode, axum::http::HeaderMap, Vec<u8>) {
    let mut req = Request::builder().method(method).uri(path).header("Authorization", format!("Bearer {token}"));
    for (k, v) in headers {
        req = req.header(*k, *v);
    }
    let res = a.router.clone().oneshot(req.body(Body::from(body)).unwrap()).await.unwrap();
    let (st, h) = (res.status(), res.headers().clone());
    (st, h, axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap().to_vec())
}

#[tokio::test]
async fn allegati_caricamento_scaricamento_ed_eliminazione() {
    let a = app().await;
    let item = a.item(json!({ "title": "Con allegati" })).await;
    let up = format!("/api/work-items/{item}/attachments");

    // Nome con percorso e caratteri speciali: resta solo il nome, leggibile.
    let (st, _, body) = raw(
        &a,
        "POST",
        &up,
        &a.admin,
        &[("Content-Type", "text/plain"), ("X-File-Name", "..%2F..%2Fsmb%20log%20%C3%A8.txt")],
        b"riga di log".to_vec(),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{}", String::from_utf8_lossy(&body));
    let log: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(log["name"], "smb log è.txt");
    assert_eq!(log["size"], 11);

    // Un HTML caricato non viene mai mostrato come pagina: si scarica come file generico.
    let (_, _, body) =
        raw(&a, "POST", &up, &a.admin, &[("Content-Type", "text/html"), ("X-File-Name", "pagina.html")], b"<script>x</script>".to_vec())
            .await;
    let html: Value = serde_json::from_slice(&body).unwrap();
    let (st, h, data) = raw(&a, "GET", &format!("/api/attachments/{}", html["id"]), &a.admin, &[], vec![]).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(data, b"<script>x</script>");
    assert_eq!(h["content-type"], "application/octet-stream");
    assert!(h["content-disposition"].to_str().unwrap().starts_with("attachment"));
    assert_eq!(h["x-content-type-options"], "nosniff");

    let (st, h, data) = raw(&a, "GET", &format!("/api/attachments/{}", log["id"]), &a.admin, &[], vec![]).await;
    assert_eq!((st, data.as_slice()), (StatusCode::OK, &b"riga di log"[..]));
    assert!(h["content-disposition"].to_str().unwrap().starts_with("inline"));

    let list = a.ok("GET", &up, None).await;
    assert_eq!(list.as_array().unwrap().len(), 2);

    // File vuoto rifiutato; un membro non elimina gli allegati degli altri.
    let (st, _, _) = raw(&a, "POST", &up, &a.admin, &[("X-File-Name", "vuoto.txt")], vec![]).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let (_, member) = a.member("membro@prova.test").await;
    let (st, _) = call(&a.router, "DELETE", &format!("/api/attachments/{}", log["id"]), Some(&member), None).await;
    assert_eq!(st, StatusCode::FORBIDDEN);

    a.ok("DELETE", &format!("/api/attachments/{}", log["id"]), None).await;
    assert_eq!(a.ok("GET", &up, None).await.as_array().unwrap().len(), 1);
    let files = || std::fs::read_dir(&a.files_dir).map(|d| d.count()).unwrap_or(0);
    assert_eq!(files(), 1, "il file eliminato non resta sul disco");

    // Eliminando il lavoro spariscono anche i suoi file.
    a.ok("DELETE", &format!("/api/work-items/{item}"), None).await;
    assert_eq!(files(), 0);
}

// ------------------------------------------------------------------ lavori ricorrenti

const RECURRENCE: &str = include_str!("fixtures/recurrence.json");

#[test]
fn ricorrenza_casi_comuni() {
    use easyflow_server::recurrence::{describe, next_date, normalize, Recurrence};
    let cases: Value = serde_json::from_str(RECURRENCE).unwrap();
    for c in cases["next"].as_array().unwrap() {
        let r: Recurrence = serde_json::from_value(c["rule"].clone()).unwrap();
        let got = next_date(c["anchor"].as_str().unwrap(), &r, c["today"].as_str().unwrap());
        assert_eq!(got.as_deref(), c["next"].as_str(), "{c}");
    }
    for c in cases["normalize"]["valid"].as_array().unwrap() {
        let r: Recurrence = serde_json::from_value(c["rule"].clone()).unwrap();
        let out = normalize(Some(r), c["anchor"].as_str()).unwrap_or_else(|_| panic!("{c}"));
        assert_eq!(serde_json::to_value(out).unwrap(), c["out"], "{c}");
    }
    for c in cases["normalize"]["invalid"].as_array().unwrap() {
        let r: Recurrence = serde_json::from_value(c["rule"].clone()).unwrap();
        assert!(normalize(Some(r), c["anchor"].as_str()).is_err(), "{c}");
    }
    for c in cases["describe"].as_array().unwrap() {
        let r: Recurrence = serde_json::from_value(c["rule"].clone()).unwrap();
        assert_eq!(describe(&r, c["month"].as_u64().map(|m| m as u32)), c["text"].as_str().unwrap(), "{c}");
    }
}

fn next_of(items: &Value, id: i64) -> Vec<Value> {
    items.as_array().unwrap().iter().filter(|w| w["recurrence_prev_id"] == id).cloned().collect()
}

#[tokio::test]
async fn ricorrenza_crea_la_prossima_occorrenza() {
    let a = app().await;
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let rule = json!({ "freq": "weekly", "weekdays": [1] });
    let w = a
        .ok(
            "POST",
            "/api/work-items",
            Some(json!({ "title": "Controllo backup", "owner_id": 1, "status": "planned", "start_date": "2026-12-07",
                "due_date": "2026-12-07", "start_time": "09:00", "due_time": "10:00", "tags": ["backup"], "recurrence": rule })),
        )
        .await;
    let id = w["id"].as_i64().unwrap();
    assert_eq!(w["recurrence"]["weekdays"], json!([1]));
    assert_eq!(w["recurrence_prev_id"], Value::Null);
    let t1 = a
        .ok(
            "POST",
            &format!("/api/work-items/{id}/tasks"),
            Some(json!({ "title": "Verifica job", "start_date": "2026-12-07", "duration_days": 1 })),
        )
        .await;
    a.ok(
        "POST",
        &format!("/api/work-items/{id}/tasks"),
        Some(json!({ "title": "Prova di ripristino", "start_date": "2026-12-08", "predecessor_id": t1["id"] })),
    )
    .await;
    a.ok("PATCH", &format!("/api/tasks/{}", t1["id"]), Some(json!({ "done": true }))).await;

    // Senza chiusura nessuna copia.
    a.ok("PATCH", &format!("/api/work-items/{id}"), Some(json!({ "title": "Controllo backup NAS" }))).await;
    assert!(next_of(&a.ok("GET", "/api/work-items", None).await, id).is_empty());

    a.ok("PATCH", &format!("/api/work-items/{id}"), Some(json!({ "status": "done" }))).await;
    let next = next_of(&a.ok("GET", "/api/work-items", None).await, id);
    assert_eq!(next.len(), 1, "una sola prossima occorrenza");
    let n = &next[0];
    let r: easyflow_server::recurrence::Recurrence = serde_json::from_value(w["recurrence"].clone()).unwrap();
    let expected = easyflow_server::recurrence::next_date("2026-12-07", &r, &today).unwrap();
    assert_eq!(n["due_date"], expected);
    assert_eq!(n["start_date"], expected);
    assert_eq!((n["start_time"].as_str(), n["due_time"].as_str()), (Some("09:00"), Some("10:00")));
    assert_eq!((n["title"].as_str(), n["status"].as_str()), (Some("Controllo backup NAS"), Some("planned")));
    assert_eq!(n["recurrence"], w["recurrence"]);
    assert_eq!(n["tags"], json!(["backup"]));
    let detail = a.ok("GET", &format!("/api/work-items/{}", n["id"]), None).await;
    let tasks = detail["tasks"].as_array().unwrap();
    assert_eq!(tasks.len(), 2);
    assert!(tasks.iter().all(|t| t["done"] == false));
    assert_eq!(tasks[1]["predecessor_id"], tasks[0]["id"], "dipendenza ricollegata alla copia");

    // Riaprire e richiudere non crea un'altra occorrenza; annullare la nuova crea la successiva.
    a.ok("PATCH", &format!("/api/work-items/{id}"), Some(json!({ "status": "in_progress" }))).await;
    a.ok("PATCH", &format!("/api/work-items/{id}"), Some(json!({ "status": "done" }))).await;
    assert_eq!(next_of(&a.ok("GET", "/api/work-items?scope=all", None).await, id).len(), 1);
    let nid = n["id"].as_i64().unwrap();
    a.ok("PATCH", &format!("/api/work-items/{nid}"), Some(json!({ "status": "cancelled" }))).await;
    assert_eq!(next_of(&a.ok("GET", "/api/work-items", None).await, nid).len(), 1);

    // Serie finita: nessuna copia dopo la data di fine.
    let last = a
        .ok(
            "POST",
            "/api/work-items",
            Some(json!({ "title": "Ultima", "due_date": today, "recurrence": { "freq": "daily", "until": today } })),
        )
        .await;
    a.ok("PATCH", &format!("/api/work-items/{}", last["id"]), Some(json!({ "status": "done" }))).await;
    assert!(next_of(&a.ok("GET", "/api/work-items?scope=all", None).await, last["id"].as_i64().unwrap()).is_empty());

    // Regole non valide.
    let (st, v) = a.req("POST", "/api/work-items", Some(json!({ "title": "Senza data", "recurrence": { "freq": "daily" } }))).await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "{v}");
    let (st, _) =
        a.req("PATCH", &format!("/api/work-items/{nid}"), Some(json!({ "recurrence": { "freq": "weekly", "weekdays": [9] } }))).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    // Togliere la ripetizione.
    let off = a.ok("PATCH", &format!("/api/work-items/{nid}"), Some(json!({ "recurrence": null }))).await;
    assert_eq!(off["recurrence"], Value::Null);
}

#[tokio::test]
async fn configurazione_degli_schermi_solo_per_amministratori() {
    let a = app().await;
    let cfg = json!({ "message": "Manutenzione stasera", "pages": [{ "key": "oggi", "on": true, "seconds": 20 }] }).to_string();
    a.ok("PUT", "/api/settings", Some(json!({ "display_config": cfg }))).await;
    // Arriva a tutti i dispositivi, schermi compresi, con la sincronizzazione.
    let d = a.ok("POST", "/api/displays", Some(json!({ "name": "TV" }))).await;
    let (_, s) = call(&a.router, "GET", "/api/sync?since=0", d["token"].as_str(), None).await;
    assert_eq!(s["settings"]["display_config"], cfg);

    for bad in ["[]".to_string(), "{rotto".to_string(), json!({ "message": "x".repeat(8000) }).to_string()] {
        let (st, _) = a.req("PUT", "/api/settings", Some(json!({ "display_config": bad }))).await;
        assert_eq!(st, StatusCode::BAD_REQUEST);
    }
    let (_, member) = a.member("membro@prova.test").await;
    let (st, _) = call(&a.router, "PUT", "/api/settings", Some(&member), Some(json!({ "display_config": "{}" }))).await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    // Lo schermo stesso non può cambiarla (sola lettura).
    let (st, _) = call(&a.router, "PUT", "/api/settings", d["token"].as_str(), Some(json!({ "display_config": "{}" }))).await;
    assert_eq!(st, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn impostazioni_e_ricarica_del_singolo_schermo() {
    let a = app().await;
    let tv1 = a.ok("POST", "/api/displays", Some(json!({ "name": "Open space" }))).await;
    let tv2 = a.ok("POST", "/api/displays", Some(json!({ "name": "Sala server" }))).await;
    let (k1, k2) = (tv1["token"].as_str().unwrap().to_string(), tv2["token"].as_str().unwrap().to_string());
    let screen = |k: String| {
        let r = a.router.clone();
        async move { call(&r, "GET", "/api/sync?since=0", Some(&k), None).await.1["display_screen"].clone() }
    };

    // All'inizio entrambi usano la configurazione predefinita.
    assert_eq!(screen(k1.clone()).await["config"], Value::Null);

    let own = json!({ "pages": [{ "key": "oggi", "on": true, "seconds": 15 }], "look": { "theme": "light" } }).to_string();
    a.ok("PUT", &format!("/api/displays/{}/config", tv2["id"]), Some(json!({ "config": own }))).await;
    assert_eq!(screen(k2.clone()).await["config"], own, "lo schermo riceve la sua configurazione");
    assert_eq!(screen(k1.clone()).await["config"], Value::Null, "gli altri schermi no");
    let list = a.ok("GET", "/api/displays", None).await;
    assert!(list.as_array().unwrap().iter().any(|d| d["display_config"] == own));

    // Ricarica di un solo schermo.
    let before = screen(k2.clone()).await["reload"].as_i64().unwrap();
    a.ok("POST", &format!("/api/displays/{}/reload", tv2["id"]), None).await;
    assert_eq!(screen(k2.clone()).await["reload"].as_i64().unwrap(), before + 1);
    assert_eq!(screen(k1.clone()).await["reload"], 0);

    // Configurazione non valida rifiutata; null torna alla predefinita.
    let (st, _) = a.req("PUT", &format!("/api/displays/{}/config", tv2["id"]), Some(json!({ "config": "[1]" }))).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    a.ok("PUT", &format!("/api/displays/{}/config", tv2["id"]), Some(json!({ "config": null }))).await;
    assert_eq!(screen(k2.clone()).await["config"], Value::Null);

    // Solo gli amministratori, e mai con la chiave di uno schermo.
    let (_, member) = a.member("membro@prova.test").await;
    let (st, _) = call(&a.router, "POST", &format!("/api/displays/{}/reload", tv1["id"]), Some(&member), None).await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    let (st, _) = call(&a.router, "PUT", &format!("/api/displays/{}/config", tv1["id"]), Some(&k1), Some(json!({ "config": null }))).await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    // Un utente normale non riceve impostazioni di schermo.
    assert_eq!(a.sync(0).await["display_screen"], Value::Null);
}

// ------------------------------------------------------------------ Claude (MCP)

impl App {
    /// Chiama uno strumento MCP come farebbe Claude e restituisce il risultato (il testo JSON già letto).
    async fn tool(&self, name: &str, args: Value) -> Result<Value, String> {
        let msg = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": name, "arguments": args } });
        let (st, v) = call(&self.router, "POST", "/mcp", Some(&self.admin), Some(msg)).await;
        assert_eq!(st, StatusCode::OK, "{name}: {v}");
        let text = v["result"]["content"][0]["text"].as_str().unwrap_or_default().to_string();
        if v["result"]["isError"] == json!(true) {
            return Err(text);
        }
        Ok(serde_json::from_str(&text).unwrap_or(Value::String(text)))
    }
}

#[tokio::test]
async fn strumenti_di_claude_per_clienti_ore_e_progetti() {
    let a = app().await;
    let talenti = a.ok("POST", "/api/customers", Some(json!({ "name": "Talenti Srl" }))).await["id"].as_i64().unwrap();
    a.ok("POST", "/api/customers", Some(json!({ "name": "Studio Rossi" }))).await;

    // Elenco tools e prompt.
    let (_, list) =
        call(&a.router, "POST", "/mcp", Some(&a.admin), Some(json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }))).await;
    let names: Vec<&str> = list["result"]["tools"].as_array().unwrap().iter().filter_map(|t| t["name"].as_str()).collect();
    for n in
        ["panoramica", "agenda", "riepilogo_cliente", "ore_per_cliente", "carico_team", "crea_lavori", "aggiorna_lavori", "modifica_ore"]
    {
        assert!(names.contains(&n), "manca {n}");
    }
    let (_, pl) =
        call(&a.router, "POST", "/mcp", Some(&a.admin), Some(json!({ "jsonrpc": "2.0", "id": 2, "method": "prompts/list" }))).await;
    assert!(pl["result"]["prompts"].as_array().unwrap().len() >= 5);
    let get = json!({ "jsonrpc": "2.0", "id": 3, "method": "prompts/get", "params": { "name": "rapporto_cliente", "arguments": { "cliente": "Talenti" } } });
    let (_, pg) = call(&a.router, "POST", "/mcp", Some(&a.admin), Some(get)).await;
    assert!(pg["result"]["messages"][0]["content"]["text"].as_str().unwrap().contains("Talenti"));
    let bad = json!({ "jsonrpc": "2.0", "id": 4, "method": "prompts/get", "params": { "name": "rapporto_cliente" } });
    let (_, pe) = call(&a.router, "POST", "/mcp", Some(&a.admin), Some(bad)).await;
    assert!(pe["error"].is_object(), "argomento obbligatorio mancante");

    // Più lavori in una volta, con «Cliente: testo» e cliente per nome; gli errori riga per riga.
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let r = a
        .tool(
            "crea_lavori",
            json!({ "lavori": [
                { "titolo": "talenti: cambio telefono interno 200", "scadenza": today },
                { "titolo": "Backup NAS", "cliente": "rossi", "responsabile": "Admin" },
                { "titolo": "Data sbagliata", "scadenza": "2026-02-30" },
            ] }),
        )
        .await
        .unwrap();
    assert_eq!(r["creati"], 2, "{r}");
    assert_eq!(r["lavori"][0]["titolo"], "Cambio telefono interno 200");
    assert_eq!(r["lavori"][0]["cliente"], "Talenti Srl");
    assert_eq!(r["lavori"][1]["cliente"], "Studio Rossi");
    assert_eq!(r["lavori"][1]["responsabile"], "Admin Prova");
    assert_eq!(r["errori"][0]["riga"], 3);
    let id1: i64 = r["lavori"][0]["codice"].as_str().unwrap()[3..].parse().unwrap();
    let id2: i64 = r["lavori"][1]["codice"].as_str().unwrap()[3..].parse().unwrap();

    // Cliente ambiguo o inesistente: errore chiaro.
    assert!(a.tool("crea_lavoro", json!({ "titolo": "x", "cliente": "Nessuno" })).await.unwrap_err().contains("Nessun cliente"));

    // Panoramica e ricerca delle piccole cose senza progetto.
    let p = a.tool("panoramica", json!({})).await.unwrap();
    assert_eq!(p["scadono_oggi"]["totale"], 1, "{p}");
    assert_eq!(p["senza_responsabile"]["totale"], 1);
    let s = a.tool("cerca_lavori", json!({ "cliente": "Talenti", "senza_progetto": true })).await.unwrap();
    assert_eq!(s["trovati"], 1);
    assert_eq!(a.tool("cerca_lavori", json!({ "fermi_da_giorni": 3 })).await.unwrap()["trovati"], 0);

    // Ore, riepilogo del cliente, ore per cliente e correzione.
    a.tool("registra_ore", json!({ "lavoro_id": id1, "ore": 1.5, "nota": "Sostituito apparecchio" })).await.unwrap();
    a.tool("registra_ore", json!({ "lavoro_id": id2, "ore": 2 })).await.unwrap();
    let c = a.tool("riepilogo_cliente", json!({ "cliente": "talenti" })).await.unwrap();
    assert_eq!(c["cliente"]["id"], talenti);
    assert_eq!(c["ore"]["totale"], 1.5);
    assert_eq!(c["aperti"]["totale"], 1);
    let entry = c["ore"]["dettaglio"][0]["id"].as_i64().unwrap();
    let o = a.tool("ore_per_cliente", json!({})).await.unwrap();
    assert_eq!(o["totale_ore"], 3.5);
    assert_eq!(o["clienti"][0]["cliente"], "Studio Rossi");
    a.tool("modifica_ore", json!({ "id": entry, "ore": 0.5 })).await.unwrap();
    assert_eq!(a.tool("riepilogo_cliente", json!({ "cliente_id": talenti })).await.unwrap()["ore"]["totale"], 0.5);
    a.tool("modifica_ore", json!({ "id": entry, "elimina": true })).await.unwrap();
    assert_eq!(a.tool("ore_per_cliente", json!({})).await.unwrap()["totale_ore"], 2.0);

    // Più lavori aggiornati insieme: chiusi, e il riepilogo li conta come completati.
    let u = a.tool("aggiorna_lavori", json!({ "ids": [id1, id2, 9999], "stato": "done" })).await.unwrap();
    assert_eq!(u["aggiornati"], 2);
    assert_eq!(u["errori"][0]["lavoro"], "EF-9999");
    assert_eq!(a.tool("riepilogo_cliente", json!({ "cliente": "Talenti" })).await.unwrap()["completati_nel_periodo"]["totale"], 1);

    // Progetto con traguardo, lavoro e attività in dipendenza; dettaglio con avanzamento.
    let pr = a.tool("crea_progetto", json!({ "nome": "Nuovo server", "cliente": "Talenti", "fine": today })).await.unwrap();
    let pid = pr["progetto_creato"]["id"].as_i64().unwrap();
    assert_eq!(pr["progetto_creato"]["cliente"], "Talenti Srl");
    a.tool("aggiungi_traguardo", json!({ "progetto_id": pid, "titolo": "Consegna", "data": today })).await.unwrap();
    let w = a.tool("crea_lavoro", json!({ "titolo": "Installazione", "progetto_id": pid })).await.unwrap();
    let wid = w["creato"]["id"].as_i64().unwrap();
    let t1 =
        a.tool("aggiungi_attivita", json!({ "lavoro_id": wid, "titolo": "Montaggio", "inizio": today, "durata_giorni": 2 })).await.unwrap();
    let t1 = t1["attivita_creata"]["id"].as_i64().unwrap();
    let t2 = a.tool("aggiungi_attivita", json!({ "lavoro_id": wid, "titolo": "Configurazione", "dopo_attivita_id": t1 })).await.unwrap();
    let t2 = t2["attivita_creata"]["id"].as_i64().unwrap();
    a.tool("aggiorna_attivita", json!({ "id": t1, "fatta": true })).await.unwrap();
    let d = a.tool("dettaglio_progetto", json!({ "id": pid })).await.unwrap();
    assert_eq!(d["avanzamento_percento"], 50, "{d}");
    assert_eq!(d["traguardi"][0]["titolo"], "Consegna");
    assert_eq!(d["scadenza"], "oggi");
    a.tool("aggiorna_attivita", json!({ "id": t2, "elimina": true })).await.unwrap();
    assert_eq!(a.tool("dettaglio_progetto", json!({ "id": pid })).await.unwrap()["avanzamento_percento"], 100);
    let up = a.tool("aggiorna_progetto", json!({ "id": pid, "stato": "active" })).await.unwrap();
    assert_eq!(up["progetto"]["stato"], "Attivo");

    // Agenda e carico del team.
    let ag = a.tool("agenda", json!({})).await.unwrap();
    assert!(!ag["attivita_del_gantt_in_corso"].as_array().unwrap().is_empty() || ag["giorni"].is_array());
    let load = a.tool("carico_team", json!({})).await.unwrap();
    assert_eq!(load["persone"][0]["persona"], "Admin Prova");
    assert!(a.tool("agenda", json!({ "dal": "2026-05-10", "al": "2026-05-01" })).await.is_err());

    // Anagrafica del cliente.
    let cu = a.tool("aggiorna_cliente", json!({ "cliente": "Talenti", "referente": "Mario" })).await.unwrap();
    assert_eq!(cu["cliente"]["referente"], "Mario");
}

#[tokio::test]
async fn le_chiavi_iniziano_con_efk() {
    let a = app().await;
    let k = a.ok("POST", "/api/tokens", Some(json!({ "name": "nuova" }))).await;
    let key = k["token"].as_str().unwrap().to_string();
    assert!(key.starts_with("efk_"), "{key}");
    let (st, _) = call(&a.router, "GET", "/api/auth/me", Some(&key), None).await;
    assert_eq!(st, StatusCode::OK);
    let (st, _) = call(&a.router, "GET", "/api/auth/me", Some(&key.replacen("efk_", "xxk_", 1)), None).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn scarica_app_windows_rimanda_all_ultima_release() {
    let a = app().await;
    let req = Request::builder().method("GET").uri("/scarica/windows").body(Body::empty()).unwrap();
    let res = a.router.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::TEMPORARY_REDIRECT);
    assert_eq!(res.headers()["location"], easyflow_server::DESKTOP_DOWNLOAD_URL);
    assert_eq!(res.headers()["cache-control"], "no-store");
}

// ------------------------------------------------------------------ la mia giornata

#[tokio::test]
async fn la_mia_giornata_e_personale_e_si_sincronizza() {
    let a = app().await;
    let w = a.item(json!({ "title": "Da fare oggi" })).await;
    let c0 = a.sync(0).await["cursor"].as_i64().unwrap();

    let e = a.ok("PUT", &format!("/api/my-day/{w}"), Some(json!({ "day": "2026-12-05" }))).await;
    assert_eq!(e, json!({ "work_item_id": w, "day": "2026-12-05" }));
    // Il cursore avanza (gli altri dispositivi ricevono la novità) e la sincronizzazione porta l'elenco.
    let s = a.sync(c0).await;
    assert!(s["cursor"].as_i64().unwrap() > c0);
    assert_eq!(s["my_day"], json!([{ "work_item_id": w, "day": "2026-12-05" }]));

    // Data non valida o lavoro inesistente: rifiutati.
    assert_eq!(a.req("PUT", &format!("/api/my-day/{w}"), Some(json!({ "day": "domani" }))).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(a.req("PUT", "/api/my-day/99999", Some(json!({ "day": "2026-12-05" }))).await.0, StatusCode::NOT_FOUND);

    // Un'altra persona ha la sua giornata, vuota.
    let (_, member) = a.member("giornata@prova.test").await;
    let (st, v) = call(&a.router, "GET", "/api/my-day", Some(&member), None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v, json!([]));

    // Riaggiungere aggiorna il giorno; togliere e cancellare il lavoro svuotano l'elenco.
    a.ok("PUT", &format!("/api/my-day/{w}"), Some(json!({ "day": "2026-12-06" }))).await;
    assert_eq!(a.ok("GET", "/api/my-day", None).await[0]["day"], "2026-12-06");
    a.ok("DELETE", &format!("/api/my-day/{w}"), None).await;
    assert_eq!(a.ok("GET", "/api/my-day", None).await, json!([]));
    a.ok("PUT", &format!("/api/my-day/{w}"), Some(json!({ "day": "2026-12-06" }))).await;
    a.ok("DELETE", &format!("/api/work-items/{w}"), None).await;
    assert_eq!(a.ok("GET", "/api/my-day", None).await, json!([]));
}

// ------------------------------------------------------------------ viste salvate

#[tokio::test]
async fn le_viste_salvate_sono_personali_e_si_sincronizzano() {
    let a = app().await;
    assert_eq!(a.ok("GET", "/api/views", None).await, json!([]));
    let c0 = a.sync(0).await["cursor"].as_i64().unwrap();

    let list = json!([{ "name": " Rete – urgenti ", "qs": "priorita=urgent&categoria=rete" }, { "name": "Miei", "qs": "responsabile=1" }]);
    let v = a.ok("PUT", "/api/views", Some(list)).await;
    // Spazi tolti, ordine mantenuto.
    assert_eq!(v[0]["name"], "Rete – urgenti");
    let s = a.sync(c0).await;
    assert!(s["cursor"].as_i64().unwrap() > c0);
    assert_eq!(s["saved_views"].as_array().unwrap().len(), 2);
    assert_eq!(s["saved_views"][1]["name"], "Miei");

    // Nome vuoto o doppione: rifiutati, e l'elenco resta com'era.
    assert_eq!(a.req("PUT", "/api/views", Some(json!([{ "name": "  ", "qs": "" }]))).await.0, StatusCode::BAD_REQUEST);
    let dup = json!([{ "name": "Miei", "qs": "" }, { "name": "miei", "qs": "x=1" }]);
    assert_eq!(a.req("PUT", "/api/views", Some(dup)).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(a.ok("GET", "/api/views", None).await.as_array().unwrap().len(), 2);

    // Un'altra persona ha le sue viste, vuote.
    let (_, member) = a.member("viste@prova.test").await;
    let (st, v) = call(&a.router, "GET", "/api/views", Some(&member), None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v, json!([]));

    // Elenco vuoto: tutte eliminate.
    a.ok("PUT", "/api/views", Some(json!([]))).await;
    assert_eq!(a.ok("GET", "/api/views", None).await, json!([]));
}

#[tokio::test]
async fn menzioni_nei_commenti_e_iscrizioni_push() {
    let a = app().await;
    let (mid, member) = a.member("menzioni@prova.test").await;
    let id = a.item(json!({ "title": "Firewall" })).await;
    a.ok(
        "POST",
        &format!("/api/work-items/{id}/comments"),
        Some(json!({ "body": "@Membro Prova puoi guardare? (scritto a membro@ditta.it)" })),
    )
    .await;
    let act = a.ok("GET", &format!("/api/activity?work_item_id={id}"), None).await;
    let mentions: Vec<&Value> = act.as_array().unwrap().iter().filter(|x| x["action"] == "mentioned").collect();
    assert_eq!(mentions.len(), 1);
    assert_eq!(mentions[0]["detail"], mid.to_string());

    // Chiave pubblica del server: sempre la stessa.
    let k1 = a.ok("GET", "/api/push/key", None).await["key"].clone();
    assert_eq!(a.ok("GET", "/api/push/key", None).await["key"], k1);
    // Iscrizione: solo verso i servizi push dei browser e con chiavi valide.
    let bad = json!({ "endpoint": "https://127.0.0.1/x", "keys": { "p256dh": "AA", "auth": "AA" } });
    assert_eq!(call(&a.router, "POST", "/api/push/subscriptions", Some(&member), Some(bad)).await.0, StatusCode::BAD_REQUEST);
    let key = "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4";
    let sub =
        json!({ "endpoint": "https://fcm.googleapis.com/fcm/send/prova", "keys": { "p256dh": key, "auth": "BTBZMqHH6r4Tts7J_aSIgg" } });
    let (st, _) = call(&a.router, "POST", "/api/push/subscriptions", Some(&member), Some(sub.clone())).await;
    assert_eq!(st, StatusCode::OK);
    let (st, _) = call(&a.router, "POST", "/api/push/unsubscribe", Some(&member), Some(sub)).await;
    assert_eq!(st, StatusCode::OK);
}

// ------------------------------------------------------------------ Zammad finto

mod finto_zammad {
    use std::sync::{Arc, Mutex};

    use axum::{
        extract::{Path, Query, State},
        http::{HeaderMap, StatusCode},
        routing::{get, post},
        Json, Router,
    };
    use serde_json::{json, Value};

    pub const TOKEN: &str = "tok-agente-uno-0123456789";
    pub const TOKEN2: &str = "tok-agente-due-0123456789";

    #[derive(Default)]
    pub struct Dati {
        pub tickets: Vec<Value>,
        pub articles: Vec<Value>,
        pub clock: i64,
    }

    pub type S = Arc<Mutex<Dati>>;

    fn who(h: &HeaderMap) -> Option<(i64, &'static str)> {
        match h.get("authorization").and_then(|v| v.to_str().ok()) {
            Some(v) if v == format!("Token token={TOKEN}") => Some((1, "Agente Uno")),
            Some(v) if v == format!("Token token={TOKEN2}") => Some((2, "Agente Due")),
            _ => None,
        }
    }

    fn org_name(id: i64) -> &'static str {
        match id {
            9 => "Talenti S.r.l.",
            10 => "Ternana Soccorso ODV",
            _ => "",
        }
    }

    fn expanded(t: &Value) -> Value {
        let mut t = t.clone();
        t["organization"] = json!(org_name(t["organization_id"].as_i64().unwrap_or(0)));
        t["updated_at"] = json!(format!("2026-12-09T10:00:{:02}Z", t["clock"].as_i64().unwrap_or(0)));
        t
    }

    pub fn touch(d: &mut Dati, ticket: i64) {
        d.clock += 1;
        let c = d.clock;
        if let Some(t) = d.tickets.iter_mut().find(|t| t["id"] == ticket) {
            t["clock"] = json!(c);
        }
    }

    pub fn add_article(d: &mut Dati, ticket: i64, from: &str, body: &str, html: bool, by: i64, internal: bool) -> i64 {
        let id = 1000 + d.articles.len() as i64;
        d.articles.push(json!({ "id": id, "ticket_id": ticket, "from": from, "body": body,
            "content_type": if html { "text/html" } else { "text/plain" }, "internal": internal, "created_by_id": by }));
        touch(d, ticket);
        id
    }

    pub async fn start() -> (String, S) {
        let s: S = Arc::new(Mutex::new(Dati::default()));
        {
            let mut d = s.lock().unwrap();
            d.tickets.push(json!({ "id": 501, "number": "31045", "title": "Stampante ferma", "state": "open", "priority": "3 high", "organization_id": 9, "customer_id": 70 }));
            d.tickets.push(json!({ "id": 502, "number": "31046", "title": "Cordless officina", "state": "open", "priority": "2 normal", "organization_id": 10, "customer_id": 71 }));
            d.tickets.push(json!({ "id": 503, "number": "31047", "title": "Backup notturno", "state": "new", "priority": "2 normal", "organization_id": 9, "customer_id": 70 }));
            add_article(&mut d, 501, "Mario Rossi <mario@talenti.test>", "<p>La stampante &egrave; ferma</p>", true, 70, false);
            add_article(&mut d, 502, "Luca Bianchi <luca@ternana.test>", "Il cordless cade", false, 71, false);
            add_article(&mut d, 503, "Mario Rossi <mario@talenti.test>", "Backup fallito", false, 70, false);
        }
        let app = Router::new()
            .route("/api/v1/users/me", get(me))
            .route("/api/v1/users/{id}", get(user))
            .route("/api/v1/organizations/{id}", get(org))
            .route("/api/v1/tickets/search", get(search))
            .route("/api/v1/tickets", post(create_ticket))
            .route("/api/v1/tickets/{id}", get(ticket).put(update_ticket))
            .route("/api/v1/ticket_articles/by_ticket/{id}", get(articles))
            .route("/api/v1/ticket_articles", post(create_article))
            .with_state(s.clone());
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = l.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
        (format!("http://127.0.0.1:{}", addr.port()), s)
    }

    type R = Result<Json<Value>, StatusCode>;

    async fn me(h: HeaderMap) -> R {
        let (id, name) = who(&h).ok_or(StatusCode::UNAUTHORIZED)?;
        let (f, l) = name.split_once(' ').unwrap();
        Ok(Json(json!({ "id": id, "firstname": f, "lastname": l })))
    }

    async fn user(h: HeaderMap, Path(id): Path<i64>) -> R {
        who(&h).ok_or(StatusCode::UNAUTHORIZED)?;
        Ok(Json(
            json!({ "id": id, "firstname": "Mario", "lastname": "Rossi", "email": "mario@talenti.test", "organization_id": 9, "active": true }),
        ))
    }

    async fn org(h: HeaderMap, Path(id): Path<i64>) -> R {
        who(&h).ok_or(StatusCode::UNAUTHORIZED)?;
        Ok(Json(json!({ "id": id, "name": org_name(id), "member_ids": [70] })))
    }

    async fn search(h: HeaderMap, State(s): State<S>, Query(q): Query<std::collections::HashMap<String, String>>) -> R {
        who(&h).ok_or(StatusCode::UNAUTHORIZED)?;
        let text = q.get("query").cloned().unwrap_or_default().to_lowercase();
        let text = text.trim_start_matches("number:").to_string();
        let d = s.lock().unwrap();
        let list: Vec<Value> = d
            .tickets
            .iter()
            .filter(|t| t["number"].as_str().unwrap() == text || t["title"].as_str().unwrap().to_lowercase().contains(&text))
            .map(expanded)
            .collect();
        Ok(Json(json!(list)))
    }

    async fn ticket(h: HeaderMap, State(s): State<S>, Path(id): Path<i64>) -> R {
        who(&h).ok_or(StatusCode::UNAUTHORIZED)?;
        let d = s.lock().unwrap();
        d.tickets.iter().find(|t| t["id"] == id).map(|t| Json(expanded(t))).ok_or(StatusCode::NOT_FOUND)
    }

    async fn update_ticket(h: HeaderMap, State(s): State<S>, Path(id): Path<i64>, Json(b): Json<Value>) -> R {
        who(&h).ok_or(StatusCode::UNAUTHORIZED)?;
        let mut d = s.lock().unwrap();
        let t = d.tickets.iter_mut().find(|t| t["id"] == id).ok_or(StatusCode::NOT_FOUND)?;
        if let Some(st) = b["state"].as_str() {
            t["state"] = json!(st);
        }
        touch(&mut d, id);
        Ok(Json(json!({ "id": id })))
    }

    async fn create_ticket(h: HeaderMap, State(s): State<S>, Json(b): Json<Value>) -> R {
        let (uid, name) = who(&h).ok_or(StatusCode::UNAUTHORIZED)?;
        let mut d = s.lock().unwrap();
        let id = 600 + d.tickets.len() as i64;
        d.tickets.push(json!({ "id": id, "number": format!("4{id}"), "title": b["title"], "state": "new", "priority": "2 normal",
            "organization_id": 9, "customer_id": b["customer_id"], "group": b["group"] }));
        let a = &b["article"];
        assert_eq!(a["internal"], true, "il primo messaggio deve essere una nota interna");
        add_article(&mut d, id, name, a["body"].as_str().unwrap(), false, uid, true);
        Ok(Json(json!({ "id": id })))
    }

    async fn articles(h: HeaderMap, State(s): State<S>, Path(id): Path<i64>) -> R {
        who(&h).ok_or(StatusCode::UNAUTHORIZED)?;
        let d = s.lock().unwrap();
        Ok(Json(json!(d.articles.iter().filter(|a| a["ticket_id"] == id).cloned().collect::<Vec<_>>())))
    }

    async fn create_article(h: HeaderMap, State(s): State<S>, Json(b): Json<Value>) -> R {
        let (uid, name) = who(&h).ok_or(StatusCode::UNAUTHORIZED)?;
        assert_eq!(b["internal"], true, "verso Zammad solo note interne");
        let mut d = s.lock().unwrap();
        let id = add_article(&mut d, b["ticket_id"].as_i64().unwrap(), name, b["body"].as_str().unwrap(), false, uid, true);
        Ok(Json(json!({ "id": id })))
    }
}

#[tokio::test]
async fn zammad_token_personale_importazione_e_sincronizzazione() {
    let a = app().await;
    let db = easyflow_server::open_db(&a.path).await.unwrap();
    let (url, z) = finto_zammad::start().await;
    let (_, member) = a.member("zammad@prova.test").await;
    let sync = || easyflow_server::zammad::sync_once(&db, &a.files_dir);

    // Senza indirizzo e senza token: messaggi chiari.
    let (st, v) = a.req("GET", "/api/zammad/tickets?q=stampante", None).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    assert!(v["error"].as_str().unwrap().contains("amministratore"), "{v}");
    assert_eq!(a.req("PUT", "/api/settings", Some(json!({ "zammad_url": "http://zammad.esempio.test" }))).await.0, StatusCode::BAD_REQUEST);
    let (st, _) = call(&a.router, "PUT", "/api/settings", Some(&member), Some(json!({ "zammad_url": url }))).await;
    assert_eq!(st, StatusCode::FORBIDDEN, "solo l'amministratore imposta l'indirizzo");
    a.ok("PUT", "/api/settings", Some(json!({ "zammad_url": format!("{url}/") }))).await;
    let (st, v) = call(&a.router, "GET", "/api/zammad/tickets?q=stampante", Some(&member), None).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    assert!(v["error"].as_str().unwrap().contains("Collega"), "{v}");

    // Token sbagliato rifiutato, quello giusto verificato; non torna mai indietro.
    let (st, v) = a.req("PUT", "/api/zammad/token", Some(json!({ "token": "tok-sbagliato-0000000" }))).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    assert!(v["error"].as_str().unwrap().contains("rifiutato"), "{v}");
    let v = a.ok("PUT", "/api/zammad/token", Some(json!({ "token": finto_zammad::TOKEN }))).await;
    assert_eq!((v["connected"].as_bool(), v["name"].as_str()), (Some(true), Some("Agente Uno")));
    assert!(!v.to_string().contains(finto_zammad::TOKEN));
    let stored: Vec<u8> = sqlx::query_scalar("SELECT token FROM zammad_tokens").fetch_one(&db).await.unwrap();
    assert!(!String::from_utf8_lossy(&stored).contains("agente"), "il token è salvato cifrato");
    // Il proprio token torna solo alla persona, per la copia dell'app desktop a server spento; niente alle chiavi API.
    let v = a.ok("GET", "/api/zammad/token", None).await;
    assert_eq!((v["token"].as_str(), v["name"].as_str()), (Some(finto_zammad::TOKEN), Some("Agente Uno")));
    let (st, _) = call(&a.router, "GET", "/api/zammad/token", Some(&member), None).await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "il membro non ha ancora un token");
    let key = a.ok("POST", "/api/tokens", Some(json!({ "name": "prova" }))).await["token"].as_str().unwrap().to_string();
    let (st, _) = call(&a.router, "GET", "/api/zammad/token", Some(&key), None).await;
    assert_eq!(st, StatusCode::FORBIDDEN);

    // Ricerca e importazione: «Talenti S.r.l.» trova da solo il cliente «Talenti Srl».
    let talenti = a.ok("POST", "/api/customers", Some(json!({ "name": "Talenti Srl" }))).await["id"].as_i64().unwrap();
    a.ok("POST", "/api/customers", Some(json!({ "name": "Ternana Calcio" }))).await;
    let found = a.ok("GET", "/api/zammad/tickets?q=31045", None).await;
    assert_eq!(found[0]["number"], "31045");
    let v = a.ok("POST", "/api/zammad/import", Some(json!({ "ticket_id": 501, "status": "inbox" }))).await;
    let item1 = v["item_id"].as_i64().unwrap();
    let it = a.ok("GET", &format!("/api/work-items/{item1}"), None).await;
    assert_eq!((it["status"].as_str(), it["customer_id"].as_i64(), it["priority"].as_str()), (Some("inbox"), Some(talenti), Some("high")));
    assert_eq!(it["description"], "La stampante è ferma");
    assert_eq!(it["external_ref"], "Zammad #31045");
    assert_eq!(a.ok("GET", "/api/zammad/tickets?q=stampante", None).await[0]["work_item_id"], item1);
    // Lo stesso ticket non crea un secondo lavoro.
    let again = a.ok("POST", "/api/zammad/import", Some(json!({ "ticket_id": 501 }))).await;
    assert_eq!((again["item_id"].as_i64(), again["existing"].as_bool()), (Some(item1), Some(true)));

    // Organizzazione senza cliente: si chiede, con i clienti simili; poi si crea.
    let v = a.ok("POST", "/api/zammad/import", Some(json!({ "ticket_id": 502, "status": "planned", "assign_me": true }))).await;
    assert_eq!(v["needs_customer"]["org_name"], "Ternana Soccorso ODV");
    assert_eq!(v["needs_customer"]["suggestions"][0]["name"], "Ternana Calcio");
    let v = a
        .ok(
            "POST",
            "/api/zammad/import",
            Some(json!({ "ticket_id": 502, "status": "planned", "assign_me": true, "create_customer": true })),
        )
        .await;
    let item2 = v["item_id"].as_i64().unwrap();
    let it2 = a.ok("GET", &format!("/api/work-items/{item2}"), None).await;
    assert_eq!(it2["status"], "planned");
    assert!(it2["owner_id"].as_i64().is_some());
    let customers = a.ok("GET", "/api/customers", None).await;
    assert!(customers.as_array().unwrap().iter().any(|c| c["name"] == "Ternana Soccorso ODV" && c["id"] == it2["customer_id"]));

    // Commento in EasyFlow → nota interna in Zammad, una volta sola e senza tornare indietro.
    a.ok("POST", &format!("/api/work-items/{item1}/comments"), Some(json!({ "body": "Passo domani mattina" }))).await;
    sync().await.unwrap();
    sync().await.unwrap();
    {
        let d = z.lock().unwrap();
        let notes: Vec<&Value> = d.articles.iter().filter(|x| x["ticket_id"] == 501 && x["body"] == "Passo domani mattina").collect();
        assert_eq!(notes.len(), 1);
        assert_eq!(notes[0]["internal"], true);
    }
    let it = a.ok("GET", &format!("/api/work-items/{item1}"), None).await;
    assert_eq!(it["comments"].as_array().unwrap().len(), 1, "la nota appena mandata non torna come commento");

    // Risposta del cliente in Zammad → commento in EasyFlow.
    {
        let mut d = z.lock().unwrap();
        finto_zammad::add_article(&mut d, 501, "Mario Rossi <mario@talenti.test>", "<div>Va bene,<br>grazie</div>", true, 70, false);
    }
    sync().await.unwrap();
    let it = a.ok("GET", &format!("/api/work-items/{item1}"), None).await;
    let comments = it["comments"].as_array().unwrap();
    assert_eq!(comments.len(), 2);
    assert_eq!(comments[1]["body"], "**Mario Rossi** · da Zammad\n\nVa bene,\ngrazie");

    // Lavoro completato → ticket chiuso. Ticket chiuso in Zammad → lavoro completato.
    a.ok("PATCH", &format!("/api/work-items/{item1}"), Some(json!({ "status": "done" }))).await;
    {
        let mut d = z.lock().unwrap();
        d.tickets.iter_mut().find(|t| t["id"] == 502).unwrap()["state"] = json!("closed");
        finto_zammad::touch(&mut d, 502);
    }
    sync().await.unwrap();
    assert_eq!(z.lock().unwrap().tickets.iter().find(|t| t["id"] == 501).unwrap()["state"], "closed");
    assert_eq!(a.ok("GET", &format!("/api/work-items/{item2}"), None).await["status"], "done");
    let link = a.ok("GET", &format!("/api/zammad/items/{item1}"), None).await;
    assert_eq!((link["number"].as_str(), link["closed"].as_bool()), (Some("31045"), Some(true)));
    assert!(link["url"].as_str().unwrap().ends_with("/#ticket/zoom/501"));
    assert!(link["error"].is_null(), "{link}");

    // Collegare un lavoro a un ticket esistente; lo stesso ticket non si collega due volte.
    let item3 = a.item(json!({ "title": "Backup", "customer_id": talenti })).await;
    a.ok("POST", &format!("/api/zammad/items/{item3}/link"), Some(json!({ "number": "#31047" }))).await;
    let item4 = a.item(json!({ "title": "Ancora backup" })).await;
    let (st, _) = a.req("POST", &format!("/api/zammad/items/{item4}/link"), Some(json!({ "number": "31047" }))).await;
    assert_eq!(st, StatusCode::CONFLICT);
    a.ok("DELETE", &format!("/api/zammad/items/{item3}"), None).await;
    assert!(a.ok("GET", &format!("/api/zammad/items/{item3}"), None).await.is_null());

    // Nuovo ticket da un lavoro: contatti dell'organizzazione del cliente, prima nota interna.
    let c = a.ok("GET", &format!("/api/zammad/contacts?customer_id={talenti}"), None).await;
    assert_eq!(c["contacts"][0]["name"], "Mario Rossi");
    let item5 = a.item(json!({ "title": "Nuovo firewall", "description": "Sostituire il vecchio", "customer_id": talenti })).await;
    let link = a.ok("POST", &format!("/api/zammad/items/{item5}/ticket"), Some(json!({ "customer_user_id": 70, "group": "Users" }))).await;
    let tid = link["ticket_id"].as_i64().unwrap();
    {
        let d = z.lock().unwrap();
        let first = d.articles.iter().find(|x| x["ticket_id"] == tid).unwrap();
        assert!(first["body"].as_str().unwrap().contains("Sostituire il vecchio"));
    }
    sync().await.unwrap();
    assert_eq!(a.ok("GET", &format!("/api/work-items/{item5}"), None).await["comments"].as_array().unwrap().len(), 0);

    // Chi scrive col proprio token compare in Zammad con il suo nome; scollegando il token si torna indietro.
    let (st, _) = call(&a.router, "PUT", "/api/zammad/token", Some(&member), Some(json!({ "token": finto_zammad::TOKEN2 }))).await;
    assert_eq!(st, StatusCode::OK);
    call(&a.router, "POST", &format!("/api/work-items/{item5}/comments"), Some(&member), Some(json!({ "body": "Ordinato" }))).await;
    sync().await.unwrap();
    {
        let d = z.lock().unwrap();
        let note = d.articles.iter().find(|x| x["ticket_id"] == tid && x["body"] == "Ordinato").expect("nota del membro");
        assert_eq!(note["from"], "Agente Due");
    }
    let v = a.ok("DELETE", "/api/zammad/token", None).await;
    assert_eq!(v["connected"], false);
}

/// Finto Microsoft 365 (accesso e Graph) per la prova del calendario e di To Do. Dati e chiavi inventati.
mod finto_m365 {
    use std::sync::{Arc, Mutex};

    use axum::{
        body::Bytes,
        extract::State,
        http::{HeaderMap, Method, StatusCode, Uri},
        response::{IntoResponse, Response},
        Json, Router,
    };
    use serde_json::{json, Value};

    pub const SECRET: &str = "segreto-finto-di-prova-0123456789";
    pub const TENANT: &str = "prova.onmicrosoft.com";
    pub const CLIENT: &str = "11111111-2222-3333-4444-555555555555";

    #[derive(Default)]
    pub struct Dati {
        pub events: Vec<Value>,
        pub lists: Vec<Value>,
        pub tasks: Vec<Value>,
        pub clock: i64,
        pub seq: i64,
    }

    pub type S = Arc<Mutex<Dati>>;

    pub fn stamp(d: &mut Dati) -> String {
        d.clock += 1;
        format!("2026-12-09T10:{:02}:{:02}Z", d.clock / 60, d.clock % 60)
    }

    pub async fn start() -> (String, S) {
        let s: S = Arc::new(Mutex::new(Dati::default()));
        let app = Router::new().fallback(handle).with_state(s.clone());
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = l.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
        (format!("http://127.0.0.1:{}", addr.port()), s)
    }

    fn j(code: StatusCode, v: Value) -> Response {
        (code, Json(v)).into_response()
    }

    async fn handle(State(s): State<S>, method: Method, uri: Uri, h: HeaderMap, body: Bytes) -> Response {
        let path = uri.path().to_string();
        let q = uri.query().unwrap_or("").to_string();
        if path == format!("/{TENANT}/oauth2/v2.0/token") {
            let form: Vec<(String, String)> = url_form(&body);
            let get = |k: &str| form.iter().find(|(a, _)| a == k).map(|(_, b)| b.clone()).unwrap_or_default();
            if get("client_id") != CLIENT || get("client_secret") != SECRET {
                return j(StatusCode::UNAUTHORIZED, json!({ "error": "invalid_client" }));
            }
            return match get("grant_type").as_str() {
                "authorization_code" if get("code") == "codice-ok" && get("code_verifier").len() >= 43 => {
                    j(StatusCode::OK, json!({ "access_token": "acc-1", "refresh_token": "rinnovo-uno", "expires_in": 3600 }))
                }
                "refresh_token" if get("refresh_token") == "rinnovo-uno" => {
                    j(StatusCode::OK, json!({ "access_token": "acc-2", "refresh_token": "rinnovo-uno", "expires_in": 3600 }))
                }
                _ => j(StatusCode::BAD_REQUEST, json!({ "error": "invalid_grant" })),
            };
        }
        let auth = h.get("authorization").and_then(|v| v.to_str().ok()).unwrap_or("");
        if !auth.starts_with("Bearer acc-") {
            return j(StatusCode::UNAUTHORIZED, json!({ "error": { "message": "token" } }));
        }
        let Some(p) = path.strip_prefix("/v1.0") else { return j(StatusCode::NOT_FOUND, json!({})) };
        let b: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
        let mut d = s.lock().unwrap();
        let parts: Vec<&str> = p.trim_matches('/').split('/').collect();
        match (method.as_str(), parts.as_slice()) {
            ("GET", ["me"]) => j(StatusCode::OK, json!({ "displayName": "Admin Prova", "mail": "admin@prova.test" })),
            ("GET", ["me", "events"]) => {
                assert!(q.contains("categories"), "solo gli eventi di EasyFlow");
                j(StatusCode::OK, json!({ "value": d.events.clone() }))
            }
            ("POST", ["me", "events"]) => {
                d.seq += 1;
                let mut e = b.clone();
                e["id"] = json!(format!("ev{}", d.seq));
                e["lastModifiedDateTime"] = json!(stamp(&mut d));
                e["bodyPreview"] = e["body"]["content"].clone();
                d.events.push(e.clone());
                j(StatusCode::CREATED, e)
            }
            ("PATCH", ["me", "events", id]) => {
                let m = stamp(&mut d);
                let Some(e) = d.events.iter_mut().find(|e| e["id"] == *id) else { return j(StatusCode::NOT_FOUND, json!({})) };
                for (k, v) in b.as_object().unwrap() {
                    e[k] = v.clone();
                }
                e["bodyPreview"] = e["body"]["content"].clone();
                e["lastModifiedDateTime"] = json!(m);
                j(StatusCode::OK, e.clone())
            }
            ("DELETE", ["me", "events", id]) => {
                let n = d.events.len();
                d.events.retain(|e| e["id"] != *id);
                j(if d.events.len() < n { StatusCode::NO_CONTENT } else { StatusCode::NOT_FOUND }, Value::Null)
            }
            ("GET", ["me", "todo", "lists"]) => j(StatusCode::OK, json!({ "value": d.lists.clone() })),
            ("POST", ["me", "todo", "lists"]) => {
                let l = json!({ "id": "lista1", "displayName": b["displayName"] });
                d.lists.push(l.clone());
                j(StatusCode::CREATED, l)
            }
            ("GET", ["me", "todo", "lists", id]) => match d.lists.iter().find(|l| l["id"] == *id) {
                Some(l) => j(StatusCode::OK, l.clone()),
                None => j(StatusCode::NOT_FOUND, json!({})),
            },
            ("GET", ["me", "todo", "lists", _, "tasks"]) => j(StatusCode::OK, json!({ "value": d.tasks.clone() })),
            ("POST", ["me", "todo", "lists", _, "tasks"]) => {
                d.seq += 1;
                let mut t = b.clone();
                t["id"] = json!(format!("t{}", d.seq));
                t["lastModifiedDateTime"] = json!(stamp(&mut d));
                d.tasks.push(t.clone());
                j(StatusCode::CREATED, t)
            }
            ("PATCH", ["me", "todo", "lists", _, "tasks", id]) => {
                let m = stamp(&mut d);
                let Some(t) = d.tasks.iter_mut().find(|t| t["id"] == *id) else { return j(StatusCode::NOT_FOUND, json!({})) };
                for (k, v) in b.as_object().unwrap() {
                    t[k] = v.clone();
                }
                t["lastModifiedDateTime"] = json!(m);
                j(StatusCode::OK, t.clone())
            }
            ("DELETE", ["me", "todo", "lists", _, "tasks", id]) => {
                d.tasks.retain(|t| t["id"] != *id);
                j(StatusCode::NO_CONTENT, Value::Null)
            }
            _ => j(StatusCode::NOT_FOUND, json!({ "error": { "message": format!("{method} {p}") } })),
        }
    }

    fn url_form(b: &[u8]) -> Vec<(String, String)> {
        reqwest::Url::parse(&format!("http://x/?{}", String::from_utf8_lossy(b)))
            .unwrap()
            .query_pairs()
            .map(|(a, b)| (a.into_owned(), b.into_owned()))
            .collect()
    }
}

#[tokio::test]
async fn microsoft_365_calendario_e_to_do_nei_due_sensi() {
    let a = app().await;
    let db = easyflow_server::open_db(&a.path).await.unwrap();
    let (url, ms) = finto_m365::start().await;
    std::env::set_var("EASYFLOW_M365_LOGIN", &url);
    std::env::set_var("EASYFLOW_M365_GRAPH", format!("{url}/v1.0"));
    let (_, member) = a.member("m365@prova.test").await;
    let me = a.ok("GET", "/api/auth/me", None).await["id"].as_i64().unwrap();
    let sync = || easyflow_server::m365::sync_user(&db, &a.files_dir, me);

    // L'app registrata: solo l'amministratore, valori controllati, il segreto non torna mai.
    let bad = json!({ "tenant": finto_m365::TENANT, "client_id": "non-un-id", "secret": finto_m365::SECRET });
    assert_eq!(a.req("PUT", "/api/m365/app", Some(bad)).await.0, StatusCode::BAD_REQUEST);
    let good = json!({ "tenant": finto_m365::TENANT, "client_id": finto_m365::CLIENT, "secret": finto_m365::SECRET });
    assert_eq!(call(&a.router, "PUT", "/api/m365/app", Some(&member), Some(good.clone())).await.0, StatusCode::FORBIDDEN);
    a.ok("PUT", "/api/m365/app", Some(good)).await;
    let v = a.ok("GET", "/api/m365/app", None).await;
    assert_eq!((v["has_secret"].as_bool(), v["client_id"].as_str()), (Some(true), Some(finto_m365::CLIENT)));
    assert!(v["redirect_uri"].as_str().unwrap().ends_with("/api/m365/callback"));
    assert!(!v.to_string().contains(finto_m365::SECRET));
    let st = a.ok("GET", "/api/m365/status", None).await;
    assert_eq!((st["configured"].as_bool(), st["connected"].as_bool()), (Some(true), Some(false)));

    // Accesso: «Collega» → Microsoft → ritorno con codice e state (una volta sola).
    let v = a.ok("POST", "/api/m365/connect", None).await;
    let login = reqwest::Url::parse(v["url"].as_str().unwrap()).unwrap();
    assert!(login.as_str().starts_with(&format!("{url}/{}/oauth2/v2.0/authorize", finto_m365::TENANT)));
    let state = login.query_pairs().find(|(k, _)| k == "state").unwrap().1.into_owned();
    assert!(login.query_pairs().any(|(k, v)| k == "code_challenge_method" && v == "S256"));
    let cb = format!("/api/m365/callback?code=codice-ok&state={state}");
    let res = a.router.clone().oneshot(Request::builder().uri(&cb).body(Body::empty()).unwrap()).await.unwrap();
    let html = String::from_utf8(axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap().to_vec()).unwrap();
    assert!(html.contains("Collegato come Admin Prova (admin@prova.test)"), "{html}");
    let res = a.router.clone().oneshot(Request::builder().uri(&cb).body(Body::empty()).unwrap()).await.unwrap();
    let html = String::from_utf8(axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap().to_vec()).unwrap();
    assert!(html.contains("non riuscito"), "lo state vale una volta sola");
    let sealed: Vec<u8> = sqlx::query_scalar("SELECT refresh_token FROM m365_accounts").fetch_one(&db).await.unwrap();
    assert!(!String::from_utf8_lossy(&sealed).contains("rinnovo"), "token cifrato");
    tokio::time::sleep(std::time::Duration::from_millis(300)).await; // la prima sincronizzazione parte da sola

    // Lavori: un intervento con l'ora, una cosa da fare con scadenza, un lavoro nella giornata di oggi.
    let today = chrono::Local::now().date_naive();
    let day = |n: i64| (today + chrono::Duration::days(n)).format("%Y-%m-%d").to_string();
    let cliente = a.ok("POST", "/api/customers", Some(json!({ "name": "Bianchi" }))).await["id"].as_i64().unwrap();
    let interv = a.item(json!({ "title": "Installare server", "status": "planned", "owner_id": me, "customer_id": cliente, "start_date": day(1), "start_time": "09:00" })).await;
    let todo = a.item(json!({ "title": "Chiamare Bianchi", "status": "inbox", "owner_id": me, "due_date": day(2) })).await;
    let oggi = a.item(json!({ "title": "Preventivo firewall", "status": "planned", "owner_id": me })).await;
    a.ok("PUT", &format!("/api/my-day/{oggi}"), Some(json!({ "day": day(0) }))).await;
    // Nel calendario di oggi (iniziato ieri, finisce domani): entra da solo nella giornata e in To Do.
    let talenti = a.ok("POST", "/api/customers", Some(json!({ "name": "Talenti" }))).await["id"].as_i64().unwrap();
    let in_corso = a.item(json!({ "title": "cambio pc", "status": "planned", "owner_id": me, "customer_id": talenti, "start_date": day(-1), "due_date": day(1) })).await;
    // Scelto ieri e non chiuso: resta in To Do.
    let rimasto = a.item(json!({ "title": "Backup NAS", "status": "planned", "owner_id": me })).await;
    sqlx::query("INSERT INTO my_day (user_id, work_item_id, day) VALUES (?, ?, ?)")
        .bind(me)
        .bind(rimasto)
        .bind(day(-1))
        .execute(&db)
        .await
        .unwrap();
    sync().await.unwrap();
    {
        let d = ms.lock().unwrap();
        let subjects: Vec<&str> = d.events.iter().map(|e| e["subject"].as_str().unwrap()).collect();
        assert_eq!(subjects.len(), 3, "{subjects:?}");
        assert!(subjects.contains(&"Talenti: cambio pc"), "{subjects:?}");
        assert!(subjects.contains(&"Bianchi: Installare server") && subjects.contains(&"Chiamare Bianchi"));
        let ev = d.events.iter().find(|e| e["subject"] == "Bianchi: Installare server").unwrap();
        assert_eq!(
            (ev["start"]["dateTime"].as_str(), ev["isAllDay"].as_bool()),
            (Some(format!("{}T09:00:00", day(1)).as_str()), Some(false))
        );
        assert_eq!(d.lists.len(), 1);
        let titles: Vec<&str> = d.tasks.iter().map(|t| t["title"].as_str().unwrap()).collect();
        assert_eq!(titles.len(), 4, "{titles:?}");
        assert!(titles.contains(&"Talenti: cambio pc") && titles.contains(&"Backup NAS"), "{titles:?}");
        let t = d.tasks.iter().find(|t| t["title"] == "Backup NAS").unwrap();
        assert_eq!(t["importance"], "high", "rimasto dai giorni scorsi = della giornata");
        let t = d.tasks.iter().find(|t| t["title"] == "Preventivo firewall").unwrap();
        assert_eq!(t["importance"], "high", "giornata di oggi = importante");
    }
    // Una seconda passata non cambia niente.
    let before = ms.lock().unwrap().clock;
    sync().await.unwrap();
    assert_eq!(ms.lock().unwrap().clock, before, "niente scritture se non cambia niente");

    // Outlook → EasyFlow: intervento spostato e allungato.
    {
        let mut d = ms.lock().unwrap();
        let m = finto_m365::stamp(&mut d);
        let ev = d.events.iter_mut().find(|e| e["subject"] == "Bianchi: Installare server").unwrap();
        ev["start"] = json!({ "dateTime": format!("{}T14:00:00.0000000", day(3)) });
        ev["end"] = json!({ "dateTime": format!("{}T16:00:00.0000000", day(3)) });
        ev["lastModifiedDateTime"] = json!(m);
    }
    sync().await.unwrap();
    let it = a.ok("GET", &format!("/api/work-items/{interv}"), None).await;
    assert_eq!(
        (it["start_date"].as_str(), it["start_time"].as_str(), it["due_date"].as_str(), it["due_time"].as_str()),
        (Some(day(3).as_str()), Some("14:00"), Some(day(3).as_str()), Some("16:00"))
    );

    // To Do → EasyFlow: spuntata = completata; attività nuova = nuova cosa da fare.
    {
        let mut d = ms.lock().unwrap();
        let m = finto_m365::stamp(&mut d);
        let t = d.tasks.iter_mut().find(|t| t["title"] == "Preventivo firewall").unwrap();
        t["status"] = json!("completed");
        t["lastModifiedDateTime"] = json!(m);
        d.tasks.push(json!({ "id": "scritta-a-mano", "title": "Rinnovare dominio", "status": "notStarted", "lastModifiedDateTime": "x" }));
    }
    sync().await.unwrap();
    assert_eq!(a.ok("GET", &format!("/api/work-items/{oggi}"), None).await["status"], "done");
    // Titolo cambiato in To Do: il cliente davanti non finisce nel titolo del lavoro.
    {
        let mut d = ms.lock().unwrap();
        let m = finto_m365::stamp(&mut d);
        let t = d.tasks.iter_mut().find(|t| t["title"] == "Talenti: cambio pc").unwrap();
        t["title"] = json!("Talenti: cambio pc portatile");
        t["lastModifiedDateTime"] = json!(m);
    }
    sync().await.unwrap();
    assert_eq!(a.ok("GET", &format!("/api/work-items/{in_corso}"), None).await["title"], "cambio pc portatile");
    sync().await.unwrap(); // l'evento si aggiorna alla passata dopo
    assert!(ms.lock().unwrap().events.iter().any(|e| e["subject"] == "Talenti: cambio pc portatile"));
    let nuovo: i64 =
        sqlx::query_scalar("SELECT id FROM work_items WHERE title = 'Rinnovare dominio' AND status = 'inbox' AND owner_id = ?")
            .bind(me)
            .fetch_one(&db)
            .await
            .unwrap();
    assert!(ms
        .lock()
        .unwrap()
        .tasks
        .iter()
        .any(|t| t["id"] == "scritta-a-mano" && t["linkedResources"][0]["externalId"] == nuovo.to_string()));
    sync().await.unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM work_items WHERE title = 'Rinnovare dominio'").fetch_one(&db).await.unwrap(),
        1,
        "importata una volta sola"
    );

    // EasyFlow → Outlook e To Do: titolo cambiato.
    a.ok("PATCH", &format!("/api/work-items/{todo}"), Some(json!({ "title": "Chiamare Bianchi per il server" }))).await;
    sync().await.unwrap();
    {
        let d = ms.lock().unwrap();
        assert!(d.tasks.iter().any(|t| t["title"] == "Chiamare Bianchi per il server"));
        assert!(d.events.iter().any(|e| e["subject"] == "Chiamare Bianchi per il server"));
    }

    // Evento tolto in Outlook: non torna; intervento annullato: evento tolto.
    ms.lock().unwrap().events.retain(|e| e["subject"] != "Chiamare Bianchi per il server");
    sync().await.unwrap();
    sync().await.unwrap();
    assert!(!ms.lock().unwrap().events.iter().any(|e| e["subject"] == "Chiamare Bianchi per il server"));
    a.ok("PATCH", &format!("/api/work-items/{interv}"), Some(json!({ "status": "cancelled" }))).await;
    sync().await.unwrap();
    assert!(!ms.lock().unwrap().events.iter().any(|e| e["subject"] == "Bianchi: Installare server"));

    let st = a.ok("GET", "/api/m365/status", None).await;
    assert_eq!((st["connected"].as_bool(), st["error"].as_str()), (Some(true), None), "{st}");
    let st = a.ok("DELETE", "/api/m365/connection", None).await;
    assert_eq!(st["connected"], false);
}

#[tokio::test]
async fn aggiornamento_del_server_dall_app() {
    use axum::{routing::get, Json, Router};
    let gh = Router::new().route(
        "/repos/{o}/{r}/releases/latest",
        get(|| async { Json(json!({ "tag_name": "v9.9.9", "body": "Novità finte", "html_url": "https://example.test/r", "published_at": "2026-12-10T00:00:00Z" })) }),
    );
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = l.local_addr().unwrap().port();
    tokio::spawn(async move { axum::serve(l, gh).await.unwrap() });
    std::env::set_var("EASYFLOW_UPDATE_API", format!("http://127.0.0.1:{port}"));

    let a = app().await;
    let (_, member) = a.member("upd@prova.test").await;
    let dir = a.files_dir.parent().unwrap().join("update");

    let v = a.ok("GET", "/api/version", None).await;
    assert_eq!(v["version"], env!("CARGO_PKG_VERSION"));
    assert_eq!(call(&a.router, "GET", "/api/server-update", Some(&member), None).await.0, StatusCode::FORBIDDEN);
    let v = a.ok("GET", "/api/server-update", None).await;
    assert_eq!((v["latest"]["version"].as_str(), v["latest"]["newer"].as_bool()), (Some("9.9.9"), Some(true)));
    assert_eq!(v["agent"]["installed"], false);

    // Solo l'ultima versione pubblicata; la richiesta finisce nel file che legge il servizio sull'host.
    assert_eq!(a.req("POST", "/api/server-update/request", Some(json!({ "version": "9.9.8" }))).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(a.req("POST", "/api/server-update/request", Some(json!({ "version": "9.9.9\nx=1" }))).await.0, StatusCode::BAD_REQUEST);
    let v = a.ok("POST", "/api/server-update/request", Some(json!({ "version": "9.9.9" }))).await;
    assert_eq!(v["request"]["version"], "9.9.9");
    assert!(std::fs::read_to_string(dir.join("request")).unwrap().starts_with("version=9.9.9\n"));
    a.ok("DELETE", "/api/server-update/request", None).await;
    assert!(!dir.join("request").exists());

    assert_eq!(a.req("PUT", "/api/server-update/config", Some(json!({ "auto": true, "hour": 24 }))).await.0, StatusCode::BAD_REQUEST);
    a.ok("PUT", "/api/server-update/config", Some(json!({ "auto": true, "hour": 4 }))).await;
    assert_eq!(std::fs::read_to_string(dir.join("config")).unwrap(), "auto=1\nhour=4\n");

    // Quello che scrive il servizio sull'host.
    std::fs::write(dir.join("heartbeat"), chrono::Utc::now().timestamp().to_string()).unwrap();
    std::fs::write(dir.join("status"), "state=ok\ntarget=9.9.9\nmessage=Aggiornato alla 9.9.9\n").unwrap();
    let v = a.ok("GET", "/api/server-update", None).await;
    assert_eq!((v["agent"]["alive"].as_bool(), v["config"]["hour"].as_u64()), (Some(true), Some(4)));
    assert_eq!(v["status"]["message"], "Aggiornato alla 9.9.9");
}

// ------------------------------------------------------------------ assistente

#[tokio::test]
async fn assistente_chiave_preferenze_e_inoltro() {
    use axum::{
        http::HeaderMap,
        routing::{get, post},
        Json, Router,
    };
    // Finto Claude: accetta solo la chiave giusta e restituisce chi ha chiamato con quali intestazioni.
    const KEY: &str = "sk-ant-prova-0000000000000000000000000000-abcd";
    let ok = |h: &HeaderMap| h.get("x-api-key").and_then(|v| v.to_str().ok()) == Some(KEY);
    let fake = Router::new()
        .route(
            "/v1/models",
            get(move |h: HeaderMap| async move {
                if ok(&h) {
                    (StatusCode::OK, Json(json!({ "data": [] })))
                } else {
                    (StatusCode::UNAUTHORIZED, Json(json!({})))
                }
            }),
        )
        .route(
            "/v1/messages",
            post(move |h: HeaderMap, Json(b): Json<Value>| async move {
                let beta = h.get("anthropic-beta").and_then(|v| v.to_str().ok()).unwrap_or_default().to_string();
                Json(json!({ "ok": ok(&h), "model": b["model"], "beta": beta }))
            }),
        );
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = l.local_addr().unwrap().port();
    tokio::spawn(async move { axum::serve(l, fake).await.unwrap() });
    std::env::set_var("EASYFLOW_ANTHROPIC_API", format!("http://127.0.0.1:{port}"));

    let a = app().await;
    let v = a.ok("GET", "/api/ai", None).await;
    assert_eq!(v["has_key"], false);
    // Senza chiave niente inoltro; chiavi malformate o rifiutate non vengono salvate.
    assert_eq!(a.req("POST", "/api/ai/v1/messages", Some(json!({ "model": "m" }))).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(a.req("PUT", "/api/ai/key", Some(json!({ "key": "abc" }))).await.0, StatusCode::BAD_REQUEST);
    let wrong = format!("{}x", &KEY[..KEY.len() - 1]);
    assert_eq!(a.req("PUT", "/api/ai/key", Some(json!({ "key": wrong }))).await.0, StatusCode::BAD_REQUEST);

    let v = a.ok("PUT", "/api/ai/key", Some(json!({ "key": format!("  {KEY} ") }))).await;
    assert_eq!((v["has_key"].as_bool(), v["key_hint"].as_str()), (Some(true), Some("abcd")));
    assert!(!v.to_string().contains("sk-ant-"), "la chiave non torna mai indietro");

    let v = a.ok("PUT", "/api/ai/prefs", Some(json!({ "model": "claude-opus-5-5", "mode": "confirm" }))).await;
    assert_eq!(v["prefs"]["mode"], "confirm");
    assert_eq!(a.req("PUT", "/api/ai/prefs", Some(json!([1, 2]))).await.0, StatusCode::BAD_REQUEST);

    // Le preferenze sono personali: un'altra persona non le vede.
    let (_, member) = a.member("ai@prova.test").await;
    let (_, v) = call(&a.router, "GET", "/api/ai", Some(&member), None).await;
    assert_eq!((v["has_key"].as_bool(), v["prefs"].as_object().map(|o| o.len())), (Some(false), Some(0)));

    let v = a.ok("POST", "/api/ai/v1/messages", Some(json!({ "model": "claude-opus-5-5", "max_tokens": 10, "messages": [] }))).await;
    assert_eq!((v["ok"].as_bool(), v["model"].as_str()), (Some(true), Some("claude-opus-5-5")));

    a.ok("DELETE", "/api/ai/key", None).await;
    assert_eq!(a.ok("GET", "/api/ai", None).await["has_key"], false);
}

#[tokio::test]
async fn assistente_motori_sul_server_e_strumenti_dal_client() {
    use futures_util::StreamExt;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

    let a = app().await;
    // Finto contenitore dell'agente: controlla la richiesta, usa il server MCP di EasyFlow con il gettone del turno
    // (uno strumento, eseguito dal client) e risponde come agente/servizio.mjs.
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    std::env::set_var("EASYFLOW_AGENTE", l.local_addr().unwrap().to_string());
    std::env::set_var("EASYFLOW_AGENTE_SEGRETO", "segreto-di-prova");
    const TOKEN: &str = "sk-ant-oat01-prova-0000000000000000000000000000";
    let router = a.router.clone();
    tokio::spawn(async move {
        let (sock, _) = l.accept().await.unwrap();
        let (r, mut w) = sock.into_split();
        let mut lines = BufReader::new(r).lines();
        let req: Value = serde_json::from_str(&lines.next_line().await.unwrap().unwrap()).unwrap();
        assert_eq!(
            (req["segreto"].as_str(), req["motore"].as_str(), req["token"].as_str()),
            (Some("segreto-di-prova"), Some("claude"), Some(TOKEN))
        );
        // La foto allegata arriva all'agente come { tipo, dati }.
        assert_eq!(req["immagini"], json!([{ "tipo": "image/png", "dati": "iVBORw0KGgo=" }]));
        let gettone = req["mcp"]["gettone"].as_str().unwrap().to_string();
        let rpc = |body: Value| {
            let (router, gettone) = (router.clone(), gettone.clone());
            async move { call(&router, "POST", "/api/ai/mcp", Some(&gettone), Some(body)).await }
        };
        let (st, v) = rpc(json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" })).await;
        assert_eq!((st, v["result"]["tools"][0]["name"].as_str()), (StatusCode::OK, Some("riepilogo_lavori")));
        let (_, v) =
            rpc(json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": { "name": "riepilogo_lavori", "arguments": {} } }))
                .await;
        let got = v["result"]["content"][0]["text"].as_str().unwrap().to_string();
        for line in [
            json!({ "tipo": "sessione", "id": "s1" }),
            json!({ "tipo": "testo", "testo": format!("Risposta: {got}") }),
            json!({ "tipo": "fine", "testo": format!("Risposta: {got}"), "sessione": "s1",
                "uso": { "passi": 2, "letti": 64000, "scritti": 300, "contesto": 33000, "finestra": 1000000 },
                "limiti": { "status": "allowed", "unifiedWindows": {
                    "five_hour": { "utilization": 0.26, "resetsAt": 1797214800 }, "seven_day": { "utilization": 0.44, "resetsAt": 1797422400 } } } }),
        ] {
            w.write_all(format!("{line}\n").as_bytes()).await.unwrap();
        }
    });

    let v = a.ok("GET", "/api/ai/server-engines", None).await;
    assert_eq!((v["available"].as_bool(), v["claude_code"].as_bool()), (Some(true), Some(false)));
    // Una chiave API non è il codice dell'abbonamento; senza account niente turno.
    assert_eq!(
        a.req("PUT", "/api/ai/server-engines/claude_code", Some(json!({ "token": "sk-ant-api03-xxxxxxxxxxxxxxxxxxxxxxxx" }))).await.0,
        StatusCode::BAD_REQUEST
    );
    let turn = json!({ "engine": "claude_code", "conversation": "c1", "prompt": "Come vanno i lavori?", "images": [{ "media_type": "image/png", "data": "iVBORw0KGgo=" }], "tools": [{ "name": "riepilogo_lavori", "description": "Situazione", "inputSchema": { "type": "object" } }] });
    assert_eq!(a.req("POST", "/api/ai/turn", Some(turn.clone())).await.0, StatusCode::BAD_REQUEST);
    let v = a.ok("PUT", "/api/ai/server-engines/claude_code", Some(json!({ "token": TOKEN }))).await;
    assert_eq!(v["claude_code"], true);
    // Foto di un formato non ammesso: rifiutata prima di arrivare all'agente.
    let mut bad = turn.clone();
    bad["images"] = json!([{ "media_type": "image/svg+xml", "data": "PHN2Zz4=" }]);
    assert_eq!(a.req("POST", "/api/ai/turn", Some(bad)).await.0, StatusCode::BAD_REQUEST);
    assert!(!v.to_string().contains("sk-ant-"), "il codice non torna mai indietro");

    // Il turno: righe JSON; lo strumento lo esegue il client e risponde con /api/ai/turn/tool.
    let req = Request::builder()
        .method("POST")
        .uri("/api/ai/turn")
        .header("Authorization", format!("Bearer {}", a.admin))
        .header("Content-Type", "application/json")
        .body(Body::from(turn.to_string()))
        .unwrap();
    let res = a.router.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let mut body = res.into_body().into_data_stream();
    let (mut buf, mut events) = (String::new(), Vec::<Value>::new());
    while let Some(chunk) = tokio::time::timeout(std::time::Duration::from_secs(10), body.next()).await.unwrap() {
        buf.push_str(std::str::from_utf8(&chunk.unwrap()).unwrap());
        while let Some(i) = buf.find('\n') {
            let e: Value = serde_json::from_str(&buf[..i]).unwrap();
            buf.drain(..=i);
            if e["t"] == "tool" {
                assert_eq!(e["name"], "riepilogo_lavori");
                // Un'altra persona non può rispondere al posto di chi ha aperto il turno.
                let (_, member) = a.member("motori@prova.test").await;
                let answer = json!({ "call_id": e["call_id"], "text": "7 aperti" });
                assert_eq!(
                    call(&a.router, "POST", "/api/ai/turn/tool", Some(&member), Some(answer.clone())).await.0,
                    StatusCode::BAD_REQUEST
                );
                a.ok("POST", "/api/ai/turn/tool", Some(answer)).await;
            }
            events.push(e);
        }
    }
    let end = events.last().unwrap();
    assert_eq!((end["t"].as_str(), end["text"].as_str(), end["session"].as_str()), (Some("end"), Some("Risposta: 7 aperti"), Some("s1")));
    // Consumi del turno e limiti del piano: al client e tenuti per la persona (anche quelli mandati dal PC).
    assert_eq!(end["usage"], json!({ "steps": 2, "read": 64000, "out": 300, "context": 33000, "window": 1000000 }));
    assert_eq!(end["limits"]["windows"]["five_hour"], json!({ "pct": 26.0, "resets": 1797214800 }));
    assert_eq!(a.ok("GET", "/api/ai/limits", None).await["windows"]["seven_day"]["pct"], json!(44.0));
    let pc = json!({ "unifiedWindows": { "five_hour": { "utilization": 0.3, "resetsAt": 1797214800 } } });
    a.ok("PUT", "/api/ai/limits", Some(pc)).await;
    assert_eq!(a.ok("GET", "/api/ai/limits", None).await["windows"]["five_hour"]["pct"], json!(30.0));
    assert_eq!(a.req("PUT", "/api/ai/limits", Some(json!({ "x": 1 }))).await.0, StatusCode::BAD_REQUEST);
    // Finito il turno il gettone non vale più.
    let (st, _) = call(
        &a.router,
        "POST",
        "/api/ai/mcp",
        Some("gettone-sbagliato"),
        Some(json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" })),
    )
    .await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);

    a.ok("DELETE", "/api/ai/server-engines/claude_code", None).await;
    assert_eq!(a.ok("GET", "/api/ai/server-engines", None).await["claude_code"], false);
}

#[tokio::test]
async fn assistente_conversazioni_uguali_su_ogni_dispositivo() {
    let a = app().await;
    let conv = |title: &str, updated: &str| json!({ "id": "c1", "title": title, "updated": updated, "created": updated, "messages": [{ "role": "user", "content": "ciao" }], "actions": {} });
    let v = a.ok("PUT", "/api/ai/chats/c1", Some(conv("Prima", "2026-12-10T10:00:00.000Z"))).await;
    assert_eq!(v["stale"], false);
    // Rinominata su un altro dispositivo: vince la modifica più recente, una più vecchia non la sovrascrive.
    a.ok("PUT", "/api/ai/chats/c1", Some(conv("Rinominata", "2026-12-10T11:00:00.000Z"))).await;
    let v = a.ok("PUT", "/api/ai/chats/c1", Some(conv("Vecchia", "2026-12-10T10:30:00.000Z"))).await;
    assert_eq!(v["stale"], true);
    let list = a.ok("GET", "/api/ai/chats", None).await;
    assert_eq!((list[0]["title"].as_str(), list[0]["deleted"].as_bool()), (Some("Rinominata"), Some(false)));
    assert_eq!(a.ok("GET", "/api/ai/chats/c1", None).await["messages"][0]["content"], "ciao");
    assert_eq!(a.req("PUT", "/api/ai/chats/c2", Some(conv("Id diverso", "2026-12-10T12:00:00.000Z"))).await.0, StatusCode::BAD_REQUEST);

    // Le conversazioni sono personali.
    let (_, member) = a.member("chat@prova.test").await;
    assert_eq!(call(&a.router, "GET", "/api/ai/chats", Some(&member), None).await.1, json!([]));
    assert_eq!(call(&a.router, "GET", "/api/ai/chats/c1", Some(&member), None).await.0, StatusCode::NOT_FOUND);

    // Tolta: resta il segno per gli altri dispositivi e non torna con una copia vecchia.
    a.ok("DELETE", "/api/ai/chats/c1", None).await;
    assert_eq!(a.ok("GET", "/api/ai/chats", None).await[0]["deleted"], true);
    assert_eq!(a.ok("PUT", "/api/ai/chats/c1", Some(conv("Rinominata", "2026-12-10T11:00:00.000Z"))).await["stale"], true);
    assert_eq!(a.req("GET", "/api/ai/chats/c1", None).await.0, StatusCode::NOT_FOUND);

    // Giornata consigliata: una per persona.
    assert_eq!(a.ok("GET", "/api/ai/plan", None).await, Value::Null);
    a.ok("PUT", "/api/ai/plan", Some(json!({ "day": "2026-12-10", "text": "Prima la VPN", "at": "2026-12-10T08:00:00Z", "conv": {} })))
        .await;
    assert_eq!(a.ok("GET", "/api/ai/plan", None).await["text"], "Prima la VPN");
    assert_eq!(call(&a.router, "GET", "/api/ai/plan", Some(&member), None).await.1, Value::Null);
}

#[tokio::test]
async fn verifica_in_due_passaggi() {
    let a = app().await;
    let pw = password();
    let email = "otp@prova.test";
    let u = a.ok("POST", "/api/users", Some(json!({ "name": "Otp Prova", "email": email, "password": pw }))).await;
    assert_eq!(u["otp"], false);
    let login = |body: Value| call(&a.router, "POST", "/api/auth/login", None, Some(body));

    // Primo accesso: la password giusta non basta, si propone il segreto con il codice QR.
    let (st, v) = login(json!({ "email": email, "password": pw })).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v["otp"], "setup");
    assert!(v["qr"].as_str().unwrap().contains("<svg"));
    assert!(v["uri"].as_str().unwrap().starts_with("otpauth://totp/EasyFlow:"));
    let secret = v["secret"].as_str().unwrap().to_string();
    // Codice sbagliato: niente sessione e la verifica resta da configurare.
    let (st, v) = login(json!({ "email": email, "password": pw, "code": "000000" })).await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "{v}");
    // Password sbagliata con un codice giusto: rifiutata.
    let code = easyflow_server::otp::code_at(&secret, easyflow_server::otp::now_step()).unwrap();
    let (st, _) = login(json!({ "email": email, "password": "sbagliata", "code": code })).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    let token = login_with_code(&a.router, email, &pw, &secret).await;
    let (st, me) = call(&a.router, "GET", "/api/auth/me", Some(&token), None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(me["otp"], true);

    // Accessi successivi: serve il codice, e lo stesso codice non vale due volte.
    let (st, v) = login(json!({ "email": email, "password": pw })).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v, json!({ "otp": "required" }));
    let (st, _) = login(json!({ "email": email, "password": pw, "code": code })).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);

    // Solo l'amministratore la azzera: la persona esce e la riconfigura.
    let (st, _) = call(&a.router, "POST", &format!("/api/users/{}/otp-reset", u["id"]), Some(&token), None).await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    let r = a.ok("POST", &format!("/api/users/{}/otp-reset", u["id"]), None).await;
    assert_eq!(r["otp"], false);
    let (st, _) = call(&a.router, "GET", "/api/auth/me", Some(&token), None).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    let (_, v) = login(json!({ "email": email, "password": pw })).await;
    assert_eq!(v["otp"], "setup");
    assert_ne!(v["secret"].as_str().unwrap(), secret);
}

#[tokio::test]
async fn firma_delle_email_per_persona() {
    let a = app().await;
    let t = Some(a.admin.as_str());
    // Di partenza: la firma del gruppo in Zammad.
    let (st, v) = call(&a.router, "GET", "/api/signature", t, None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v, json!({ "mode": "group", "html": "" }));

    let mine = json!({ "mode": "mine", "html": "<p><b>Admin</b> · <img src=\"data:image/png;base64,iVBORw0KGgo=\"></p>" });
    let (st, v) = call(&a.router, "PUT", "/api/signature", t, Some(mine.clone())).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v, mine);
    assert_eq!(call(&a.router, "GET", "/api/signature", t, None).await.1, mine);

    let (st, _) = call(&a.router, "PUT", "/api/signature", t, Some(json!({ "mode": "altro", "html": "" }))).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let big = "x".repeat(2 * 1024 * 1024 + 1);
    let (st, _) = call(&a.router, "PUT", "/api/signature", t, Some(json!({ "mode": "mine", "html": big }))).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    // Senza accesso niente firma.
    assert_eq!(call(&a.router, "GET", "/api/signature", None, None).await.0, StatusCode::UNAUTHORIZED);
}
