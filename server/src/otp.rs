//! Verifica in due passaggi: codici a 6 cifre che cambiano ogni 30 secondi (TOTP, RFC 6238, HMAC-SHA1), compatibili con
//! Microsoft Authenticator, Google Authenticator e simili. Il segreto si configura al primo accesso con un codice QR.

use std::{
    collections::HashMap,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

use hmac::{Hmac, Mac};
use rand_core::{OsRng, RngCore};
use sha1::Sha1;

use crate::{
    zammad::{seal, server_key, unseal},
    AppState,
};

const STEP_SECS: u64 = 30;
const DIGITS: u32 = 6;
pub const ISSUER: &str = "EasyFlow";

const ALPHABET: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/// Base32 (RFC 4648) senza `=` finali: il formato dei segreti nelle app di autenticazione.
pub fn base32_encode(data: &[u8]) -> String {
    let mut out = String::new();
    let (mut buf, mut bits) = (0u32, 0u32);
    for &b in data {
        buf = (buf << 8) | b as u32;
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            out.push(ALPHABET[((buf >> bits) & 31) as usize] as char);
        }
    }
    if bits > 0 {
        out.push(ALPHABET[((buf << (5 - bits)) & 31) as usize] as char);
    }
    out
}

pub fn base32_decode(text: &str) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let (mut buf, mut bits) = (0u32, 0u32);
    for c in text.chars().filter(|c| !c.is_whitespace() && *c != '=') {
        let v = ALPHABET.iter().position(|&a| a as char == c.to_ascii_uppercase())? as u32;
        buf = (buf << 5) | v;
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
        }
    }
    Some(out)
}

/// Nuovo segreto casuale (160 bit) in base32.
pub fn new_secret() -> String {
    let mut b = [0u8; 20];
    OsRng.fill_bytes(&mut b);
    base32_encode(&b)
}

/// Intervallo di 30 secondi di un istante (secondi dal 1970).
pub fn step_of(unix_secs: u64) -> u64 {
    unix_secs / STEP_SECS
}

pub fn now_step() -> u64 {
    step_of(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0))
}

/// Codice a 6 cifre di un intervallo.
pub fn code_at(secret_b32: &str, step: u64) -> Option<String> {
    let key = base32_decode(secret_b32)?;
    let mut mac = Hmac::<Sha1>::new_from_slice(&key).ok()?;
    mac.update(&step.to_be_bytes());
    let h = mac.finalize().into_bytes();
    let off = (h[h.len() - 1] & 0x0f) as usize;
    let bin = u32::from_be_bytes([h[off] & 0x7f, h[off + 1], h[off + 2], h[off + 3]]);
    Some(format!("{:0width$}", bin % 10u32.pow(DIGITS), width = DIGITS as usize))
}

/// Controlla un codice (tollera 30 secondi di differenza d'orologio) e ne restituisce l'intervallo. Un intervallo non
/// successivo a `last_step` è rifiutato: lo stesso codice non si può usare due volte.
pub fn verify(secret_b32: &str, code: &str, last_step: u64) -> Option<u64> {
    let code: String = code.chars().filter(|c| !c.is_whitespace()).collect();
    if code.len() != DIGITS as usize || !code.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let now = now_step();
    [now.saturating_sub(1), now, now + 1]
        .into_iter()
        .filter(|s| *s > last_step)
        .find(|s| code_at(secret_b32, *s).is_some_and(|c| constant_eq(&c, &code)))
}

fn constant_eq(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn enc(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// Indirizzo `otpauth://` da inquadrare con l'app di autenticazione.
pub fn uri(secret_b32: &str, account: &str) -> String {
    format!(
        "otpauth://totp/{issuer}:{account}?secret={secret_b32}&issuer={issuer}&algorithm=SHA1&digits={DIGITS}&period={STEP_SECS}",
        issuer = enc(ISSUER),
        account = enc(account),
    )
}

/// Codice QR in SVG dell'indirizzo `otpauth://`.
pub fn qr_svg(text: &str) -> Option<String> {
    let code = qrcode::QrCode::with_error_correction_level(text.as_bytes(), qrcode::EcLevel::M).ok()?;
    Some(
        code.render::<qrcode::render::svg::Color<'_>>()
            .min_dimensions(200, 200)
            .quiet_zone(true)
            .dark_color(qrcode::render::svg::Color("#000000"))
            .light_color(qrcode::render::svg::Color("#ffffff"))
            .build(),
    )
}

// ---------------------------------------------------------------- tentativi sbagliati

const MAX_FAILS: u32 = 5;
const FAIL_WINDOW: Duration = Duration::from_secs(15 * 60);

fn fails() -> &'static Mutex<HashMap<i64, (u32, Instant)>> {
    static F: OnceLock<Mutex<HashMap<i64, (u32, Instant)>>> = OnceLock::new();
    F.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Troppi codici sbagliati di fila per questa persona: si aspetta un quarto d'ora.
pub fn blocked(user_id: i64) -> bool {
    let mut f = fails().lock().unwrap_or_else(|e| e.into_inner());
    f.retain(|_, (_, t)| t.elapsed() < FAIL_WINDOW);
    f.get(&user_id).is_some_and(|(n, _)| *n >= MAX_FAILS)
}

pub fn record_fail(user_id: i64) {
    let mut f = fails().lock().unwrap_or_else(|e| e.into_inner());
    let e = f.entry(user_id).or_insert((0, Instant::now()));
    e.0 += 1;
    e.1 = Instant::now();
}

pub fn clear_fails(user_id: i64) {
    fails().lock().unwrap_or_else(|e| e.into_inner()).remove(&user_id);
}

// ---------------------------------------------------------------- controllo all'accesso

/// Esito del secondo passaggio, dopo la password giusta.
pub enum Outcome {
    /// Codice giusto: si può aprire la sessione.
    Passed,
    /// Verifica attiva: serve il codice.
    Required,
    /// Verifica da configurare: nuovo segreto proposto, si attiva con il primo codice giusto.
    Setup {
        secret: String,
    },
    /// Verifica non configurata e configurazione non consentita qui (collegamento dei connettori).
    NotConfigured,
    Wrong,
    Blocked,
}

/// Secondo passaggio per `user_id`: `code` è il codice scritto (se c'è), `allow_setup` consente di proporre la
/// configurazione a chi non l'ha ancora fatta.
pub async fn check(s: &AppState, user_id: i64, code: Option<&str>, allow_setup: bool) -> anyhow::Result<Outcome> {
    let (secret, pending, last): (Option<Vec<u8>>, Option<Vec<u8>>, i64) =
        sqlx::query_as("SELECT totp_secret, totp_pending, totp_last_step FROM users WHERE id = ?").bind(user_id).fetch_one(&s.db).await?;
    let key = server_key(&s.files_dir)?;
    let code = code.map(str::trim).filter(|c| !c.is_empty());
    let active = secret.is_some();
    let sealed = match (secret, pending, code) {
        (Some(sec), _, _) => sec,
        (None, Some(p), Some(_)) => p,
        (None, _, _) if !allow_setup => return Ok(Outcome::NotConfigured),
        (None, _, _) => {
            let new = new_secret();
            sqlx::query("UPDATE users SET totp_pending = ? WHERE id = ?").bind(seal(&key, &new)?).bind(user_id).execute(&s.db).await?;
            return Ok(Outcome::Setup { secret: new });
        }
    };
    let Some(code) = code else { return Ok(Outcome::Required) };
    if blocked(user_id) {
        return Ok(Outcome::Blocked);
    }
    let plain = unseal(&key, &sealed).ok_or_else(|| anyhow::anyhow!("segreto della verifica in due passaggi non leggibile"))?;
    let Some(step) = verify(&plain, code, last.max(0) as u64) else {
        record_fail(user_id);
        return Ok(Outcome::Wrong);
    };
    // La condizione sull'ultimo intervallo evita che due richieste contemporanee usino lo stesso codice.
    let sql = if active {
        "UPDATE users SET totp_last_step = ? WHERE id = ? AND totp_last_step < ?"
    } else {
        "UPDATE users SET totp_secret = totp_pending, totp_pending = NULL, totp_last_step = ? WHERE id = ? AND totp_last_step < ?"
    };
    let done = sqlx::query(sql).bind(step as i64).bind(user_id).bind(step as i64).execute(&s.db).await?.rows_affected() == 1;
    if !done {
        record_fail(user_id);
        return Ok(Outcome::Wrong);
    }
    clear_fails(user_id);
    Ok(Outcome::Passed)
}

/// Toglie la verifica a una persona (telefono perso): la riconfigura al prossimo accesso.
pub async fn reset(s: &AppState, user_id: i64) -> anyhow::Result<()> {
    sqlx::query("UPDATE users SET totp_secret = NULL, totp_pending = NULL, totp_last_step = 0 WHERE id = ?")
        .bind(user_id)
        .execute(&s.db)
        .await?;
    sqlx::query("DELETE FROM sessions WHERE user_id = ?").bind(user_id).execute(&s.db).await?;
    clear_fails(user_id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vettori_rfc_6238() {
        // Segreto "12345678901234567890" della RFC 6238 (SHA1), ultime 6 cifre dei codici a 8.
        let s = base32_encode(b"12345678901234567890");
        assert_eq!(s, "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
        assert_eq!(code_at(&s, step_of(59)).unwrap(), "287082");
        assert_eq!(code_at(&s, step_of(1111111109)).unwrap(), "081804");
        assert_eq!(code_at(&s, step_of(1234567890)).unwrap(), "005924");
        assert_eq!(code_at(&s, step_of(2000000000)).unwrap(), "279037");
    }

    #[test]
    fn base32_andata_e_ritorno() {
        let s = new_secret();
        assert_eq!(s.len(), 32);
        assert_eq!(base32_encode(&base32_decode(&s).unwrap()), s);
    }

    #[test]
    fn un_codice_non_vale_due_volte() {
        let s = new_secret();
        let code = code_at(&s, now_step()).unwrap();
        let step = verify(&s, &code, 0).expect("codice valido");
        assert!(verify(&s, &code, step).is_none());
        assert!(verify(&s, "12345", 0).is_none());
    }
}
