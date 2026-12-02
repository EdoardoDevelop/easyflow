# TeamFlow

Gestione del lavoro per un piccolo team IT: backlog, lavori, progetti, timeline e Gantt, carico del team, timesheet e archivio.
Design dal progetto Stitch «TeamFlow», interfaccia in italiano.

Un solo database condiviso, sulla VPS, e più dispositivi che si sincronizzano con lui:

- **Server su VPS**: un unico binario Rust con API, database SQLite e interfaccia web, installabile come **PWA**
  (da Chrome/Edge: *Installa app*; da iPhone: *Condividi → Aggiungi alla schermata Home*).
- **App desktop Windows** (Tauri): la stessa interfaccia inclusa nell'eseguibile, collegata alla VPS indicata al primo avvio.

## Sincronizzazione e modalità offline

Ogni dispositivo (PWA o app desktop) tiene una copia dei dati in IndexedDB e lavora sempre su quella:

- **Letture**: istantanee e disponibili anche senza rete.
- **Modifiche**: applicate subito in locale e messe in coda; la coda viene inviata alla VPS appena c'è connessione
  (all'avvio, ogni 30 secondi, al ritorno della rete e subito dopo ogni modifica).
- **Download**: il server tiene un registro delle modifiche (`change_log`, alimentato da trigger SQLite);
  `GET /api/sync?since=N` restituisce solo le righe cambiate dopo il cursore N (o tutto, al primo accesso).
- **Nessun doppione**: ogni modifica in coda ha un `X-Mutation-Id`; se un invio viene ripetuto dopo un errore di rete,
  il server restituisce l'esito già registrato senza riapplicarla.
- **Elementi creati offline**: hanno un id provvisorio (es. «TF-nuovo») che diventa quello definitivo dopo l'invio;
  le modifiche successive allo stesso elemento vengono corrette in automatico.
- **Conflitti**: le modifiche mandano solo i campi cambiati, quindi due persone che toccano campi diversi non si
  disturbano; sullo stesso campo vale l'ultima arrivata al server. Le modifiche rifiutate (permessi, elemento
  cancellato da un collega…) compaiono in *Impostazioni → Connessione e sincronizzazione*.
- **Sempre online**: accesso, configurazione iniziale e gestione delle persone/password.

Lo stato è nella pastiglia in alto (Sincronizzato / Offline · N in coda / Errore). Il primo accesso su un dispositivo
richiede la rete. Uscendo dall'account i dati locali del dispositivo vengono cancellati (con avviso se ci sono modifiche
non inviate).

La PWA usa un service worker (`web/public/sw.js`) che salva solo l'interfaccia: le chiamate `/api` non passano mai
dalla cache. Il service worker richiede HTTPS (o `localhost`).

## Struttura

| Cartella | Contenuto |
|---|---|
| `server/` | Server Rust (Axum + SQLx/SQLite): API REST sotto `/api`, login con sessioni, interfaccia web incorporata nel binario |
| `server/migrations/` | Schema del database (applicato in automatico all'avvio) |
| `server/src/demo.rs` | Dati di esempio, caricabili alla prima configurazione |
| `web/` | Interfaccia React + TypeScript + Tailwind (Vite) |
| `web/src/lib/local/` | Copia locale (IndexedDB), coda delle modifiche e motore di sincronizzazione |
| `web/public/` | Manifest PWA, service worker e icone |
| `desktop/` | App Windows Tauri 2: include l'interfaccia di `web/` e si collega alla VPS |
| `Dockerfile`, `docker-compose.yml`, `deploy/` | Deploy su VPS con HTTPS automatico (Caddy) |

## Sviluppo sul PC

Servono Node 20+, Rust stable e (per Windows) i Visual Studio Build Tools con il workload C++.

```powershell
cd web; npm install; npm run build; cd ..
cargo run -p teamflow-server            # http://localhost:8080
```

Per lavorare sull'interfaccia con il ricaricamento automatico, lascia acceso il server e in un altro terminale:

```powershell
cd web; npm run dev                     # http://localhost:5173 (le chiamate /api vanno al server su 8080)
```

Al primo accesso compare **Configura il workspace**: si crea l'amministratore e, se vuoi, si caricano i dati di esempio
(4 colleghi senza password: gliela imposti da *Impostazioni → Persone e ruoli*).

Variabili del server:

| Variabile | Predefinito | Note |
|---|---|---|
| `TEAMFLOW_ADDR` | `0.0.0.0:8080` | Indirizzo di ascolto |
| `TEAMFLOW_DB` | `data/teamflow.db` | File SQLite (creato se manca) |
| `TEAMFLOW_SECURE_COOKIES` | spento | `1` quando il server è dietro HTTPS |
| `TEAMFLOW_CORS_ORIGINS` | — | Altre origini web autorizzate a chiamare le API, separate da virgola. L'app desktop è già autorizzata |
| `TZ` | ora del sistema (`Europe/Rome` nell'immagine Docker) | Fuso orario per «oggi» e per le scadenze con l'ora |

## App desktop Windows

```powershell
cd desktop; npm install
npm run build        # compila web + app e crea gli installer in target\release\bundle\ (nsis e msi)
npm run build:exe    # solo l'eseguibile: target\release\teamflow-desktop.exe
```

La prima creazione degli installer scarica gli strumenti NSIS e WiX usati da Tauri.

Al primo avvio l'app chiede l'**indirizzo del server** (es. `https://teamflow.miodominio.it`), verifica che risponda
TeamFlow e poi mostra l'accesso. Il server si può cambiare dalla schermata di accesso o da
*Impostazioni → Connessione e sincronizzazione* (i dati locali del server precedente vengono cancellati).

Sviluppo: `npm run dev` in `desktop/` avvia Vite e apre l'app su `http://localhost:5173`; in quel caso avvia il server
con `TEAMFLOW_CORS_ORIGINS=http://localhost:5173`.

## Deploy su VPS (Docker)

Sulla VPS (Linux con Docker), con un record DNS del dominio che punta alla VPS e le porte 80/443 aperte:

```bash
git clone <repo> teamflow && cd teamflow
TEAMFLOW_DOMAIN=teamflow.miodominio.it docker compose up -d --build
```

Caddy ottiene e rinnova da solo il certificato HTTPS. Il database sta nel volume `teamflow-data`.

**Backup** (copia coerente anche con il server acceso):

```bash
docker run --rm -v teamflow_teamflow-data:/data -v "$PWD":/backup alpine \
  sh -c 'apk add --no-cache sqlite >/dev/null && sqlite3 /data/teamflow.db ".backup /backup/teamflow-$(date +%F).db"'
```

**Aggiornamento**: `git pull && docker compose up -d --build` (le migrazioni del database partono da sole).

## Collegamento a Claude (MCP)

Il server espone un endpoint MCP su `https://<server>/mcp` (HTTP «streamable», senza sessione). Ognuno crea una
**chiave personale** in Impostazioni → Collegamento a Claude: la chiave viene mostrata una volta sola, nel database
resta solo il suo hash SHA-256, e si può revocare in qualsiasi momento. Claude agisce a nome di chi ha creato la
chiave, con gli stessi permessi; le modifiche finiscono nel registro attività e arrivano agli altri con la
sincronizzazione. Con una chiave non si possono creare o revocare altre chiavi.

Claude Code:

```bash
claude mcp add --transport http --scope user teamflow https://<server>/mcp --header "Authorization: Bearer <chiave>"
```

claude.ai, app Claude per desktop e smartphone: Impostazioni → Connettori → Aggiungi connettore personalizzato con
l'indirizzo `https://<server>/mcp`, poi «Connetti» e accesso con email e password di TeamFlow. Il server fa da
server di autorizzazione OAuth 2.1: metadati in `/.well-known/oauth-protected-resource` e
`/.well-known/oauth-authorization-server`, registrazione automatica dei client (`/oauth/register`), pagina di
accesso (`/oauth/authorize`, codice + PKCE S256) e token (`/oauth/token`, accesso da 1 ora + rinnovo a rotazione).
Gli accessi compaiono come «accesso con login» tra le chiavi e si revocano da lì. L'indirizzo pubblico si ricava da
`Host`/`X-Forwarded-Proto`; si può fissare con `TEAMFLOW_PUBLIC_URL`.

Inizio e scadenza dei lavori hanno un'ora facoltativa (`ora_inizio`, `ora_scadenza`, oppure «AAAA-MM-GG HH:MM» nella
data): senza ora il lavoro vale per tutta la giornata, con l'ora risulta scaduto appena l'ora è passata.

Strumenti: `riferimenti`, `cerca_lavori`, `dettaglio_lavoro`, `crea_lavoro`, `aggiorna_lavoro`, `aggiungi_commento`,
`aggiungi_attivita`, `aggiorna_attivita`, `registra_ore`, `ore_registrate`, `attivita_recenti`, `crea_cliente`.

## Ruoli

- **Amministratore**: gestisce persone, password e impostazioni.
- **Pianificatore**: può eliminare progetti e lavori e registrare ore per gli altri.
- **Membro**: lavora su lavori e progetti, registra le proprie ore.

## Da fare

- Allegati ai lavori (la sezione c'è nel design Stitch, non ancora implementata).
- Flag «fatturabile» e approvazione dei timesheet (le opzioni sono salvate ma non ancora attive).
- Notifiche push dalla PWA e risoluzione guidata dei conflitti sullo stesso campo.
