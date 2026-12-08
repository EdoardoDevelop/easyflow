//! Menzioni nei commenti: «@Luca Ferri» oppure, se nessun altro ha lo stesso nome, «@Luca».
//!
//! Il testo resta quello scritto (nessun codice speciale), così le menzioni funzionano anche nei commenti scritti
//! da Claude. La stessa regola è in `web/src/lib/mentions.ts`.

use std::collections::HashMap;

/// Nomi con cui si può menzionare ciascuna persona (minuscoli), dal più lungo.
fn tokens(users: &[(i64, String)]) -> Vec<(String, i64)> {
    let norm = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
    let mut first: HashMap<String, usize> = HashMap::new();
    for (_, n) in users {
        if let Some(f) = n.split_whitespace().next() {
            *first.entry(f.to_lowercase()).or_default() += 1;
        }
    }
    let mut out = Vec::new();
    for (id, n) in users {
        let full = norm(n);
        if full.is_empty() {
            continue;
        }
        if let Some(f) = n.split_whitespace().next().map(str::to_lowercase) {
            if f != full && first.get(&f) == Some(&1) {
                out.push((f, *id));
            }
        }
        out.push((full, *id));
    }
    out.sort_by(|a, b| b.0.chars().count().cmp(&a.0.chars().count()));
    out
}

/// Persone menzionate nel testo, senza doppioni, nell'ordine in cui compaiono.
pub fn mentioned(body: &str, users: &[(i64, String)]) -> Vec<i64> {
    let toks = tokens(users);
    let mut found = Vec::new();
    for (i, _) in body.match_indices('@') {
        if body[..i].chars().next_back().is_some_and(|c| c.is_alphanumeric()) {
            continue; // un indirizzo email, non una menzione
        }
        let rest = &body[i + 1..];
        for (tok, id) in &toks {
            let Some((n, _)) = rest.char_indices().nth(tok.chars().count() - 1) else { continue };
            let end = n + rest[n..].chars().next().map_or(0, char::len_utf8);
            if rest[..end].to_lowercase() == *tok && !rest[end..].chars().next().is_some_and(|c| c.is_alphanumeric()) {
                if !found.contains(id) {
                    found.push(*id);
                }
                break;
            }
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::mentioned;

    fn users() -> Vec<(i64, String)> {
        vec![(1, "Luca Ferri".into()), (2, "Sara Moretti".into()), (3, "Sara Bianchi".into()), (4, "Nicolò Neri".into())]
    }

    #[test]
    fn nome_intero_o_solo_nome_se_unico() {
        assert_eq!(mentioned("@Luca Ferri puoi guardare?", &users()), vec![1]);
        assert_eq!(mentioned("ciao @luca, e @Nicolò.", &users()), vec![1, 4]);
        // Due «Sara»: serve il cognome.
        assert_eq!(mentioned("@Sara vedi tu", &users()), Vec::<i64>::new());
        assert_eq!(mentioned("@Sara Bianchi e @sara moretti", &users()), vec![3, 2]);
    }

    #[test]
    fn non_sono_menzioni() {
        assert_eq!(mentioned("scrivi a luca@ditta.it", &users()), Vec::<i64>::new());
        assert_eq!(mentioned("@Lucas", &users()), Vec::<i64>::new());
        assert_eq!(mentioned("@Luca @Luca Ferri", &users()), vec![1]);
    }
}
