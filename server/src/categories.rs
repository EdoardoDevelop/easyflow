//! Categorie dei lavori: elenco gestibile (crea, rinomina, colore, ordine, archivia, elimina).

use axum::{
    extract::{Path, State},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{FromRow, SqlitePool};

use crate::{
    auth::CurrentUser,
    error::{bad, AppError, AppResult},
    AppState,
};

/// Colori disponibili (l'interfaccia ha la tavolozza corrispondente).
pub const COLORS: &[&str] = &["blue", "violet", "teal", "slate", "green", "amber", "red", "pink", "orange", "cyan"];

#[derive(Serialize, Deserialize, FromRow, Clone)]
pub struct Category {
    pub id: i64,
    pub key: String,
    pub name: String,
    pub color: String,
    pub position: i64,
    pub archived: bool,
}

pub async fn all(db: &SqlitePool) -> AppResult<Vec<Category>> {
    Ok(sqlx::query_as("SELECT * FROM categories ORDER BY position, id").fetch_all(db).await?)
}

async fn load(db: &SqlitePool, id: i64) -> AppResult<Category> {
    sqlx::query_as("SELECT * FROM categories WHERE id = ?")
        .bind(id)
        .fetch_optional(db)
        .await?
        .ok_or(AppError::NotFound)
}

/// Verifica che una categoria esista (usata quando si salva un lavoro).
pub async fn check(db: &SqlitePool, key: &str) -> AppResult<()> {
    let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM categories WHERE key = ?").bind(key).fetch_one(db).await?;
    if n == 0 {
        return Err(bad(format!("Categoria non valida: {key}")));
    }
    Ok(())
}

fn can_manage(u: &CurrentUser) -> AppResult<()> {
    if u.role == "member" {
        return Err(AppError::Forbidden);
    }
    Ok(())
}

fn check_fields(name: &str, color: &str) -> AppResult<()> {
    if name.trim().is_empty() {
        return Err(bad("Il nome della categoria è obbligatorio"));
    }
    if name.trim().chars().count() > 40 {
        return Err(bad("Nome della categoria troppo lungo (max 40 caratteri)"));
    }
    if !COLORS.contains(&color) {
        return Err(bad("Colore non valido"));
    }
    Ok(())
}

/// Chiave stabile ricavata dal nome: «Sistemi & Reti» → `sistemi-reti`.
fn slug(name: &str) -> String {
    let mut out = String::new();
    for c in name.trim().to_lowercase().chars() {
        let c = match c {
            'à' | 'á' | 'â' | 'ä' => 'a',
            'è' | 'é' | 'ê' | 'ë' => 'e',
            'ì' | 'í' | 'î' | 'ï' => 'i',
            'ò' | 'ó' | 'ô' | 'ö' => 'o',
            'ù' | 'ú' | 'û' | 'ü' => 'u',
            c => c,
        };
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.is_empty() && !out.ends_with('-') {
            out.push('-');
        }
    }
    let out = out.trim_end_matches('-').to_string();
    if out.is_empty() {
        "categoria".into()
    } else {
        out
    }
}

async fn name_taken(db: &SqlitePool, name: &str, except: i64) -> AppResult<bool> {
    let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM categories WHERE lower(name) = lower(?) AND id != ?")
        .bind(name)
        .bind(except)
        .fetch_one(db)
        .await?;
    Ok(n > 0)
}

async fn other_active(db: &SqlitePool, id: i64) -> AppResult<i64> {
    Ok(sqlx::query_scalar("SELECT COUNT(*) FROM categories WHERE archived = 0 AND id != ?")
        .bind(id)
        .fetch_one(db)
        .await?)
}

pub async fn list(State(s): State<AppState>, _u: CurrentUser) -> AppResult<Json<Vec<Category>>> {
    Ok(Json(all(&s.db).await?))
}

#[derive(Deserialize)]
pub struct NewCategory {
    name: String,
    #[serde(default = "default_color")]
    color: String,
}
fn default_color() -> String {
    "slate".into()
}

pub async fn create(State(s): State<AppState>, u: CurrentUser, Json(b): Json<NewCategory>) -> AppResult<Json<Category>> {
    can_manage(&u)?;
    check_fields(&b.name, &b.color)?;
    let name = b.name.trim();
    if name_taken(&s.db, name, 0).await? {
        return Err(AppError::Conflict(format!("Esiste già una categoria «{name}»")));
    }
    let base = slug(name);
    let mut key = base.clone();
    let mut n = 2;
    while sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM categories WHERE key = ?")
        .bind(&key)
        .fetch_one(&s.db)
        .await?
        > 0
    {
        key = format!("{base}-{n}");
        n += 1;
    }
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO categories (key, name, color, position)
         VALUES (?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM categories)) RETURNING id",
    )
    .bind(&key)
    .bind(name)
    .bind(&b.color)
    .fetch_one(&s.db)
    .await?;
    Ok(Json(load(&s.db, id).await?))
}

#[derive(Deserialize)]
pub struct CategoryPatch {
    name: Option<String>,
    color: Option<String>,
    position: Option<i64>,
    archived: Option<bool>,
}

pub async fn update(
    State(s): State<AppState>,
    u: CurrentUser,
    Path(id): Path<i64>,
    Json(p): Json<CategoryPatch>,
) -> AppResult<Json<Category>> {
    can_manage(&u)?;
    let mut c = load(&s.db, id).await?;
    if let Some(n) = p.name {
        c.name = n.trim().to_string();
    }
    if let Some(col) = p.color {
        c.color = col;
    }
    if let Some(pos) = p.position {
        c.position = pos;
    }
    if let Some(a) = p.archived {
        c.archived = a;
    }
    check_fields(&c.name, &c.color)?;
    if name_taken(&s.db, &c.name, id).await? {
        return Err(AppError::Conflict(format!("Esiste già una categoria «{}»", c.name)));
    }
    if c.archived && other_active(&s.db, id).await? == 0 {
        return Err(bad("Serve almeno una categoria attiva"));
    }
    sqlx::query("UPDATE categories SET name = ?, color = ?, position = ?, archived = ? WHERE id = ?")
        .bind(&c.name)
        .bind(&c.color)
        .bind(c.position)
        .bind(c.archived)
        .bind(id)
        .execute(&s.db)
        .await?;
    Ok(Json(c))
}

pub async fn delete(State(s): State<AppState>, u: CurrentUser, Path(id): Path<i64>) -> AppResult<Json<Value>> {
    can_manage(&u)?;
    let c = load(&s.db, id).await?;
    let used: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM work_items WHERE category = ?")
        .bind(&c.key)
        .fetch_one(&s.db)
        .await?;
    if used > 0 {
        return Err(AppError::Conflict(format!(
            "La categoria «{}» è usata da {used} lavori: archiviala invece di eliminarla",
            c.name
        )));
    }
    if !c.archived && other_active(&s.db, id).await? == 0 {
        return Err(bad("Serve almeno una categoria attiva"));
    }
    sqlx::query("DELETE FROM categories WHERE id = ?").bind(id).execute(&s.db).await?;
    Ok(Json(json!({ "ok": true })))
}
