# EasyFlow

Gestione del lavoro per un piccolo team IT: backlog, lavori, progetti, timeline e Gantt, carico del team, timesheet e archivio.
Design dal progetto Stitch «EasyFlow», interfaccia in italiano.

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
- **Elementi creati offline**: hanno un id provvisorio (es. «EF-nuovo») che diventa quello definitivo dopo l'invio;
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
cargo run -p easyflow-server            # http://localhost:8080
```

Test (gli stessi che girano in CI su GitHub a ogni push e pull request):

```powershell
cd web; npm test; cd ..                # copia locale e sincronizzazione (vitest)
cargo test -p easyflow-server           # API, sincronizzazione, idempotenza, Gantt (richiede web/dist)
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
| `EASYFLOW_ADDR` | `0.0.0.0:8080` | Indirizzo di ascolto |
| `EASYFLOW_DB` | `data/easyflow.db` | File SQLite (creato se manca) |
| `EASYFLOW_SECURE_COOKIES` | spento | `1` quando il server è dietro HTTPS |
| `EASYFLOW_CORS_ORIGINS` | — | Altre origini web autorizzate a chiamare le API, separate da virgola. L'app desktop è già autorizzata |
| `TZ` | ora del sistema (`Europe/Rome` nell'immagine Docker) | Fuso orario per «oggi» e per le scadenze con l'ora |

## App desktop Windows

```powershell
cd desktop; npm install
npm run build        # compila web + app e crea gli installer in target\release\bundle\ (nsis e msi)
                     # serve la chiave di firma: $env:TAURI_SIGNING_PRIVATE_KEY = Get-Content <file .key> -Raw
npm run build:exe    # solo l'eseguibile: target\release\easyflow-desktop.exe
```

La prima creazione degli installer scarica gli strumenti NSIS e WiX usati da Tauri.

Al primo avvio l'app chiede l'**indirizzo del server** (es. `https://easyflow.miodominio.it`), verifica che risponda
EasyFlow e poi mostra l'accesso. Il server si può cambiare dalla schermata di accesso o da
*Impostazioni → Connessione e sincronizzazione* (i dati locali del server precedente vengono cancellati).

Sviluppo: `npm run dev` in `desktop/` avvia Vite e apre l'app su `http://localhost:5173`; in quel caso avvia il server
con `EASYFLOW_CORS_ORIGINS=http://localhost:5173`.

## Aggiornamenti

- **App desktop**: controlla le release GitHub 5 secondi dopo l'avvio e poi ogni 6 ore (anche a mano da
  *Impostazioni → Connessione e sincronizzazione → Controlla aggiornamenti*). Se c'è una versione nuova compare un
  avviso sotto la barra in alto con **Installa e riavvia**: l'app prova a inviare le modifiche in coda, scarica
  l'installer, lo installa senza domande e si riavvia. Le modifiche non ancora inviate restano sul PC e partono al
  riavvio. «Più tardi» nasconde l'avviso fino al prossimo avvio.
- **Come funziona**: il workflow di rilascio firma gli installer e pubblica nella release anche `latest.json`
  (versione, note, indirizzo e firma dell'installer NSIS). L'app lo legge da
  `https://github.com/EdoardoDevelop/easyflow/releases/latest/download/latest.json` e installa solo un file firmato
  con la chiave privata che corrisponde alla chiave pubblica in `desktop/src-tauri/tauri.conf.json`
  (`plugins.updater.pubkey`).
- **Chiave di firma**: la chiave privata va nel secret GitHub `TAURI_SIGNING_PRIVATE_KEY` (e, se ha una password, in
  `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`). Tenerne una copia sicura: **se si perde, le app installate non accettano più
  aggiornamenti** e vanno reinstallate a mano con una chiave nuova. Una chiave nuova si crea con
  `npx tauri signer generate -w <file .key>` in `desktop/`, poi la chiave pubblica va in `tauri.conf.json`.
- **PWA e browser**: l'interfaccia arriva dalla VPS. Ogni 10 minuti, e quando la finestra torna in primo piano, si
  controlla se la VPS serve una versione nuova; in quel caso l'avviso propone **Ricarica**. Lo schermo in ufficio si
  ricarica da solo.
- La prima versione con l'aggiornamento automatico (0.5.2) va installata a mano; dalle successive non serve più.
- **Scaricare l'app**: `https://<server>/scarica/windows` porta all'installer dell'ultima versione (copia
  `EasyFlow-setup.exe` caricata a ogni release). Il collegamento «Scarica l'app per Windows» è nella pagina di accesso
  e in *Impostazioni → Connessione e sincronizzazione* (solo da browser e PWA).

## Deploy su VPS (Docker)

Sulla VPS (Linux con Docker), con un record DNS del dominio che punta alla VPS e le porte 80/443 aperte:

```bash
git clone <repo> easyflow && cd easyflow
EASYFLOW_DOMAIN=easyflow.miodominio.it docker compose up -d --build
```

Caddy ottiene e rinnova da solo il certificato HTTPS. Il database sta nel volume `easyflow-data`.

**Backup** (copia coerente anche con il server acceso):

```bash
docker run --rm -v easyflow_easyflow-data:/data -v "$PWD":/backup alpine \
  sh -c 'apk add --no-cache sqlite >/dev/null && sqlite3 /data/easyflow.db ".backup /backup/easyflow-$(date +%F).db" \
         && tar -czf /backup/allegati-$(date +%F).tar.gz -C /data attachments 2>/dev/null; true'
```

Gli allegati dei lavori stanno nello stesso volume, nella cartella `attachments` accanto al database.

**Aggiornamento**: `git pull && docker compose up -d --build` (le migrazioni del database partono da sole).

## Collegamento a Claude (MCP)

Il server espone un endpoint MCP su `https://<server>/mcp` (HTTP «streamable», senza sessione). Ognuno crea una
**chiave personale** in Impostazioni → Collegamento a Claude: la chiave viene mostrata una volta sola, nel database
resta solo il suo hash SHA-256, e si può revocare in qualsiasi momento. Claude agisce a nome di chi ha creato la
chiave, con gli stessi permessi; le modifiche finiscono nel registro attività e arrivano agli altri con la
sincronizzazione. Con una chiave non si possono creare o revocare altre chiavi.

Claude Code:

```bash
claude mcp add --transport http --scope user easyflow https://<server>/mcp --header "Authorization: Bearer <chiave>"
```

claude.ai, app Claude per desktop e smartphone: Impostazioni → Connettori → Aggiungi connettore personalizzato con
l'indirizzo `https://<server>/mcp`, poi «Connetti» e accesso con email e password di EasyFlow. Il server fa da
server di autorizzazione OAuth 2.1: metadati in `/.well-known/oauth-protected-resource` e
`/.well-known/oauth-authorization-server`, registrazione automatica dei client (`/oauth/register`), pagina di
accesso (`/oauth/authorize`, codice + PKCE S256) e token (`/oauth/token`, accesso da 1 ora + rinnovo a rotazione).
Gli accessi compaiono come «accesso con login» tra le chiavi e si revocano da lì. L'indirizzo pubblico si ricava da
`Host`/`X-Forwarded-Proto`; si può fissare con `EASYFLOW_PUBLIC_URL`.

Inizio e scadenza dei lavori hanno un'ora facoltativa (`ora_inizio`, `ora_scadenza`, oppure «AAAA-MM-GG HH:MM» nella
data): senza ora il lavoro vale per tutta la giornata, con l'ora risulta scaduto appena l'ora è passata.
Un lavoro può essere ricorrente (`ricorrenza`: `frequenza` giornaliera/feriali/settimanale/mensile/annuale, `ogni`,
`giorni`, `giorno_del_mese`, `fino_al`): chiudendolo, `aggiorna_lavoro` restituisce anche la `prossima_occorrenza`.

Strumenti (26):

- **Riepiloghi**: `panoramica` (oggi, scaduti, in scadenza, in corso, bloccati, fermi, da smistare, senza
  responsabile, ore di oggi; per il team o una persona), `agenda` (giorno per giorno, con le ore e le attività del
  Gantt), `carico_team`, `riepilogo_cliente` (anagrafica, progetti, aperti, completati e ore con le note in un
  periodo), `ore_per_cliente`, `dettaglio_progetto` (avanzamento, scadenza, ore, traguardi, attività in ritardo).
- **Lavori**: `riferimenti`, `cerca_lavori` (anche per cliente, senza progetto, senza responsabile, fermi da N
  giorni), `dettaglio_lavoro`, `crea_lavoro`, `crea_lavori` (fino a 50, errori riga per riga), `aggiorna_lavoro`,
  `aggiorna_lavori` (stesse modifiche fino a 100 lavori), `aggiungi_commento`, `attivita_recenti`.
- **Attività e progetti**: `aggiungi_attivita` / `aggiorna_attivita` (dipendenze, traguardi, eliminazione),
  `crea_progetto`, `aggiorna_progetto`, `aggiungi_traguardo`, `aggiorna_traguardo`.
- **Ore e clienti**: `registra_ore`, `ore_registrate`, `modifica_ore` (correzione o eliminazione), `crea_cliente`,
  `aggiorna_cliente`.

Clienti e persone si possono indicare per nome (`cliente`, `responsabile`, `persona`: maiuscole, accenti e «Srl» non
contano, basta una parte del nome se è unica) e un titolo «Cliente: testo» indica il cliente come nell'app.

Prompt pronti (in Claude Code con `/`, su claude.ai dal menu del connettore): `rapporto_cliente`,
`riepilogo_settimana`, `pianifica_giornata`, `da_testo_a_lavori`, `chiusura_giornata`, `controllo_scadenze`.

## Schermo in ufficio

La pagina **`/schermo`** è pensata per un televisore o un monitor sempre acceso (es. 40" in open space), senza
nessuno che lo usa. Ruota da sola tra tre viste, con testo grande che si adatta alla risoluzione (1080p o 4K), tema
scuro e senza cursore:

- **Settimana del team**: da lunedì a venerdì (sabato e domenica solo se qualcosa inizia o scade nel fine settimana),
  una riga per persona con i lavori di cui è responsabile o collaboratore e le attività del Gantt sui lavori di altri;
  gli scaduti arrivano fino a oggi in rosso, c'è la linea di «adesso».
- **Oggi**: scadono oggi (in ordine di ora), in corso, scaduti, bloccati e in attesa.
- **Prossime scadenze**: i 14 giorni successivi, raggruppati per giorno.

Se una vista non entra in uno schermo viene divisa in più schermate (niente scorrimento). In alto ci sono orologio e
data; se i dati non arrivano da più di 5 minuti compare un avviso rosso. La pagina ricalcola «oggi» e gli scaduti ogni
15 secondi, si ricarica da sola quando sulla VPS c'è una versione nuova (e una volta a notte, alle 4) e chiede al
browser di non spegnere lo schermo (Wake Lock).

**Accesso**: un amministratore crea il collegamento in *Impostazioni → Schermi in ufficio*. È una chiave di **sola
lettura** (il server rifiuta ogni richiesta diversa da `GET`, l'endpoint MCP e il profilo), senza scadenza e
revocabile; nel database resta solo il suo hash. Il collegamento ha la forma `https://<server>/schermo#k=<chiave>`:
la chiave sta dopo il `#`, quindi non arriva nei log, e la pagina la toglie subito dall'indirizzo. Se lo schermo viene
revocato, il dispositivo cancella chiave e dati locali: la pagina `/schermo` mostra «Questo schermo è stato
scollegato» (con il pulsante per accedere con un utente), le altre pagine tornano all'accesso normale. La chiave è
legata all'amministratore che l'ha creata: se viene disattivato, lo schermo va ricollegato. Per scollegare a mano un
dispositivo: doppio clic sulla pagina schermo → «Scollega questo dispositivo».

**Configurazione da remoto** (per tutti gli amministratori): arriva con la sincronizzazione, quindi gli schermi la
applicano entro 30 secondi senza toccarli.

- *Impostazioni → Configurazione predefinita degli schermi*: vale per tutti gli schermi senza impostazioni proprie.
- *Impostazioni → Schermi in ufficio → «Impostazioni»* sulla riga di uno schermo: impostazioni proprie di quello
  schermo (stesso pannello); «Usa la configurazione predefinita» le toglie. «Ricarica» ricarica solo quello schermo.
- L'avviso predefinito compare anche sugli schermi personalizzati che non hanno un avviso loro; «Ricarica tutti gli
  schermi» vale per tutti.

Si può scegliere:

- Pagine attive, ordine di rotazione e durata di ciascuna.
- Settimana: giorni (lun–ven, lun–dom o automatico), persone da mostrare, riga «Non assegnati», attività su lavori di
  altri, giornata lavorativa per la linea di «adesso».
- Oggi: colonne da mostrare. Prossime scadenze: periodo (7–90 giorni).
- Aspetto: tema scuro o chiaro, dimensione del testo (70–160%), orologio.
- Avviso (una riga in alto) e ricarica degli schermi.
- «Anteprima» apre la pagina schermo con le modifiche non ancora salvate (`/schermo?config=…`).

La configurazione predefinita sta nelle impostazioni del workspace (chiave `display_config`, JSON), quella di un
singolo schermo in `api_tokens.display_config` (migrazione `0012`); la legge e la normalizza `web/src/lib/displayConfig.ts`.

**PC dello schermo (Windows)**:

1. Accesso automatico a Windows con un utente locale dedicato e risparmio energetico con «Spegni lo schermo» e
   «Sospensione» su *Mai*.
2. Un collegamento in `shell:startup` con il comando mostrato alla creazione dello schermo:
   `msedge.exe --kiosk "https://<server>/schermo#k=<chiave>" --edge-kiosk-type=fullscreen --no-first-run`.
   La modalità kiosk di Edge non conserva i dati alla chiusura, per questo il comando contiene il collegamento completo.
3. Per uscire dalla modalità kiosk: `Alt+F4`.

## Uso quotidiano

Pensato per sistemisti che lo usano tutto il giorno, anche dal telefono:

- **Telefono**: menu a scomparsa, moduli e pagine a una colonna, finestre che salgono dal basso.
- **Ricerca immediata** (`Ctrl K` o `/`): lavori per codice, titolo, host, tag, riferimento esterno o descrizione,
  progetti e clienti; senza testo mostra i lavori aggiornati di recente.
- **Scorciatoie** (`?` per l'elenco): `N` nuovo lavoro, `R` registra ore, `G` poi `D`/`M`/`B`/`L`/`T`/`S` per
  andare alle pagine, `Ctrl Invio` salva il modulo aperto.
- **Tutti i lavori**: viste rapide (miei, urgenti, scaduti, bloccati, senza responsabile), viste salvate sul
  dispositivo e selezione multipla per cambiare stato, priorità o responsabile a più lavori insieme.
- **Kanban** (*Tutti i lavori → Kanban*): «Raggruppa per» stato, priorità, scadenza o responsabile. Trascinando una
  scheda si cambia il campo della colonna (le colonne della scadenza sono solo da guardare); «Aggiungi lavoro» in
  cima a ogni colonna crea un lavoro già con quel valore; il cerchio sulla scheda lo chiude (con «Annulla»). Fuori
  dal raggruppamento per stato i completati degli ultimi 14 giorni restano chiusi in fondo alla colonna.
- **La mia giornata** (`/oggi`): ognuno sceglie con il sole ☀ (nel lavoro, nella Dashboard o dai suggerimenti) i
  lavori su cui concentrarsi oggi. L'elenco è personale, si sincronizza tra i propri dispositivi (anche offline) e
  riparte ogni giorno: quanto è rimasto aperto dai giorni prima viene riproposto, insieme ai propri lavori scaduti,
  in scadenza entro domani o in corso. Una riga «Cosa devi fare oggi?» crea un lavoro assegnato a sé e lo aggiunge.
- **Grafici del progetto**: nella scheda del progetto, stato dei lavori (barra con i numeri e gli scaduti) e lavori
  aperti per priorità e per responsabile.
- **Lavori**: campi *Host / asset* e *Riferimento esterno* (ticket di cliente o fornitore), descrizione e commenti
  in Markdown leggero (blocchi di codice con «Copia», link), **allegati** (anche incollando uno screenshot con
  `Ctrl V`, fino a 25 MB, solo online) e **timer** delle ore: fermandolo si apre «Registra ore» già compilato.
- **Lavori ricorrenti** (campo *Ripeti* nel modulo): ogni giorno, giorni feriali, ogni N settimane in giorni
  scelti, ogni N mesi (stesso giorno del mese; nei mesi corti l'ultimo) o ogni anno, con una data di fine facoltativa.
  Quando un lavoro ricorrente viene completato o annullato il server crea il successivo con le date spostate (stesse
  ore, responsabile, collaboratori, tag e attività da rifare); se lo si chiude in ritardo il successivo non cade mai
  prima di oggi. Nella scheda ci sono i collegamenti all'occorrenza precedente e alla successiva, negli elenchi
  l'icona ↻. Offline il successivo compare alla sincronizzazione.
- **Avanzamento e scadenze**: l'avanzamento di lavori e progetti si calcola sulle **attività** completate (un lavoro
  con 3 attività fatte su 5 è al 60%; un progetto somma le attività dei suoi lavori, un lavoro senza attività conta
  come una sola). La data di fine di un progetto è la sua **scadenza**: elenco progetti, scheda e Timeline mostrano
  quanto manca o da quanto è scaduta.
- **Timeline** in vista **Settimana, Mese, Semestre o Anno** (la scelta resta sul dispositivo), con colonne Scadenza e
  Avanzamento, barra del progetto fino alla scadenza riempita con l'avanzamento e filtro «Solo progetti» per
  vedere il portafoglio dell'anno a colpo d'occhio.
- **Conferme e annullamento**: messaggi brevi dopo il salvataggio; eliminazioni di lavori, attività e ore con
  «Annulla» per qualche secondo; le modifiche rifiutate dal server vengono segnalate subito.
- **Tema scuro** (menu utente → Tema), anche automatico secondo il sistema.
- **Piccole cose per cliente, senza progetto**: scrivendo `Talenti: cambio telefono interno 200` (nel backlog, nella
  vista «Da fare» dei clienti o come titolo di un nuovo lavoro) il lavoro viene creato per il cliente Talenti; un
  nome sconosciuto si può creare al volo. *Clienti → Da fare* raggruppa le cose aperte per cliente (di default solo i
  lavori senza progetto), con la spunta per chiuderle (e «Annulla») e una riga per aggiungerne altre.

## Ruoli

- **Amministratore**: gestisce persone, password e impostazioni.
- **Pianificatore**: può eliminare progetti e lavori e registrare ore per gli altri.
- **Membro**: lavora su lavori e progetti, registra le proprie ore.

## Da fare

- Flag «fatturabile» e approvazione dei timesheet (le opzioni sono salvate ma non ancora attive).
- Notifiche push dalla PWA e risoluzione guidata dei conflitti sullo stesso campo.
