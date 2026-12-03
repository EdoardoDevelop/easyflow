//! Lavori ricorrenti.
//!
//! Un lavoro può avere una regola di ripetizione (`work_items.recurrence`, JSON). Quando viene chiuso
//! (completato o annullato) il server crea la prossima occorrenza: una copia con le date spostate,
//! collegata alla precedente da `recurrence_prev_id`. La crea **solo il server** (anche per le modifiche
//! fatte offline): i dispositivi la ricevono con la sincronizzazione.
//!
//! Le stesse regole (validazione e calcolo della data) sono in `web/src/lib/recurrence.ts`; i casi di prova
//! comuni sono in `server/tests/fixtures/recurrence.json`.

use chrono::{Datelike, Duration, NaiveDate};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;

use crate::error::{AppError, AppResult};

pub const FREQS: &[&str] = &["daily", "weekly", "monthly", "yearly"];

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Recurrence {
    /// `daily`, `weekly`, `monthly` o `yearly`.
    pub freq: String,
    /// Ogni quanti giorni/settimane/mesi/anni (1-99).
    #[serde(default = "one")]
    pub interval: i64,
    /// Solo settimanale: giorni della settimana, 1 = lunedì … 7 = domenica.
    #[serde(default)]
    pub weekdays: Vec<u32>,
    /// Solo mensile e annuale: giorno del mese (1-31), così da non «scivolare» dopo i mesi corti.
    #[serde(default)]
    pub day: Option<u32>,
    /// Ultima data possibile per una nuova occorrenza (compresa).
    #[serde(default)]
    pub until: Option<String>,
}

fn one() -> i64 {
    1
}

fn bad(msg: &str) -> AppError {
    AppError::BadRequest(msg.into())
}

fn date(s: &str) -> Option<NaiveDate> {
    crate::api::valid_date(s).then(|| NaiveDate::parse_from_str(s, "%Y-%m-%d").ok()).flatten()
}

/// Valida e completa la regola. `anchor` è la data di riferimento del lavoro (scadenza, altrimenti inizio).
pub fn normalize(r: Option<Recurrence>, anchor: Option<&str>) -> AppResult<Option<Recurrence>> {
    let Some(mut r) = r else { return Ok(None) };
    let anchor = anchor.and_then(date).ok_or_else(|| bad("Per ripetere un lavoro serve una data di inizio o di scadenza"))?;
    if !FREQS.contains(&r.freq.as_str()) {
        return Err(bad("Frequenza di ripetizione non valida"));
    }
    if !(1..=99).contains(&r.interval) {
        return Err(bad("Intervallo di ripetizione non valido (da 1 a 99)"));
    }
    if r.freq == "weekly" {
        if r.weekdays.iter().any(|d| !(1..=7).contains(d)) {
            return Err(bad("Giorno della settimana non valido"));
        }
        r.weekdays.sort_unstable();
        r.weekdays.dedup();
        if r.weekdays.is_empty() {
            r.weekdays = vec![anchor.weekday().number_from_monday()];
        }
    } else {
        r.weekdays.clear();
    }
    if matches!(r.freq.as_str(), "monthly" | "yearly") {
        match r.day {
            Some(d) if !(1..=31).contains(&d) => return Err(bad("Giorno del mese non valido")),
            Some(_) => {}
            None => r.day = Some(anchor.day()),
        }
    } else {
        r.day = None;
    }
    r.until = r.until.map(|u| u.trim().to_string()).filter(|u| !u.is_empty());
    if let Some(u) = &r.until {
        let u = date(u).ok_or_else(|| bad("Data di fine della ripetizione non valida"))?;
        if u < anchor {
            return Err(bad("La fine della ripetizione non può precedere la data del lavoro"));
        }
    }
    Ok(Some(r))
}

fn last_day(year: i32, month: u32) -> u32 {
    let (y, m) = if month == 12 { (year + 1, 1) } else { (year, month + 1) };
    NaiveDate::from_ymd_opt(y, m, 1).map(|d| (d - Duration::days(1)).day()).unwrap_or(28)
}

fn clamp_day(year: i32, month: u32, day: u32) -> Option<NaiveDate> {
    NaiveDate::from_ymd_opt(year, month, day.min(last_day(year, month)))
}

/// Prima data della serie dopo `from` (esclusa).
fn step(from: NaiveDate, r: &Recurrence) -> Option<NaiveDate> {
    let n = r.interval.max(1);
    match r.freq.as_str() {
        "daily" => from.checked_add_signed(Duration::days(n)),
        "weekly" => {
            // Le settimane valide sono quelle a distanza multipla di `n` da quella di `from`.
            let monday = from - Duration::days(from.weekday().num_days_from_monday() as i64);
            let days = if r.weekdays.is_empty() { vec![from.weekday().number_from_monday()] } else { r.weekdays.clone() };
            (1..=7 * n + 7).map(|i| from + Duration::days(i)).find(|d| {
                let weeks = (*d - monday).num_days().div_euclid(7);
                weeks % n == 0 && days.contains(&d.weekday().number_from_monday())
            })
        }
        "monthly" => {
            let total = from.year() as i64 * 12 + from.month0() as i64 + n;
            clamp_day(total.div_euclid(12) as i32, total.rem_euclid(12) as u32 + 1, r.day.unwrap_or(from.day()))
        }
        "yearly" => clamp_day(from.year() + n as i32, from.month(), r.day.unwrap_or(from.day())),
        _ => None,
    }
}

/// Data della prossima occorrenza: la prima della serie dopo `anchor` e non prima di `today`
/// (chi chiude in ritardo non si ritrova occorrenze già scadute). `None` se la serie è finita.
pub fn next_date(anchor: &str, r: &Recurrence, today: &str) -> Option<String> {
    let (anchor, today) = (date(anchor)?, date(today)?);
    let mut d = step(anchor, r)?;
    for _ in 0..5000 {
        if d >= today {
            break;
        }
        d = step(d, r)?;
    }
    if r.until.as_deref().and_then(date).is_some_and(|u| d > u) {
        return None;
    }
    Some(d.format("%Y-%m-%d").to_string())
}

const WEEKDAYS: [&str; 7] = ["lunedì", "martedì", "mercoledì", "giovedì", "venerdì", "sabato", "domenica"];
const MONTHS: [&str; 12] =
    ["gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno", "luglio", "agosto", "settembre", "ottobre", "novembre", "dicembre"];

fn and_list(v: &[String]) -> String {
    match v {
        [] => String::new(),
        [a] => a.clone(),
        [rest @ .., last] => format!("{} e {last}", rest.join(", ")),
    }
}

/// Descrizione in italiano, es. «Ogni 2 settimane il lunedì e giovedì» (la data di fine si mostra a parte).
/// Stesso testo di `describeRecurrence` nel client. `month` serve per l'annuale.
pub fn describe(r: &Recurrence, month: Option<u32>) -> String {
    let n = r.interval;
    match r.freq.as_str() {
        "daily" if n == 1 => "Ogni giorno".to_string(),
        "daily" => format!("Ogni {n} giorni"),
        "weekly" if n == 1 && r.weekdays == [1, 2, 3, 4, 5] => "Ogni giorno feriale".to_string(),
        "weekly" => {
            let days: Vec<String> = r.weekdays.iter().filter_map(|d| WEEKDAYS.get(*d as usize - 1)).map(|d| d.to_string()).collect();
            let every = if n == 1 { "Ogni settimana".to_string() } else { format!("Ogni {n} settimane") };
            if days.is_empty() { every } else { format!("{every} il {}", and_list(&days)) }
        }
        "monthly" => {
            let every = if n == 1 { "Ogni mese".to_string() } else { format!("Ogni {n} mesi") };
            format!("{every} il giorno {}", r.day.unwrap_or(1))
        }
        "yearly" => {
            let every = if n == 1 { "Ogni anno".to_string() } else { format!("Ogni {n} anni") };
            let m = month.and_then(|m| MONTHS.get(m as usize - 1)).copied().unwrap_or("");
            let d = r.day.unwrap_or(1);
            let d = if d == 1 { "1°".to_string() } else { d.to_string() };
            format!("{every} il {d} {m}").trim_end().to_string()
        }
        other => other.to_string(),
    }
}

/// Dopo la chiusura di un lavoro ricorrente: crea la prossima occorrenza (se non esiste già e la serie
/// non è finita). Restituisce l'id della nuova occorrenza.
pub async fn spawn_next(db: &SqlitePool, id: i64, actor: i64, today: &str) -> AppResult<Option<i64>> {
    #[derive(sqlx::FromRow)]
    struct Row {
        start_date: Option<String>,
        due_date: Option<String>,
        project_id: Option<i64>,
        recurrence: Option<sqlx::types::Json<Recurrence>>,
    }
    let Some(row) = sqlx::query_as::<_, Row>("SELECT start_date, due_date, project_id, recurrence FROM work_items WHERE id = ?")
        .bind(id)
        .fetch_optional(db)
        .await?
    else {
        return Ok(None);
    };
    let Some(rule) = row.recurrence.map(|r| r.0) else { return Ok(None) };
    let Some(anchor) = row.due_date.clone().or(row.start_date.clone()) else { return Ok(None) };
    let Some(next) = next_date(&anchor, &rule, today) else { return Ok(None) };
    let delta = (date(&next).unwrap() - date(&anchor).unwrap()).num_days();
    let shift = |d: &Option<String>| d.as_deref().and_then(date).map(|d| (d + Duration::days(delta)).format("%Y-%m-%d").to_string());

    let mut tx = db.begin().await?;
    if sqlx::query_scalar::<_, i64>("SELECT id FROM work_items WHERE recurrence_prev_id = ?")
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .is_some()
    {
        return Ok(None);
    }
    let ts = crate::api::now();
    let inserted: Result<i64, sqlx::Error> = sqlx::query_scalar(
        "INSERT INTO work_items (title, description, category, status, priority, owner_id, project_id, customer_id,
            start_date, due_date, start_time, due_time, host, external_ref, estimate_hours, tags, recurrence, recurrence_prev_id,
            created_by, created_at, updated_at, completed_at)
         SELECT title, description, category, 'planned', priority, owner_id, project_id, customer_id,
            ?, ?, start_time, due_time, host, external_ref, estimate_hours, tags, recurrence, id,
            ?, ?, ?, NULL
         FROM work_items WHERE id = ? RETURNING id",
    )
    .bind(shift(&row.start_date))
    .bind(shift(&row.due_date))
    .bind(actor)
    .bind(&ts)
    .bind(&ts)
    .bind(id)
    .fetch_one(&mut *tx)
    .await;
    let new_id = match inserted {
        Ok(v) => v,
        // Un'altra richiesta l'ha appena creata (indice unico su recurrence_prev_id).
        Err(sqlx::Error::Database(e)) if e.is_unique_violation() => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    sqlx::query("INSERT INTO collaborators (work_item_id, user_id) SELECT ?, user_id FROM collaborators WHERE work_item_id = ?")
        .bind(new_id)
        .bind(id)
        .execute(&mut *tx)
        .await?;

    // Attività: si ricopiano da rifare, con le date spostate e le dipendenze ricollegate alle copie.
    #[derive(sqlx::FromRow)]
    struct TaskRow {
        id: i64,
        title: String,
        assignee_id: Option<i64>,
        start_date: Option<String>,
        duration_days: Option<i64>,
        predecessor_id: Option<i64>,
        is_milestone: bool,
        position: i64,
    }
    let tasks: Vec<TaskRow> = sqlx::query_as(
        "SELECT id, title, assignee_id, start_date, duration_days, predecessor_id, is_milestone, position
         FROM tasks WHERE work_item_id = ? ORDER BY position, id",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    let mut map = std::collections::HashMap::new();
    for t in &tasks {
        let nid: i64 = sqlx::query_scalar(
            "INSERT INTO tasks (work_item_id, title, assignee_id, done, start_date, duration_days, progress, predecessor_id, is_milestone, position)
             VALUES (?, ?, ?, 0, ?, ?, 0, NULL, ?, ?) RETURNING id",
        )
        .bind(new_id)
        .bind(&t.title)
        .bind(t.assignee_id)
        .bind(shift(&t.start_date))
        .bind(t.duration_days)
        .bind(t.is_milestone)
        .bind(t.position)
        .fetch_one(&mut *tx)
        .await?;
        map.insert(t.id, nid);
    }
    for t in &tasks {
        if let Some(p) = t.predecessor_id.and_then(|p| map.get(&p)) {
            sqlx::query("UPDATE tasks SET predecessor_id = ? WHERE id = ?").bind(p).bind(map[&t.id]).execute(&mut *tx).await?;
        }
    }
    tx.commit().await?;
    crate::api::log_activity(db, Some(actor), Some(new_id), row.project_id, "created", "planned").await?;
    Ok(Some(new_id))
}
