# EasyFlow: istruzioni per Claude

EasyFlow è la gestione del lavoro per un piccolo team IT (backlog, lavori, progetti, timeline/Gantt, carico del team,
timesheet, clienti, archivio). Interfaccia e messaggi **in italiano**; anche commenti e documentazione sono in italiano.
Panoramica per l'utente in `README.md`; stato attuale e prossimi passi in `HANDOFF.md`.

## Architettura

- **`server/`**: un unico binario Rust (Axum 0.8 + SQLx/SQLite + rust-embed). API REST sotto `/api`, interfaccia web
  incorporata nel binario (da `web/dist`, quindi **dopo ogni modifica all'interfaccia va ricompilato il server**).
  - `api.rs` (lavori, progetti, attività, ore, persone…), `sync.rs` (`GET /api/sync` + idempotenza `X-Mutation-Id`),
    `auth.rs` (sessioni, chiavi `efk_`, utente corrente), `attachments.rs` (allegati: file in `attachments/` accanto
    al database, solo online, non sincronizzati), `tokens.rs` (chiavi personali), `mcp.rs` (endpoint `/mcp`
    per Claude), `oauth.rs` (OAuth 2.1 per il connettore di claude.ai), `categories.rs`, `customers.rs`, `demo.rs`.
  - `migrations/NNNN_*.sql`: applicate da sole all'avvio. **Mai modificare una migrazione già distribuita**: se ne
    aggiunge una nuova con il numero successivo.
- **`web/`**: React 19 + TypeScript + Vite + Tailwind 4 + react-query. È anche la PWA (`web/public/sw.js`).
  - `src/lib/local/`: copia locale in IndexedDB (`replica.ts`), coda delle modifiche e sincronizzazione (`sync.ts`).
    Le letture e quasi tutte le modifiche passano dalla copia locale; quelle «solo online» sono in `networkOnly()` di
    `src/lib/api.ts` (accesso, setup, chiavi, gestione persone e categorie).
  - `src/pages/Display.tsx`: pagina `/schermo` per il televisore in ufficio (fuori dal `Layout`, misure in `em`
    che scalano con la finestra). Un dispositivo collegato con una chiave «schermo» vede solo questa pagina.
- **`desktop/`**: app Windows Tauri 2 che include `web/` e si collega alla VPS scelta al primo avvio.

## Regole importanti quando si modifica il codice

- **Interfaccia**: niente `confirm()`/`prompt()` del browser: si usano `ask`/`askText` (`components/confirm.tsx`),
  i messaggi `toast`/`undoable` (`components/toast.tsx`) e le finestre `Modal` (Esc chiude, Ctrl+Invio conferma).
  Le pagine devono funzionare anche sotto i 768 px (menu a scomparsa); colori solo dai token, così vale anche il
  tema scuro (`.dark` in `index.css`).

- **Server e copia locale devono validare allo stesso modo.** Ogni regola aggiunta in `api.rs` (campi, validazioni,
  effetti collaterali come togliere il responsabile dai collaboratori) va replicata in `web/src/lib/local/replica.ts`,
  altrimenti offline l'app accetta cose che il server poi rifiuta.
- **Campi nuovi su tabelle esistenti**: le righe già scaricate dai dispositivi non li hanno finché non cambiano. In
  `replica.ts` partire da un valore predefinito (es. `overlay({ nuovo_campo: null, ...cur }, b)`) e nei tipi TS
  dichiararli facoltativi (`campo?: … | null`).
- **Tabelle nuove da sincronizzare**: trigger su `change_log` (vedi `0002_sync.sql`), sezione in `sync.rs`, gestione in
  `replica.ts`.
- **Idempotenza** (`sync.rs`): le chiavi `X-Mutation-Id` valgono per utente (`<id utente>:<chiave>`) e vengono
  prenotate con un `INSERT` prima di eseguire la modifica; una richiesta con la stessa chiave ancora in corso riceve
  503 (il client la ritenta).
- **Lavori ricorrenti**: la regola è in `work_items.recurrence` (JSON) e la prossima occorrenza la crea **solo il
  server** alla chiusura del lavoro (`recurrence::spawn_next`, collegata con `recurrence_prev_id`, indice unico contro
  i doppioni). È l'unica eccezione voluta al «la copia locale fa come il server»: `replica.ts` valida la regola ma non
  crea l'occorrenza (un elemento creato come effetto collaterale non avrebbe un id provvisorio da rimappare), che
  arriva con la sincronizzazione. Validazione, prossima data e descrizione sono in `server/src/recurrence.rs` e
  `web/src/lib/recurrence.ts`, da tenere uguali (casi in `server/tests/fixtures/recurrence.json`).
- **Gantt**: le dipendenze sono fine → inizio (`predecessor_id`), solo nello stesso lavoro o nello stesso progetto,
  senza cicli. Quando la fine di un'attività si sposta, le successive non completate si spostano dello stesso numero
  di giorni (mai prima della fine del predecessore): `reschedule` in `api.rs` e in `replica.ts`, da tenere uguali.
- **Modifiche parziali**: il client manda con PATCH solo i campi cambiati; il server fonde la patch con la riga attuale
  (`merge`). Non rendere obbligatori i campi nelle PATCH.
- **Date** come stringhe `AAAA-MM-GG`, **ore** facoltative `HH:MM` in campi separati (`start_time`, `due_time`); il fuso
  è quello italiano (`TZ=Europe/Rome` nel container). Timestamp di sistema in UTC (`...Z`).
- **Permessi**: ruoli `admin`, `planner`, `member`. Le chiavi API e i token OAuth agiscono come l'utente ma non possono
  gestire altre chiavi (`/tokens` è solo per sessioni di login). Le chiavi «schermo» (`api_tokens.display = 1`) sono di sola
  lettura: `CurrentUser` rifiuta ogni metodo diverso da GET, quindi una API nuova è protetta senza fare nulla.
- **MCP** (`mcp.rs`, strumenti di riepilogo e prompt in `mcp/extra.rs`): gli strumenti chiamano l'API interna con l'header dell'utente, quindi rispettano gli stessi
  permessi. Nomi di strumenti e campi in italiano (`crea_lavoro`, `scadenza`, `ora_scadenza`…); quando si aggiunge un
  campo ai lavori va aggiunto anche a `ITEM_MAP`, allo schema e a `item_summary`.
- **Un lavoro** ha un responsabile (`owner_id`) più collaboratori (tabella `collaborators`); per «lavori di una persona»
  usare `involves()` di `web/src/lib/labels.ts`, non solo `owner_id`.
- Stile: Prettier a 140 colonne per `web/`. Rust: righe fino a circa 140 colonne come il codice esistente; non c'è un
  `rustfmt.toml`, quindi non lanciare `cargo fmt` su tutto il progetto (riformatterebbe file interi).

## Comandi

```powershell
cd web; npm install; npm run build; cd ..        # interfaccia (tsc + vite) -> web/dist
cargo build --release -p easyflow-server          # server con l'interfaccia incorporata
cargo run -p easyflow-server                      # http://localhost:8080
cd web; npm run dev                               # Vite su 5173, /api inoltrato a 8080
cd desktop; npm run build                         # installer NSIS/MSI in target\release\bundle\
```

Per provare senza toccare dati veri: `EASYFLOW_ADDR=127.0.0.1:18099 EASYFLOW_DB=<file di prova>.db` e
`target/release/easyflow-server.exe`. Su Windows il binario in esecuzione blocca la ricompilazione: fermarlo prima con
`taskkill /IM easyflow-server.exe /F`.

Prima di consegnare: `npm test` e `npm run build` in `web/` (test e tipi), `cargo test -p easyflow-server` e
`cargo build` senza warning; per modifiche all'interfaccia verificarla nel browser. Gli stessi controlli girano in CI
(`.github/workflows/ci.yml`) a ogni push su `main` e a ogni pull request.

## Test

- **Server** (`server/tests/api.rs`): database SQLite nuovo per ogni test, router chiamato senza rete. Coprono
  sincronizzazione iniziale e incrementale, cancellazioni con dipendenze, idempotenza (reinvio, chiavi per utente,
  richieste contemporanee), modifiche concorrenti, validazione, dipendenze del Gantt, schermo in ufficio.
- **Client** (`web/src/lib/local/*.test.ts`, vitest + happy-dom): copia locale (validazione e Gantt) e motore di
  sincronizzazione con un server finto in memoria (id provvisori, reinvio, rifiuti, cambio utente).
- **Ricorrenza**: `server/tests/fixtures/recurrence.json` (prossima data, validazione, descrizione) usato da
  `server/tests/api.rs` e `web/src/lib/recurrence.test.ts`.
- **Stessa validazione**: i casi di date, ore e intervalli sono in `server/tests/fixtures/validation.json` e li usano
  entrambi. Una regola nuova va aggiunta lì, in `api.rs` e in `replica.ts`.

## Nome

Fino alla 0.4.10 l'app si chiamava TeamFlow (repository `EdoardoDevelop/teamflow`); dalla 0.5.0 è EasyFlow e ogni
nome è stato cambiato, anche quelli interni (VPS, database, chiavi, identificativo dell'app desktop). Le migrazioni
già distribuite citano ancora TeamFlow nei commenti: restano così, perché non si modificano.

## Versioni e rilascio

- La versione sta in **due posti**: `Cargo.toml` (workspace) e `desktop/src-tauri/tauri.conf.json`. Aggiornarli insieme.
- Repository pubblico GitHub `EdoardoDevelop/easyflow`, branch `main`: mai committare indirizzi, accessi o dati della
  produzione (vanno in `VPS.local.md`).
- **Release GitHub**: un tag annotato `vX.Y.Z` (uguale alla versione) avvia `.github/workflows/release.yml`, che
  compila gli installer su Windows e pubblica la release con il messaggio del tag come testo:
  `git tag -a v0.4.8 -m "…novità…"` e poi `git push origin v0.4.8`. Il workflow si può rilanciare a mano su un tag
  esistente (Actions → Release → Run workflow) e in quel caso sostituisce gli installer.
- **Aggiornamento dell'app desktop**: il workflow firma gli installer (secret `TAURI_SIGNING_PRIVATE_KEY`) e pubblica
  `latest.json`; le app installate lo leggono dall'ultima release e si aggiornano (`web/src/lib/appUpdate.ts`,
  `components/UpdateBanner.tsx`, `plugins.updater` in `tauri.conf.json`). Quindi una release pubblicata arriva a
  tutti: niente release di prova (per quelle, «pre-release», che l'updater ignora). Non cambiare
  `plugins.updater.pubkey` senza una chiave privata nuova nel secret, altrimenti nessuna app si aggiorna più.
- **Build locale degli installer**: `tauri build` firma gli installer e senza la chiave privata si ferma. La chiave
  sta fuori dal repository (sul PC di Edoardo); per provare solo l'eseguibile basta `npm run build:exe`.
- **Installer**: li esegue Edoardo, non Claude. Dopo `npm run build` in `desktop/` basta mostrare il file
  `target\release\bundle\nsis\EasyFlow_<versione>_x64-setup.exe`.

## VPS (produzione)

Il repository è **pubblico**: indirizzo, accessi e procedura di aggiornamento della VPS di produzione stanno in
`VPS.local.md` nella cartella del progetto, ignorato da git (`*.local.md`). Leggerlo prima di qualsiasi intervento
sulla VPS; se manca su questo PC, chiederlo a Edoardo. Le regole che valgono sempre:

- **Non cancellare e non toccare nulla di ciò che c'è già sulla VPS** oltre ai container del progetto `easyflow` e alla
  sua cartella. Il database (volume Docker) non va mai ricreato o svuotato; backup prima di ogni aggiornamento.
- **Fine riga LF**: sqlx confronta la firma delle migrazioni già applicate con i file; con fine riga CRLF il server
  non parte («migration 1 was previously applied but has been modified»). Su Windows impacchettare con
  `git -c core.autocrlf=false -c core.eol=lf archive --format=tar.gz -o easyflow.tar.gz HEAD`.

## Sicurezza e dati

- Il repository è pubblico: niente dati di produzione nei commit (indirizzi della VPS, nomi di clienti veri, log).
- Mai salvare (in file, memoria o commit) password, token, chiavi API o cookie, nemmeno di prova; non ripeterli in chat.
- Nel database restano solo hash: password (argon2), chiavi e token (SHA-256).
- Non committare database (`*.db`), la cartella `data/` né file di prova con credenziali.
