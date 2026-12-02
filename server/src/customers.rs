//! Anagrafica clienti: elenco, creazione, modifica, archiviazione ed eliminazione.

use axum::{
    extract::{Path, State},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{FromRow, SqlitePool};

use crate::{
    api::merge_json,
    auth::CurrentUser,
    error::{bad, AppError, AppResult},
    AppState,
};

#[derive(Serialize, Deserialize, FromRow, Clone)]
pub struct Customer {
    pub id: i64,
    pub name: String,
    pub contact: String,
    pub email: String,
    pub phone: String,
    pub notes: String,
    pub archived: bool,
}

pub async fn all(db: &SqlitePool) -> AppResult<Vec<Customer>> {
    Ok(sqlx::query_as("SELECT * FROM customers ORDER BY name").fetch_all(db).await?)
}

async fn load(db: &SqlitePool, id: i64) -> AppResult<Customer> {
    sqlx::query_as("SELECT * FROM customers WHERE id = ?")
        .bind(id)
        .fetch_optional(db)
        .await?
        .ok_or(AppError::NotFound)
}

fn clean(c: &mut Customer) -> AppResult<()> {
    c.name = c.name.trim().to_string();
    c.contact = c.contact.trim().to_string();
    c.email = c.email.trim().to_string();
    c.phone = c.phone.trim().to_string();
    c.notes = c.notes.trim().to_string();
    if c.name.is_empty() {
        return Err(bad("Il nome del cliente è obbligatorio"));
    }
    if c.name.chars().count() > 120 {
        return Err(bad("Nome del cliente troppo lungo"));
    }
    if !c.email.is_empty() && !c.email.contains('@') {
        return Err(bad("Email del cliente non valida"));
    }
    Ok(())
}

async fn name_taken(db: &SqlitePool, name: &str, except: i64) -> AppResult<bool> {
    let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM customers WHERE name = ? COLLATE NOCASE AND id != ?")
        .bind(name)
        .bind(except)
        .fetch_one(db)
        .await?;
    Ok(n > 0)
}

pub async fn list(State(s): State<AppState>, _u: CurrentUser) -> AppResult<Json<Vec<Customer>>> {
    Ok(Json(all(&s.db).await?))
}

#[derive(Deserialize)]
pub struct NewCustomer {
    name: String,
    #[serde(default)]
    contact: String,
    #[serde(default)]
    email: String,
    #[serde(default)]
    phone: String,
    #[serde(default)]
    notes: String,
}

pub async fn create(State(s): State<AppState>, _u: CurrentUser, Json(b): Json<NewCustomer>) -> AppResult<Json<Customer>> {
    let mut c = Customer { id: 0, name: b.name, contact: b.contact, email: b.email, phone: b.phone, notes: b.notes, archived: false };
    clean(&mut c)?;
    if name_taken(&s.db, &c.name, 0).await? {
        return Err(AppError::Conflict(format!("Esiste già un cliente «{}»", c.name)));
    }
    let id: i64 = sqlx::query_scalar("INSERT INTO customers (name, contact, email, phone, notes) VALUES (?, ?, ?, ?, ?) RETURNING id")
        .bind(&c.name)
        .bind(&c.contact)
        .bind(&c.email)
        .bind(&c.phone)
        .bind(&c.notes)
        .fetch_one(&s.db)
        .await?;
    Ok(Json(load(&s.db, id).await?))
}

pub async fn update(
    State(s): State<AppState>,
    _u: CurrentUser,
    Path(id): Path<i64>,
    Json(patch): Json<Value>,
) -> AppResult<Json<Customer>> {
    let cur = load(&s.db, id).await?;
    let mut v = serde_json::to_value(&cur)?;
    merge_json(&mut v, patch)?;
    v["id"] = json!(id);
    let mut c: Customer = serde_json::from_value(v).map_err(|_| bad("Dati del cliente non validi"))?;
    clean(&mut c)?;
    if name_taken(&s.db, &c.name, id).await? {
        return Err(AppError::Conflict(format!("Esiste già un cliente «{}»", c.name)));
    }
    sqlx::query("UPDATE customers SET name = ?, contact = ?, email = ?, phone = ?, notes = ?, archived = ? WHERE id = ?")
        .bind(&c.name)
        .bind(&c.contact)
        .bind(&c.email)
        .bind(&c.phone)
        .bind(&c.notes)
        .bind(c.archived)
        .bind(id)
        .execute(&s.db)
        .await?;
    Ok(Json(c))
}

/// Si elimina solo un cliente senza lavori né progetti: altrimenti va archiviato.
pub async fn delete(State(s): State<AppState>, u: CurrentUser, Path(id): Path<i64>) -> AppResult<Json<Value>> {
    if u.role == "member" {
        return Err(AppError::Forbidden);
    }
    let c = load(&s.db, id).await?;
    let (items, projects): (i64, i64) = sqlx::query_as(
        "SELECT (SELECT COUNT(*) FROM work_items WHERE customer_id = ?), (SELECT COUNT(*) FROM projects WHERE customer_id = ?)",
    )
    .bind(id)
    .bind(id)
    .fetch_one(&s.db)
    .await?;
    if items + projects > 0 {
        return Err(AppError::Conflict(format!(
            "«{}» ha {items} lavori e {projects} progetti: archivialo invece di eliminarlo",
            c.name
        )));
    }
    sqlx::query("DELETE FROM customers WHERE id = ?").bind(id).execute(&s.db).await?;
    Ok(Json(json!({ "ok": true })))
}
