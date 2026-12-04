//! Dati di esempio caricati (a richiesta) alla prima configurazione.
//! Le date sono relative a oggi, così la demo è sempre "attuale".

use chrono::{Datelike, Duration, Local, NaiveDate};
use sqlx::SqlitePool;

use crate::{api::now, auth};

fn day(offset: i64) -> String {
    (Local::now().date_naive() + Duration::days(offset)).format("%Y-%m-%d").to_string()
}

/// Lunedì della settimana corrente + offset in giorni.
fn week_day(offset: i64) -> String {
    let today: NaiveDate = Local::now().date_naive();
    let monday = today - Duration::days(today.weekday().num_days_from_monday() as i64);
    (monday + Duration::days(offset)).format("%Y-%m-%d").to_string()
}

fn ts(offset_days: i64, hour: u32) -> String {
    format!("{}T{:02}:{:02}:00Z", day(offset_days), hour, (hour * 7) % 60)
}

pub async fn seed(db: &SqlitePool, admin_id: i64) -> anyhow::Result<()> {
    let mut tx = db.begin().await?;
    let a = admin_id;

    // --- Persone (senza password: l'amministratore la imposta da Impostazioni)
    let people = [
        ("Elena Conti", "elena.conti@easyflow.local", "planner", "Sviluppatrice full-stack senior"),
        ("Luca Ferri", "luca.ferri@easyflow.local", "member", "Cloud e infrastruttura"),
        ("Sara Moretti", "sara.moretti@easyflow.local", "member", "Supporto IT e operations"),
        ("Davide Rinaldi", "davide.rinaldi@easyflow.local", "member", "Backend e integrazioni"),
    ];
    let mut ids = vec![];
    for (name, email, role, title) in people {
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO users (name, email, role, title, password_hash) VALUES (?, ?, ?, ?, ?) RETURNING id",
        )
        .bind(name)
        .bind(email)
        .bind(role)
        .bind(title)
        .bind(auth::unusable_hash())
        .fetch_one(&mut *tx)
        .await?;
        ids.push(id);
    }
    let (elena, luca, sara, davide) = (ids[0], ids[1], ids[2], ids[3]);

    // --- Clienti
    let rossi: i64 = sqlx::query_scalar("INSERT INTO customers (name) VALUES ('Studio Rossi & Partners') RETURNING id")
        .fetch_one(&mut *tx)
        .await?;
    let bianchi: i64 = sqlx::query_scalar("INSERT INTO customers (name) VALUES ('Officine Bianchi Srl') RETURNING id")
        .fetch_one(&mut *tx)
        .await?;

    // --- Progetti
    let projects: [(i64, &str, &str, Option<i64>, i64, &str, Option<String>, Option<String>); 4] = [
        (1, "Modernizzazione backup cloud",
         "Migrare i backup del NAS on-premise di Studio Rossi su storage S3 offsite immutabile, con monitoraggio automatico degli agenti e test di ripristino verificati.",
         Some(rossi), luca, "active", Some(day(-5)), Some(day(16))),
        (2, "ERP Reporting v2", "API per l'export IVA e ottimizzazione dei PDF delle fatture.",
         Some(bianchi), elena, "active", Some(day(-14)), Some(day(10))),
        (3, "Hardening sicurezza e rete Q4", "Audit firewall, MFA obbligatoria, segmentazione VLAN.",
         None, a, "active", Some(day(-22)), Some(day(18))),
        (4, "Rinnovo Wi-Fi uffici Q1", "Sostituzione degli access point e VLAN ospiti.",
         None, a, "planned", None, None),
    ];
    for (id, name, desc, cust, owner, status, start, end) in projects {
        sqlx::query("INSERT INTO projects (id, name, description, customer_id, owner_id, status, start_date, end_date, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
            .bind(id).bind(name).bind(desc).bind(cust).bind(owner).bind(status).bind(start).bind(end).bind(ts(-25, 9))
            .execute(&mut *tx).await?;
    }
    for (p, title, date, done) in [
        (1, "Bucket S3 e IAM pronti", day(-2), true),
        (1, "Firma cutover in produzione", day(16), false),
        (2, "Rilascio export IVA", day(2), false),
        (3, "Chiusura audit firewall", day(10), false),
    ] {
        sqlx::query("INSERT INTO milestones (project_id, title, date, done) VALUES (?, ?, ?, ?)")
            .bind(p).bind(title).bind(date).bind(done)
            .execute(&mut *tx).await?;
    }

    // --- Lavori: (id, titolo, categoria, stato, priorità, owner, progetto, cliente, inizio, scadenza, stima, creato (giorni fa))
    type Row = (i64, &'static str, &'static str, &'static str, &'static str, Option<i64>, Option<i64>, Option<i64>, Option<i64>, Option<i64>, Option<f64>, i64);
    let items: Vec<Row> = vec![
        (118, "Documentare il runbook di escalation degli incidenti", "internal", "waiting", "low", Some(a), None, None, Some(-10), Some(12), None, 20),
        (119, "Dismissione connettore SOAP legacy", "development", "cancelled", "normal", Some(davide), None, None, Some(-25), Some(-13), Some(6.0), 30),
        (120, "Risolvere la scadenza del token SSO di Outlook per l'amministrazione", "assistance", "done", "high", Some(sara), None, Some(bianchi), Some(-7), Some(-6), Some(2.0), 8),
        (121, "Rinnovo licenze antivirus", "internal", "done", "normal", Some(sara), None, None, Some(-12), Some(-9), Some(3.0), 15),
        (122, "Sostituzione UPS sala server", "infrastructure", "done", "high", Some(luca), None, None, Some(-18), Some(-15), Some(6.0), 22),
        (127, "Revisione trimestrale del test di ripristino backup", "infrastructure", "planned", "normal", Some(luca), None, None, Some(7), Some(8), Some(3.0), 12),
        (129, "Configurare il bucket S3 immutabile offsite", "infrastructure", "planned", "normal", Some(a), Some(1), None, Some(-5), Some(7), Some(5.0), 10),
        (130, "Cutover degli agenti di backup su Linux e NAS", "infrastructure", "planned", "normal", Some(luca), Some(1), None, Some(9), Some(16), Some(10.0), 10),
        (131, "Endpoint API per l'export IVA", "development", "in_progress", "high", Some(elena), Some(2), None, Some(-6), Some(2), Some(12.0), 14),
        (132, "Webhook di alert verso il canale IT Ops", "development", "in_progress", "normal", Some(davide), Some(1), None, Some(-1), Some(9), Some(4.0), 6),
        (133, "Aggiornare il firmware del NAS e abilitare TLS 1.3", "infrastructure", "done", "normal", Some(luca), Some(1), None, Some(-6), Some(-2), Some(5.0), 9),
        (134, "Analizzare la lentezza dell'export PDF delle fatture", "development", "blocked", "high", Some(davide), Some(2), None, Some(-8), Some(-3), Some(6.0), 13),
        (135, "Refactor della coda di retry dei webhook", "development", "inbox", "normal", None, None, Some(bianchi), None, None, None, 11),
        (136, "Hardening delle regole firewall del DC di Milano", "infrastructure", "in_progress", "high", Some(a), Some(3), None, Some(-3), Some(3), Some(8.0), 9),
        (137, "MFA obbligatoria per tutti gli account amministrativi", "infrastructure", "planned", "normal", Some(sara), Some(3), None, Some(2), Some(10), Some(6.0), 9),
        (138, "Aggiornare la lista contatti SLA dei clienti", "assistance", "inbox", "normal", Some(sara), None, None, None, None, None, 8),
        (139, "Valutare un sensore di temperatura Zigbee per il rack", "infrastructure", "inbox", "low", Some(luca), None, None, None, None, None, 7),
        (140, "Segmentazione VLAN del laboratorio", "infrastructure", "planned", "normal", Some(luca), Some(3), None, Some(5), Some(14), Some(8.0), 7),
        (141, "Checklist di onboarding per i nuovi assunti", "internal", "inbox", "low", None, None, None, None, None, None, 5),
        (142, "Risolvere la connessione VPN di Studio Rossi", "assistance", "in_progress", "urgent", Some(a), None, Some(rossi), Some(-1), Some(0), Some(4.0), 1),
        (143, "Export CSV nel report giacenze di magazzino", "development", "inbox", "normal", None, Some(2), None, None, None, None, 3),
        (144, "Verificare i rinnovi dei certificati SSL del Q1", "infrastructure", "inbox", "normal", Some(a), None, None, None, None, None, 2),
        (145, "Driver della stampante di rete condivisa su macOS", "assistance", "inbox", "high", None, None, Some(rossi), None, None, None, 1),
        (146, "Ottimizzare le query del report di magazzino", "development", "planned", "normal", Some(elena), Some(2), None, Some(3), Some(9), Some(10.0), 6),
        (147, "Migrazione delle caselle condivise su Microsoft 365", "assistance", "planned", "normal", Some(sara), None, Some(bianchi), Some(1), Some(6), Some(6.0), 4),
        (148, "Cache della dashboard ERP", "development", "in_progress", "normal", Some(elena), Some(2), None, Some(-2), Some(4), Some(14.0), 5),
        (149, "Sostituzione access point piano terra", "infrastructure", "planned", "normal", Some(a), Some(4), None, None, None, Some(6.0), 4),
        (150, "Rilievo copertura Wi-Fi degli uffici", "infrastructure", "planned", "low", Some(luca), Some(4), None, None, None, None, 4),
    ];
    let project_customer = |p: Option<i64>| match p {
        Some(1) => Some(rossi),
        Some(2) => Some(bianchi),
        _ => None,
    };
    for (id, title, cat, status, prio, owner, project, cust, start, due, est, created) in items {
        let completed = match status {
            "done" | "cancelled" => Some(ts(due.unwrap_or(-1).min(-1), 17)),
            _ => None,
        };
        let desc = if id == 142 {
            "I contabili di Studio Rossi che lavorano da remoto non riescono ad aprire il tunnel WireGuard dopo l'aggiornamento firmware del router del provider. Verificare il clamping MTU, la risoluzione DNS dell'endpoint e l'accesso alla cartella condivisa della contabilità."
        } else {
            ""
        };
        let tags = match id {
            142 => r#"["vpn","wireguard"]"#,
            136 => r#"["firewall","sicurezza"]"#,
            129 => r#"["backup","s3"]"#,
            _ => "[]",
        };
        sqlx::query(
            "INSERT INTO work_items (id, title, description, category, status, priority, owner_id, project_id, customer_id,
                start_date, due_date, estimate_hours, tags, created_by, created_at, updated_at, completed_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(id).bind(title).bind(desc).bind(cat).bind(status).bind(prio).bind(owner).bind(project)
        .bind(cust.or_else(|| project_customer(project)))
        .bind(start.map(day)).bind(due.map(day)).bind(est).bind(tags).bind(a)
        .bind(ts(-created, 9)).bind(ts(-created.min(1), 11)).bind(completed)
        .execute(&mut *tx).await?;
    }

    // --- Attività (sotto-task e WBS per il Gantt)
    let tasks: Vec<(i64, i64, &str, Option<i64>, bool, Option<i64>, Option<i64>, i64, Option<i64>, bool)> = vec![
        // (id, lavoro, titolo, assegnatario, fatto, inizio, durata, %, predecessore, milestone)
        (1, 142, "Controllare NAT del router e port forward UDP 51820", Some(a), true, Some(-1), Some(1), 100, None, false),
        (2, 142, "Portare l'MTU del client WireGuard a 1380", Some(a), true, Some(-1), Some(1), 100, None, false),
        (3, 142, "Verificare il montaggio SMB dalla postazione del cliente", Some(sara), false, Some(0), Some(1), 0, Some(2), false),
        (4, 129, "Provisioning dei ruoli IAM S3", Some(a), true, Some(-5), Some(3), 100, None, false),
        (5, 129, "Configurare l'object lock immutabile", Some(a), false, Some(1), Some(4), 40, Some(4), false),
        (6, 130, "Deploy degli agenti su Linux e NAS", Some(luca), false, Some(9), Some(5), 0, Some(5), false),
        (7, 130, "Firma del cutover in produzione", Some(luca), false, Some(16), Some(0), 0, Some(6), true),
        (8, 131, "Schema dei tracciati IVA", Some(elena), true, Some(-6), Some(2), 100, None, false),
        (9, 131, "Endpoint e validazione", Some(elena), false, Some(-3), Some(4), 60, Some(8), false),
        (10, 131, "Test con il commercialista", Some(elena), false, Some(1), Some(2), 0, Some(9), false),
        (11, 136, "Audit delle regole esistenti", Some(a), true, Some(-3), Some(2), 100, None, false),
        (12, 136, "Applicare le nuove policy", Some(a), false, Some(0), Some(3), 30, Some(11), false),
    ];
    for (i, (id, item, title, who, done, start, dur, prog, pred, ms)) in tasks.into_iter().enumerate() {
        sqlx::query("INSERT INTO tasks (id, work_item_id, title, assignee_id, done, start_date, duration_days, progress, predecessor_id, is_milestone, position) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
            .bind(id).bind(item).bind(title).bind(who).bind(done).bind(start.map(day)).bind(dur).bind(prog).bind(pred).bind(ms).bind(i as i64)
            .execute(&mut *tx).await?;
    }

    sqlx::query("INSERT INTO collaborators (work_item_id, user_id) VALUES (142, ?), (131, ?), (134, ?)")
        .bind(sara).bind(davide).bind(elena)
        .execute(&mut *tx).await?;

    // --- Ore registrate (settimana corrente: offset dal lunedì; negativi = settimana scorsa)
    let today_off = (Local::now().date_naive().weekday().num_days_from_monday()) as i64;
    let entries: Vec<(i64, Option<i64>, i64, i64, f64, &str)> = vec![
        (136, Some(11), a, 0, 4.0, "Audit regole DC Milano"),
        (136, Some(12), a, 1, 3.0, "Nuove policy"),
        (129, Some(4), a, 0, 2.5, "Ruoli IAM"),
        (129, Some(4), a, 1, 1.5, "Ruoli IAM"),
        (142, Some(1), a, 1, 1.5, "Diagnosi NAT e MTU del router"),
        (142, None, sara, 1, 1.0, "Chiamata di test con il cliente"),
        (118, None, a, -4, 1.5, "Bozza runbook"),
        (131, Some(8), elena, -5, 4.0, "Analisi tracciati"),
        (131, Some(9), elena, 0, 2.0, "Endpoint"),
        (131, Some(9), elena, 1, 1.5, "Validazione"),
        (148, None, elena, 1, 3.0, "Cache Redis"),
        (134, None, davide, -3, 3.0, "Profiling"),
        (134, None, davide, 0, 1.5, "Attesa fornitore libreria PDF"),
        (132, None, davide, 1, 2.0, "Webhook"),
        (133, None, luca, -4, 3.0, "Firmware NAS"),
        (133, None, luca, -2, 2.5, "TLS 1.3"),
        (127, None, luca, 1, 1.0, "Preparazione checklist"),
        (120, None, sara, -6, 2.0, "Token SSO"),
        (147, None, sara, 0, 2.0, "Inventario caselle"),
        (122, None, luca, -15, 5.5, "Sostituzione UPS"),
        (121, None, sara, -9, 2.5, "Licenze"),
    ];
    for (item, task, user, off, hours, note) in entries {
        // Nella settimana corrente non si registrano ore nel futuro.
        let off = if off > today_off { today_off } else { off };
        sqlx::query("INSERT INTO time_entries (work_item_id, task_id, user_id, date, hours, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
            .bind(item).bind(task).bind(user).bind(week_day(off)).bind(hours).bind(note).bind(now())
            .execute(&mut *tx).await?;
    }

    sqlx::query("INSERT INTO comments (work_item_id, author_id, body, created_at) VALUES (142, ?, ?, ?)")
        .bind(a)
        .bind("Confermato: il provider ha cambiato l'MTU della WAN. Abbassato l'MTU del peer a 1380 e l'handshake ora riesce. Aspetto Sara per il test del montaggio SMB con l'utente Chiara.")
        .bind(ts(-1, 10))
        .execute(&mut *tx).await?;

    // --- Cronologia
    let acts: Vec<(i64, Option<i64>, Option<i64>, &str, &str, String)> = vec![
        (luca, None, Some(1), "project_created", "", ts(-25, 9)),
        (a, Some(129), None, "status", "planned", ts(-4, 15)),
        (luca, Some(133), None, "status", "done", ts(-2, 17)),
        (sara, Some(145), None, "created", "inbox", ts(-1, 9)),
        (a, Some(142), None, "commented", "", ts(-1, 10)),
        (davide, Some(134), None, "status", "blocked", ts(0, 8)),
        (elena, Some(131), None, "logged", "1.5", ts(0, 9)),
    ];
    for (actor, item, project, action, detail, at) in acts {
        sqlx::query("INSERT INTO activity (actor_id, work_item_id, project_id, action, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)")
            .bind(actor).bind(item).bind(project).bind(action).bind(detail).bind(at)
            .execute(&mut *tx).await?;
    }

    tx.commit().await?;
    Ok(())
}
