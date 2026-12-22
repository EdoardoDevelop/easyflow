# EasyFlow: passaggio di consegne

Aggiornato al 22 dicembre 2026, versione **0.5.35** (l'app si chiamava TeamFlow fino alla 0.4.10): release desktop e immagine server 0.5.35 (dalla 0.5.35 risposte ai ticket con testo formattato (web/src/components/RichEditor.tsx, lib/richtext.ts: grassetto, colori, elenchi, collegamenti, immagini incollate) e firma delle email (lib/signature.ts, tabella user_signature, /api/signature e /api/zammad/desk/signature: del gruppo in Zammad, propria in html o nessuna, cambiabile per la singola email; Zammad non la aggiunge da solo ai messaggi via API), e avvio automatico dell'app desktop all'accesso a Windows (src-tauri/src/autostart.rs, chiave Run dell'utente, --hidden parte accanto all'orologio); dalla 0.5.34 «Collega a Claude» scrive anche in %LOCALAPPDATA%\Claude-Data\<pacchetto>, dove le versioni recenti di Claude per desktop dallo Store tengono claude_desktop_config.json, e c'è il pulsante «Verifica» che controlla installazione, file e registri di Claude; dalla 0.5.33 «Collega a Claude» trova la configurazione di Claude per desktop dello Store anche se il nome del pacchetto non inizia con claude_; dalla 0.5.32 vista ad albero nelle tabelle di Lavori, Da fare, Archivio e Progetto: `components/ItemPreview.tsx` (`ExpandButton` con attività fatte/totali, `ExpandAllButton`, `ItemPreview` con attività spuntabili e aggiungibili, descrizione, date, ore, ultimo commento; righe aperte ricordate con `useExpanded`); dalla 0.5.31 «Da fare» mostra solo le cose senza progetto e in fondo «Nei progetti», una riga per progetto apribile sul posto (anche il numero nel menu e la dashboard contano solo quelle sciolte); «Indietro» nella pagina del lavoro (`navigate(-1)`, da link diretto «Tutti i lavori»); filtri di Da fare, Archivio, Clienti, Team e ordinamento di Lavori in sessionStorage con `useSticky` (`lib/sticky.ts`); `MainScroll` in `components/Layout.tsx` riprende lo scorrimento tornando indietro e riparte dall'alto aprendo una pagina nuova; dalla 0.5.30 le chiamate dal connettore fuori dalla chat di EasyFlow (Claude per desktop, Claude Code) non chiedono conferma in EasyFlow per inserire e modificare, anche in «Chiede conferma» (`lib/ai/bridge.ts`); restano «Solo consigli» e il sì per email al cliente, note pubbliche ed eliminazioni; dalla 0.5.29 il ponte MCP dell'app desktop offre anche gli strumenti del server MCP (`lib/ai/serverTools.ts`: `tools/list` e `tools/call` su `POST /mcp` con il token di sessione, elenco in copia per l'offline, doppioni tolti in `toolsFor`), così «Collega a Claude» dà a Claude progetti, traguardi, attività, ore, clienti e panoramiche; nuovi strumenti dell'assistente `dettaglio_ticket`, `rispondi_ticket` (nota, email al cliente anche a tutti, telefonata) e `aggiorna_ticket`; `ToolDef.mustConfirm` chiede sempre il sì per email al cliente, note pubbliche ed eliminazioni, anche in «Fa da solo», con `confirmText` che mostra i destinatari; inviare email da Microsoft 365 non c'è (servirebbe Mail.Send); dalla 0.5.28 «Collega a Claude» nell'app desktop (Impostazioni → I tuoi collegamenti, `ai_claude_status`/`ai_claude_link` in `desktop/src-tauri/src/ai.rs`: EasyFlow tra i server MCP di Claude Code con `claude mcp add --scope user` e in `claude_desktop_config.json` di Claude per desktop, con il ponte `--mcp-bridge` e copie datate dei file), assistente nascosto se non è configurato (`lib/ai/configured.ts`: motore installato sul PC o collegato sul server, altrimenti niente menu, scheda in basso «Ore» e /assistente porta alle impostazioni), guida all'installazione di Claude Code, «Nuovo progetto…» sui lavori esistenti (`lib/newProject.ts`, anche per più lavori selezionati), anteprima degli schermi nella stessa finestra, promemoria «Cliente: cosa fare, categoria, priorità» sotto la riga veloce; dalla 0.5.27 menu di 8 voci con «Oggi» (giornata e team), schede in Lavori e Pianificazione, scaduti e urgenti da soli nella giornata, Timesheet giorno per giorno sul telefono, lavori creati e modificati in pagina senza finestra, riga veloce «Cliente: titolo, categoria, priorità», modifiche al volo nelle tabelle, token di Zammad unico anche a server spento (`GET /zammad/token`), logo vero sugli schermi; dalla 0.5.26 elenco dei ticket ordinabile per data di aggiornamento o apertura (`sortTickets` in `pages/Tickets.tsx`, scelta in localStorage `ticket-sort`), «Rispondi a tutti» nella risposta email (`replyAllCc` in `lib/zammad.ts`: A e Cc dell'ultima email del cliente meno mittente, caselle di Zammad `own_addresses` da `/api/v1/email_addresses` e indirizzi degli agenti), azienda davanti al titolo dei lavori sugli schermi in ufficio; dalla 0.5.25 verifica in due passaggi obbligatoria, `server/src/otp.rs`: TOTP a 6 cifre, segreto cifrato con la chiave del server, configurazione con codice QR al primo accesso (`/auth/login` e `/setup` rispondono `{otp: "setup"|"required"}` finché non arriva il codice giusto), codice anche nella pagina OAuth dei connettori, azzeramento dall'amministratore (`POST /users/{id}/otp-reset`) o all'avvio con `EASYFLOW_RESET_OTP=email`; la migrazione 0023 chiude tutte le sessioni; dalla 0.5.24 Claude Code parte con `--setting-sources project`, sul PC e nell'agente, così hook e plugin personali, come la memoria di EasyIsland, non entrano nell'assistente; PLAN_PROMPT e istruzioni non citano le fonti spente, come la posta; dalla 0.5.23 `/m365/context` legge le liste di To Do con `/me/todo/lists` senza `$select`: con `$select` Graph rispondeva 400 «Invalid request» e la Giornata consigliata diceva To Do non disponibile; dalla 0.5.22 `/m365/context` prova forme sempre più semplici delle richieste a Graph con `Graph::get_first`, filtra e ordina sul server, e gli errori dicono la parte (Calendario, To Do, Email) e il codice di Graph; nel riquadro Giornata consigliata i pulsanti sono solo icone su mobile; dalla 0.5.21 nessuna pagina scorre di lato su mobile: `main` con overflow-x nascosto, griglie responsive con `grid-cols-1`, `FilterSelect` che si accorcia; email non lette in `/m365/context` con `receivedDateTime` anche nel filtro, altrimenti Graph risponde 400; dalla 0.5.20 la riga sotto il titolo della chat apre `AiQuickPrefs` in `components/AiSettings.tsx`: modello, efficienza e modalità salvati subito; dalla 0.5.19 consumi di Claude Code nella chat, `lib/ai/usage.ts` e `components/ChatMeters.tsx`: anello del contesto, «N passi · Xk letti» sotto le risposte, limiti del piano 5h/7g dal `rate_limit_event` di ogni turno tenuti in `user_ai.limits` (`/api/ai/limits`, niente richieste ad Anthropic con il token); campo della chat più grande sul telefono, «Assistente» al posto di «Altro» nella barra in basso, filtri di «Tutti i lavori» in un pannello sul telefono, righe della settimana a tutta altezza nella modalità schermo, ticket senza scorrimento laterale; dalla 0.5.18 foto allegate nella chat con tutti i motori, `lib/ai/images.ts`: Claude Code in stream-json con le immagini, Antigravity con i file nella cartella; dalla 0.5.17 dettatura all'assistente con il microfono, `components/Dictate.tsx`; dalla 0.5.16 nella giornata entrano da soli i lavori nel calendario di oggi, To Do con giornata e rimasti, cliente davanti nel titolo di eventi e attività; dalla 0.5.15 conversazioni dell'assistente uguali su ogni dispositivo e rinominabili, giornata consigliata in una finestra; dalla 0.5.14 Claude Code e Antigravity anche sul server con l'account di ognuno, servizio `agente`; dalla 0.5.13 assistente personale con Claude via chiave API, Claude Code o Antigravity, giornata consigliata, ticket a server spento nell'app desktop, colori delle persone; dalla 0.5.12 schermo con «Panoramica» e «Tutti i lavori da fare»; dalla 0.5.11 aggiornamento del server dall'app: Impostazioni → Server, servizio systemd `deploy/updater`, immagine su ghcr.io). Regole di lavoro e comandi in `CLAUDE.md`, panoramica in `README.md`.

## Dove siamo

| Cosa | Stato |
|---|---|
| Codice | GitHub pubblico `EdoardoDevelop/easyflow`, branch `main` (primo commit = 0.4.1; il vecchio repository `teamflow` ha la stessa storia fino alla 0.4.10) |
| Produzione | VPS (indirizzo e procedura in `VPS.local.md`, fuori da git), container `easyflow-easyflow-1` + `easyflow-caddy-1`, 0.5.7 attiva (backup prima di ogni rilascio in `~/easyflow/backup`) |
| App desktop | Installer `target\release\bundle\nsis\EasyFlow_0.5.2_x64-setup.exe, anche nelle release GitHub; dalla 0.5.2 le app si aggiornano da sole` (lo installa Edoardo) |
| PWA | Dalla stessa URL della VPS (Chrome/Edge «Installa app», iPhone «Aggiungi alla schermata Home») |

## Cosa c'è già

- **Lavori**: stato, priorità, categoria (gestibili dalle impostazioni), cliente, progetto, stima/ore, tag, attività
  (con Gantt), commenti, registro attività. Un **responsabile più collaboratori**, che contano ovunque (Dashboard, Team,
  Timeline/Gantt, filtri «Persona», Claude). **Ora facoltativa** su inizio e scadenza (0.4.1): senza ora vale tutto il
  giorno, con l'ora il lavoro è scaduto appena l'ora è passata.
- **Viste**: Dashboard, Da fare (ex Backlog), Tutti i lavori (tabella/kanban), Progetti, Clienti, Timeline (Settimana / Mese
  / Semestre / Anno; per portafoglio, per persona, Gantt dettagliato), Team e carico, Timesheet, Archivio, Impostazioni.
- **Sincronizzazione e offline**: copia locale in IndexedDB, coda delle modifiche con id di idempotenza, download
  incrementale da `change_log`. Le modifiche rifiutate dal server compaiono nelle impostazioni.
- **Claude (MCP)** su `/mcp`: 26 strumenti in italiano e 6 prompt pronti (elenco nel README). Dalla 0.4.9
  riepiloghi (`panoramica`, `agenda`, `carico_team`, `riepilogo_cliente`, `ore_per_cliente`, `dettaglio_progetto`),
  modifiche a più lavori (`crea_lavori`, `aggiorna_lavori`), progetti e traguardi, correzione delle ore, clienti e
  persone indicati per nome e «Cliente: testo» nel titolo. Gli strumenti nuovi sono in `server/src/mcp/extra.rs`.
  - Claude Code: chiave personale creata in Impostazioni → Collegamento a Claude (verificato con la CLI vera).
  - claude.ai / app Claude su telefono: connettore personalizzato con login OAuth 2.1 (registrazione dinamica, PKCE,
    token da 1 ora con rinnovo a rotazione). Flusso completo provato in locale; metadati e 401 verificati sulla VPS.

- **Schermo in ufficio** (0.4.2): pagina `/schermo` a rotazione (settimana per persona, oggi/scaduti/bloccati,
  prossime scadenze) per un televisore senza interazione. Accesso con chiavi «schermo» di sola lettura create in
  Impostazioni → Schermi in ufficio (colonna `api_tokens.display`, migrazione `0008`). Dettagli nel README.

- **Revisione 0.4.2**: validazione di date e ore identica tra server e copia locale (date impossibili, anni
  bisestili); idempotenza legata all'utente e con prenotazione atomica; Gantt con frecce delle dipendenze, blocco
  dei cicli, ricalcolo a catena delle attività successive e Gantt anche per un singolo lavoro (`/gantt?lavoro=ID`);
  test automatici del server e del client e workflow CI.

- **UX per sistemisti** (0.4.3): uso da telefono, ricerca immediata e scorciatoie, viste rapide e azioni su più
  lavori, campi host e riferimento esterno (migrazione `0009`), Markdown, allegati (migrazione `0010`, file in
  `attachments/` accanto al database, solo online), timer delle ore, messaggi di conferma con «Annulla», tema scuro.
  Dettagli in «Uso quotidiano» del README.

- **Lavori ricorrenti** (0.4.4): campo «Ripeti» (giornaliera, feriali, settimanale con giorni scelti, mensile,
  annuale, ogni N, fino al…). Alla chiusura il server crea l'occorrenza successiva con date spostate, ore,
  responsabile, collaboratori, tag e attività da rifare (migrazione `0011`: `recurrence`, `recurrence_prev_id`).
  Anche da Claude (campo `ricorrenza` di `crea_lavoro`/`aggiorna_lavoro`). Nasce dal confronto con Microsoft
  Planner: le altre mancanze principali sono sotto in «Prossimi passi».

- **Avanzamento sulle attività e scadenze** (0.4.5): percentuale di lavori e progetti calcolata sulle attività
  completate (`web/src/lib/progress.ts`, dai campi `tasks_total`/`tasks_done` già presenti, nessuna migrazione), la
  fine del progetto mostrata come «Scadenza» con giorni mancanti o di ritardo, Timeline Settimana / Mese / Semestre /
  Anno (intestazione per mesi nelle viste lunghe) con colonne Scadenza e Avanzamento e filtro «Solo progetti».

- **Schermi gestiti da remoto** (0.4.6): configurazione unica per tutti gli schermi in Impostazioni → Configurazione
  degli schermi (pagine, durate, persone, colonne, periodo, tema, testo, orologio, avviso, ricarica), salvata nelle
  impostazioni (`display_config`) e applicata dagli schermi con la sincronizzazione. Chiave revocata: il dispositivo
  cancella chiave e dati e torna all'accesso (prima restava bloccato in modalità schermo).

- **Assistente** (0.5.13): pagina `/assistente` (chat, conversazioni salvate in
  IndexedDB sul dispositivo, «Giornata consigliata» in cima e nella Dashboard) e Impostazioni → Assistente, tutto
  personale: chiave di Claude (`server/src/ai.rs`, migrazione 0019 `user_ai`, cifrata come i token di Zammad, mai
  restituita), modalità (Solo consigli / Chiede conferma / Autonomo), modello (Opus 5.5 predefinito, Sonnet 5.5, Haiku
  5.5, Fable 5.2), efficienza (`output_config.effort`), fonti, «Cosa deve sapere di te», assistente come pagina iniziale
  (la Dashboard va su `/dashboard`). Il ciclo con gli strumenti gira nel client (`web/src/lib/ai/`: `tools.ts` lavora
  sulla copia locale con le stesse regole dell'interfaccia, `agent.ts` con `@anthropic-ai/sdk`, caricato solo con la
  pagina). Strada: `POST /api/ai/v1/messages` (il server aggiunge la chiave e inoltra lo streaming; CORS ammette
  `anthropic-version`/`anthropic-beta`); a server spento, direttamente a Claude con la copia della chiave che la persona
  ha scelto di tenere sul dispositivo (localStorage). Calendario, email non lette e To Do da `GET /api/m365/context`
  (email solo con `m365_mail` = 1 in Integrazioni → Microsoft 365 e permesso `Mail.Read` in Entra ID; chi era già
  collegato deve ricollegarsi). Ticket e Microsoft 365 hanno una copia sul dispositivo per quando il server è spento.
  Test del server con un finto Claude (`assistente_chiave_preferenze_e_inoltro`); anteprima con un finto Claude in
  streaming. Da provare con una chiave vera, anche la strada diretta a server spento.
- **Conversazioni uguali ovunque** (0.5.15): sul server (`ai_chats`, `GET/PUT/DELETE /api/ai/chats[/{id}]`, vince
  `updated` più recente, le tolte restano come `deleted`) con la copia sul dispositivo e una coda di modifiche
  (`ai_chats_pending_<uid>`) per la VPS spenta; `syncChats` all'apertura, ogni minuto e tornando sulla pagina.
  Rinomina dalla lista e dal titolo. Giornata consigliata: una al giorno per persona (`user_ai.plan`, `/api/ai/plan`),
  in una finestra dal pulsante «Giornata consigliata» nella chat e in «La mia giornata» (`DayPlanButton`); non più
  dentro la chat.
- **Motori dell'assistente sul server** (0.5.14): Claude Code e Antigravity anche dal
  browser e dal telefono, con l'account di ognuno, come in EasyMemory. Servizio `agente` nei compose (`agente/`:
  `servizio.mjs` adattato da EasyMemory, solo claude e agy; immagine `ghcr.io/edoardodevelop/easyflow-agente`, fatta
  dalla release). `server/src/agente.rs`: account sigillati in `user_ai_engine` (Claude Code: codice di
  `claude setup-token`; agy: `agy login --no-browser` nel contenitore, collegamento di Google e codice incollato),
  turno `POST /api/ai/turn` in righe JSON, server MCP `POST /api/ai/mcp` con gettone del turno: ogni `tools/call` torna
  al client nel flusso (`tool`) e il client risponde con `POST /api/ai/turn/tool`, quindi strumenti e conferme sono
  quelli della chat (`web/src/lib/ai/cli.ts`). Segreto creato dall'agente nel volume `agente-segreto`. App desktop: il
  programma del PC se c'è, altrimenti il server. L'updater aggiorna anche l'agente. Sulla VPS serve un passo una volta
  sola (deploy/NUOVA-VPS.md, 8.3). Provati: test `assistente_motori_sul_server_e_strumenti_dal_client` (finto agente,
  strumento eseguito dal client) e il servizio che parte; non ancora un turno vero nel contenitore (manca Docker qui).
- **Motori del PC per l'assistente** (stesso rilascio, solo app desktop): Impostazioni → Assistente → Motore: «Claude
  (chiave API)», «Claude Code» (`claude -p`, abbonamento della persona) o «Antigravity (agy)» (`agy --print`, account
  Google), come in EasyIsland: un processo per turno, `stream-json`, sessione ripresa (`--resume` / `--conversation`),
  modello ed efficienza (`--model`, agy `--effort`, Claude Code `effortLevel` in `--settings`).
  `desktop/src-tauri/src/ai.rs`. I dati arrivano da un ponte MCP dell'app: 127.0.0.1, porta e chiave casuali in
  `%APPDATA%\EasyFlow\mcp-bridge.json`; il motore lancia `EasyFlow.exe --mcp-bridge` (stdio ↔ ponte), l'app gira
  ogni `tools/call` all'interfaccia (evento `ai-tool-call`, `web/src/lib/ai/bridge.ts`), che usa gli stessi strumenti
  e conferme della chat sulla copia locale: funziona anche a VPS spenta. Claude Code parte con `--strict-mcp-config`,
  `dontAsk`, solo `mcp__easyflow` permessi e cartella vuota `%APPDATA%\EasyFlowssistente`. Antigravity non ha
  un'opzione per un turno: «Collega EasyFlow ad Antigravity» fa `agy mcp add easyflow <exe> --mcp-bridge` dopo una
  copia datata di `~/.gemini/config/mcp_config.json`. Provati: il ponte con un finto EasyFlow e un turno vero di
  Claude Code (Haiku) che ha chiamato lo strumento; non ancora l'app desktop intera né agy.
- **Menu e usabilità** (da pubblicare, dopo la 0.5.26): menu di 8 voci in `components/Layout.tsx` (`NAV`): «Oggi» (`/`,
  `pages/MyDay.tsx`: giornata in alto, sotto la panoramica del team `TeamOverview` di `pages/Dashboard.tsx`, apribile,
  `ef_oggi_team`; `/dashboard` porta a `/oggi`), Da fare, Lavori (schede Attivi/Archivio), Clienti, Ticket,
  Pianificazione (schede Progetti, Timeline/Gantt, Team: `SectionTabs`), Timesheet, Impostazioni. Nella giornata entrano
  da soli i propri lavori scaduti, in scadenza oggi o urgenti (`pressing` in `lib/myDay.ts`). Nuovo lavoro senza scelta
  dello stato (`WorkItemForm`: Pianificato se ha persona o date, altrimenti Da fare). Timesheet sul telefono giorno per
  giorno con «− / +» di mezz'ora (`PhoneDay`). Telefono: campi a 16px con `pointer: coarse`, niente lampo al tocco,
  `touch-action: manipulation`, pressione visibile sui pulsanti, `theme-color` uguale all'intestazione, categorie
  attenuate nel tema scuro (`.cat-pill`). Gli stati restano 7 per scelta di Edoardo.
- **Niente finestra per i lavori** (stesso rilascio): «Aggiungi lavoro» apre la pagina `/lavori/nuovo`
  (`NewWorkItemPage` in `components/WorkItemForm.tsx`); `openWorkItem` con un `id` apre la pagina del lavoro, dove ora
  si cambiano al volo anche titolo, categoria, cliente, progetto e ripetizione. Riga veloce: «Cliente: titolo,
  categoria, priorità» (`lib/quickOptions.ts`), con suggerimenti dopo la virgola e errore per nomi sconosciuti; con un
  cliente sconosciuto il pulsante «Aggiungi» apre la scelta «Crea cliente e aggiungi» / «Aggiungi». Tabelle: titolo,
  categoria e cliente si cambiano sul posto (`TitleCell`, `CategoryCell`, `CustomerCell` in `components/InlineEdit.tsx`),
  anche in Scadenze, nella pagina del progetto e (responsabile, stato) nell'elenco dei progetti.
- **Ticket a server spento** (stesso rilascio): `web/src/lib/zammadDirect.ts` risponde alle rotte `/zammad/…` come il
  server quando la VPS non risponde e sul dispositivo c'è l'accesso diretto. Un solo token: l'app desktop tiene in
  localStorage la copia di quello collegato sul server (`GET /zammad/token`, solo alla persona con una sessione),
  rinnovata da `followServer` a ogni risposta di `/zammad/status` e tolta allo scollegamento o all'uscita. Funziona nell'app desktop (`tauri-plugin-http`
  ~2.7, chiamate da Rust): dal browser Zammad non ammette l'intestazione `Authorization` nel CORS. Creare lavori da un
  ticket e collegare/scollegare restano solo col server.
- **Panoramica e Tutti i lavori da fare sullo schermo** (0.5.12): due pagine nuove in `Display.tsx`
  (`overviewScreens`, `allScreens`), chiavi `panoramica` e `lavori` in `displayConfig.ts`, opzione `all.group`
  (persona, stato, cliente). Contano tutti i lavori aperti, compresi i «Da fare» senza data, che le altre pagine
  escludono. Sugli schermi già configurati compaiono in fondo alla rotazione, attive.
- **Impostazioni per singolo schermo** (0.4.7): ogni schermo può avere la sua configurazione (Impostazioni → Schermi
  in ufficio → «Impostazioni»), altrimenti usa quella predefinita; «Ricarica» del singolo schermo (migrazione `0012`,
  colonne `display_config` e `display_reload` in `api_tokens`, inviate allo schermo in `display_screen` della sync).

- **Piccole cose per cliente** (0.4.8): «Cliente: testo» riconosce il cliente (`lib/customerPrefix.ts`) nel backlog,
  in «Nuovo lavoro» e in *Clienti → Da fare*, la vista con le cose aperte raggruppate per cliente. Solo interfaccia:
  sono lavori normali, nessuna migrazione.

- **«Da fare» e Zammad** (0.5.8): il Backlog si chiama «Da fare» (`/da-fare`, il
  vecchio `/backlog` reindirizza; stato `inbox` = «Da fare»), con vista a elenco o per cliente; la linguetta «Da fare»
  dei Clienti è stata assorbita qui. Scrivendo una cosa da fare compaiono i clienti che iniziano così
  (`suggestCustomers`). Zammad (`server/src/zammad.rs`, migrazione 0016): l'amministratore imposta indirizzo e gruppo
  predefinito in Impostazioni → Zammad, ognuno collega il proprio token (`ticket.agent`), verificato e salvato cifrato
  (AES-256-GCM, chiave nel file `easyflow-secret.key` accanto al database: se si perde, ognuno ricollega il token).
  «Da Zammad» nella pagina Da fare crea una cosa da fare o un lavoro da un ticket; se l'organizzazione non
  corrisponde a un cliente (confronto senza forma societaria) chiede se associarla o crearla e salva la scelta
  (`zammad_orgs`). Nella pagina del lavoro: «Crea ticket» (prima nota interna, nessuna email al cliente), «Collega a un
  ticket», «Scollega». Ogni minuto il server controlla i ticket collegati: messaggi nuovi → commenti, ticket chiuso →
  lavoro completato; commenti nuovi → note interne (col token di chi scrive, altrimenti del responsabile e altri),
  lavoro completato → ticket chiuso. Niente webhook. Test con un finto Zammad in `server/tests/api.rs`.
- **Aggiornamento del server dall'app** (0.5.11): Impostazioni → Server (admin),
  `server/src/update.rs` (ultima release da GitHub con cache di un'ora, richiesta in `<dati>/update/request`,
  preferenze in `update/config`, `GET /api/version` pubblico). Il lavoro lo fa `deploy/updater/easyflow-update.sh`
  (systemd, ogni minuto, come root): backup + integrità, pull di `ghcr.io/edoardodevelop/easyflow:<v>` (job
  `server-image` del workflow Release), retag come immagine del compose, `up -d --no-build`, controllo di
  `/api/version`, altrimenti ritorno a immagine e database di prima. Provato con container finti e un registry locale.
  Il pacchetto su ghcr.io deve essere **pubblico**. Installazione in `deploy/NUOVA-VPS.md` §8.2.
- **Modalità VPN dell'app desktop** (0.5.10): Impostazioni → Questo dispositivo,
  spenta di serie, salvata per dispositivo (`ef_vpn`). Accesa, quando il server non risponde compare «Collega VPN»
  (barra in alto e schermata «Server non raggiungibile»): `desktop/src-tauri/src/vpn.rs` avvia OpenVPN GUI
  (`--command connect` se già aperto, altrimenti `--connect <profilo>.ovpn`) o OpenVPN Connect
  (`--connect-shortcut=<id>`, oppure apre solo il programma) e l'interfaccia riprova ogni 3 secondi per un minuto.
  EasyFlow non contiene una VPN. Da provare su un PC vero con i due client. I link esterni dell'app desktop si aprono
  nel browser di sistema (plugin opener, `web/src/lib/external.ts`).
- **Impostazioni in sezioni** (0.5.9): menu a sinistra (`?sezione=`), personali
  (Profilo con nome/email/mansione/password/tema, I tuoi collegamenti, Questo dispositivo) e del team (Generali,
  Persone e ruoli, Categorie, Integrazioni e Schermi solo per gli amministratori). I vecchi link `#connessione` e
  `#profilo` portano alla sezione giusta.
- **Microsoft 365** (0.5.9): `server/src/m365.rs`, migrazione 0017. L'amministratore
  registra EasyFlow in Entra ID (Integrazioni: tenant, ID applicazione, segreto cifrato; la scheda mostra l'URI di
  reindirizzamento `…/api/m365/callback` e i permessi delegati `Calendars.ReadWrite`, `Tasks.ReadWrite`, `User.Read`,
  `offline_access`, con consenso amministratore). Ognuno collega il proprio account (codice + PKCE, finestra di
  Microsoft, token di aggiornamento cifrato). Ogni 2 minuti: lavori propri o da collaboratore con una data ↔ eventi
  (categoria «EasyFlow», spostamenti in Outlook riportati su date e ore); elenco To Do «EasyFlow» con le proprie cose
  da fare (stato `inbox`, responsabile) e la giornata di oggi (importanti), spunta → completato, titolo e scadenza nei
  due sensi, attività scritte nell'elenco → nuove cose da fare. Se cambiano le due parti insieme vince EasyFlow;
  quello tolto in Outlook/To Do non torna finché il lavoro non cambia. Test con un finto Microsoft in
  `server/tests/api.rs`; da provare con il tenant vero (date di To Do: euristica sulla mezzanotte in `task_due`).
- **Ticket di Zammad nel programma** (0.5.8): pagina «Ticket» (`/ticket`, tasti G K,
  nel menu solo se c'è l'indirizzo di Zammad) con le viste dell'agente e i conteggi, ricerca, e il ticket
  (`/ticket/:id`): conversazione con immagini e allegati (letti dal server col token, immagini esterne mai caricate,
  citazioni ripiegate), risposta come nota interna / email al cliente (con conferma) / telefonata, con allegati,
  risposte pronte (moduli di testo di Zammad), minuti contabilizzati e, se il ticket è collegato, le ore nel
  timesheet del lavoro; stato con «in attesa fino al», priorità, gruppo, responsabile (quelli ammessi dal gruppo,
  `form_meta`), «Prendilo tu», «Chiudi», titolo modificabile, tag, ticket simili, cronologia, unione; nuovo ticket
  con ricerca o creazione del cliente di Zammad. Server: `server/src/zammad_desk.rs` (rotte `/zammad/desk/…`), con
  il client di `zammad.rs`. Bozze della risposta salvate nel browser. Prove: test unitari e il finto Zammad
  dell'anteprima; manca un test d'integrazione delle rotte `desk` e la prova con il Zammad vero.

- **Menzioni e notifiche push** (0.5.7): «@Nome Cognome» (o solo «@Nome» se è unico) in un commento registra
  un'attività `mentioned` (dettaglio = id della persona), stessa regola in `server/src/mentions.rs` e
  `web/src/lib/mentions.ts`; casella con suggerimenti `components/MentionInput.tsx`, menzioni evidenziate (`Markdown
  highlight`). **Web Push** (`server/src/push.rs`, migrazione `0015`): iscrizioni in `push_subscriptions`, chiave VAPID
  generata al primo uso in `push_state` (mai in `settings`, che è leggibile da tutti), `GET /api/push/key`,
  `POST /api/push/subscriptions` e `/api/push/unsubscribe` (solo verso i servizi push noti: Google, Apple, Microsoft,
  Mozilla). Un compito in sottofondo ogni 15 s legge le attività nuove e manda gli stessi avvisi del campanello; alle
  8 il promemoria delle scadenze. Cifratura RFC 8291 provata sull'esempio dell'RFC; Google risponde 201. Nel browser,
  con le push accese, l'app non ripete le notifiche (`Seen.push`); il service worker non le mostra se EasyFlow è in
  primo piano. App desktop: chiudendo la finestra resta nell'area di notifica (`tray-icon`, `single-instance`), da lì
  «Esci da EasyFlow». iPhone: push solo con la PWA aggiunta alla schermata Home.

- **Usabilità** (0.5.6): stato, priorità, responsabile e scadenza si cambiano dalla cella in Tutti i lavori e nel
  Backlog (`components/InlineEdit.tsx`); ogni cambio rapido passa da `changeItems` di `lib/undo.ts`, che salva in un
  colpo solo (`api.batch` → `localMutateMany` in `sync.ts`: un ricalcolo e un salvataggio per tutto il gruppo) e
  mostra «Annulla» (non per la chiusura di un ricorrente: il prossimo lo crea il server). **Viste salvate** personali:
  migrazione `0014` (tabella `saved_views`, trigger nel `change_log` come entità `saved_views`), `GET/PUT /api/views`
  (l'elenco intero sostituisce il precedente), elenco completo in `/api/sync` (`saved_views`), copia locale in
  `replica.ts`; quelle vecchie in `localStorage` (`ef_views`) vengono importate una volta; anche in Ctrl K.
  **Avvisi** (`lib/notify.ts`, `components/Notices.tsx`): calcolati dalla cronologia locale (assegnazioni, commenti
  e cambi di stato fatti da altri sui propri lavori, promemoria del giorno con le scadenze), letti/notificati per
  dispositivo in `localStorage`; notifiche del sistema solo ad app aperta (browser via service worker con
  `notificationclick` in `sw.js`, desktop con `tauri-plugin-notification`). Scorciatoie mostrate (N, ?, «G poi …»),
  `Empty` con titolo e pulsante, barra in basso sul telefono (`BottomBar` in `Layout.tsx`). Pagine Lavoro, Tutti i
  lavori (gruppi per stato/priorità/scadenza/persona), Dashboard, Progetti e Clienti ridisegnate con icone e colori.

- **Più rapidi e più leggibili** (0.5.5): eliminare un lavoro, un'attività, delle ore o una milestone chiede conferma
  (`ask()` di `confirm.tsx`) e poi elimina subito: prima `undoable()` aspettava 6 secondi. Le modifiche non aspettano
  più il ricaricamento delle viste (`useAction` non attende `invalidateLocal`), e le query che leggono dalla rete
  (`meta: { network: true }`: allegati, chiavi, schermi) non vengono ricaricate a ogni modifica. Modulo del lavoro a
  sezioni con icona colorata (`FormSection`, toni `TONE` in `ui.tsx`), icona su ogni campo (`Field icon`), stato,
  priorità e categoria come pulsanti colorati (`ChoiceChips`); nuovi toni `violet` e `teal` in `index.css`,
  «Pianificato» viola e «In corso» blu, simbolo su ogni priorità (`PRIORITY_ICON`).

- **Idee da Planner** (0.5.4, da una copia locale di Microsoft Planner: ripresa la logica, non il codice né il marchio):
  Kanban con «Raggruppa per» (`lib/kanban.ts`), «Aggiungi lavoro» in ogni colonna e cerchio per chiudere
  (`CompleteCheck.tsx`); **La mia giornata** (`/oggi`, `lib/myDay.ts`, `MyDayButton.tsx`): migrazione `0013`
  (tabella `my_day` per persona e lavoro, con trigger nel `change_log` come entità `my_day`), API `/api/my-day`,
  elenco completo in ogni risposta di `/api/sync` (`my_day`) e copia locale in `replica.ts`; grafici del progetto
  (`ProjectCharts.tsx`, colori `--chart-*` verificati per daltonismo in `index.css`).

- **Colori meno blu** (4 dicembre, 0.5.3 sulla VPS, nell'app desktop dalla 0.5.4): fondi, bordi e testo su
  grigi neutri (tema scuro nero/carbone invece di blu notte), stati e categorie in tinte pastello, sfondo con una
  trama leggera di puntini (`--pattern-dot` in `index.css`). Restano blu, per scelta di Edoardo, logo, icona,
  pulsanti e link.

- **Nuovo nome EasyFlow** (0.5.0 e 0.5.1): nome, logo (tre barre del Gantt che formano una E, `desktop/icon.svg` e
  `web/public/favicon.svg`, componente `Logo.tsx`), codici `EF-123`, chiavi `efk_`, variabili `EASYFLOW_*`. Nella
  0.5.1 cambiati anche i nomi interni: sulla VPS cartella `~/easyflow`, progetto Docker `easyflow`, volume
  `easyflow_easyflow-data`, file `easyflow.db`; nei dispositivi database locale e chiavi `ef_*` (serve un nuovo
  accesso); app desktop `app.easyflow.desktop` (si installa accanto alla vecchia TeamFlow, da disinstallare).

- **Repository pubblico e aggiornamento delle app** (0.5.2): dettagli della VPS spostati in `VPS.local.md` (fuori da
  git). L'app desktop si aggiorna dalle release GitHub (updater di Tauri, installer firmati, `latest.json` pubblicato
  dal workflow di rilascio); la PWA mostra «Nuova versione, Ricarica» quando la VPS serve un'interfaccia nuova.
  Versione e «Controlla aggiornamenti» in Impostazioni → Connessione e sincronizzazione.

## Da verificare

- **Connettore di claude.ai sulla VPS**: non ancora provato da claude.ai con la porta non standard 18443. Se dà errore,
  guardare i log del container durante «Connetti» (`/.well-known/...`, `/oauth/register`, `/oauth/authorize`,
  `/oauth/token`). I connettori personalizzati dipendono dal piano Claude dell'account.
- Schermo in ufficio: provato nel browser a 1920×1080 e 3840×2160 con un database di prova (collegamento, sola
  lettura, revoca, suddivisione in più schermate). Da provare sul mini PC vero con Edge in modalità kiosk.
- La PWA e l'app desktop 0.4.1 con l'ora nei lavori sono state provate nel browser in locale, non ancora sul telefono.

## Note aperte

- Al rilascio della 0.4.2 le chiavi di idempotenza già registrate (formato vecchio, senza utente) non valgono più:
  una modifica in coda da prima dell'aggiornamento e reinviata dopo verrebbe applicata di nuovo. Il rischio è
  limitato ai dispositivi che hanno modifiche in coda proprio durante l'aggiornamento.
- Un accesso con un altro utente sullo stesso dispositivo cancella la copia locale e le modifiche non inviate del
  precedente (comportamento voluto, verificato dai test): l'avviso c'è solo all'uscita esplicita.

## Prossimi passi possibili

Dal confronto con Microsoft Planner (3 dicembre), in ordine di utilità per il team:

- Notifiche e promemoria (email, poi push sulla PWA): assegnazioni, commenti, scadenze vicine; poi le menzioni `@nome`.
- Esportazione in Excel/CSV e report (es. ore per cliente da fatturare).
- Email che diventa un lavoro (casella dedicata → Backlog).
- Modelli di lavoro (es. «nuovo cliente», «installazione server»).

Dalla sezione «Da fare» del README:

- Flag «fatturabile» e approvazione dei timesheet (le opzioni sono salvate ma non ancora attive).
- Notifiche push dalla PWA e risoluzione guidata dei conflitti sullo stesso campo.

Idee emerse ma non decise: agenda con griglia oraria per gli appuntamenti (ora c'è solo l'ora facoltativa), promemoria
prima delle scadenze con l'ora.

- Zammad, ancora da fare: ore registrate come tempo contabilizzato nel ticket; cambio di responsabile verso Zammad;
  prova con il Zammad vero (finora solo il finto Zammad dei test e dell'anteprima).

## Come riprendere

1. Leggere `CLAUDE.md` (regole: server e copia locale validano allo stesso modo, migrazioni solo nuove, VPS da non
   toccare oltre a EasyFlow, installer eseguiti da Edoardo, niente segreti salvati).
2. Per provare in locale usare un database a parte (`EASYFLOW_DB=<file di prova>.db`, porta 18099), mai quello della VPS.
3. Per rilasciare: aggiornare la versione in `Cargo.toml` e `desktop/src-tauri/tauri.conf.json`, aggiornare la VPS con
   la procedura di `CLAUDE.md`, creare l'installer, committare e fare push su `main`.
