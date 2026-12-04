Diagnosi del Dr. Unslopovich
Verdetto: un'app che sa per chi lavora (codici TF, host, «Cliente: testo»), ma il foglio ore parla ai lettori di schermo solo con «—» e i clienti si aprono solo col mouse.
Stack: React 19 + TypeScript + Vite + Tailwind 4, web/PWA e app desktop Tauri (Windows)
Rivisto: Dashboard, Backlog, Tutti i lavori, dettaglio lavoro (TF-142), Clienti → Da fare. Compiti principali: vedere cosa c'è da fare oggi e registrare una richiesta al volo. App in esecuzione (0.4.9, dati demo) a 375, 1280 e 1920 px, tema scuro e chiaro, tastiera sulla Dashboard. Profilo: web app con sorgente.
Punteggio: 16/24 Ambulatoriale  Percorso 3 · Verità 3 · Piattaforma 3 · Stati 3 · Accessibilità 2 · Identità 2
Prestazioni: non misurate. Indizi dal codice: elenchi senza virtualizzazione (Tutti i lavori mostra tutte le righe), bundle JS da 594 kB (180 kB gzip) in un solo file.

Critici
- web/src/pages/Timesheets.tsx:153 Le caselle delle ore non hanno un nome: il lettore di schermo legge «—» per ogni giorno di ogni lavoro, quindi il foglio ore è inutilizzabile senza vista. -> aria-label con lavoro e giorno, es. `aria-label={`${titolo}, ${giorno}`}`.
- web/src/pages/Customers.tsx:132 La scheda di un cliente si apre solo cliccando la riga (`<tr onClick>`): con la tastiera non ci si arriva. -> rendere il nome del cliente un `<button>` (o un link a `?cliente=ID`, che la pagina gestisce già) dentro la cella.

Evidenti
- web/src/components/QuickAdd.tsx:71 Il campo dell'inserimento rapido (Backlog, Clienti → Da fare) ha `outline-none` e il riquadro intorno non mostra il focus: con la tastiera non si vede dove si sta scrivendo. Stessa cosa per l'aggiunta attività (pages/WorkItem.tsx:585), la ricerca rapida (components/command.tsx:119) e il selettore in components/ui.tsx:306: 4 punti. -> `focus-within:ring-2 focus-within:ring-primary/30` sul contenitore.
- web/src/index.css:79 Nel tema scuro i pulsanti principali hanno testo bianco su #3b82f6: contrasto 3,68:1, sotto il 4,5:1 richiesto per un testo di 14 px, e al passaggio del mouse (#60a5fa) scende a circa 2,5:1. Il pulsante più usato è «Aggiungi lavoro». -> nel tema scuro usare uno sfondo più scuro (es. #2563eb) oppure un testo scuro sul blu chiaro.
- web/src/pages/Backlog.tsx:84 A 375 px il Backlog è una tabella stretta: titoli spezzati su 4-5 righe, «TF-144» spezzato a metà, stato e responsabile fuori dallo schermo a destra. Il backlog è una delle pagine più usate dal telefono. -> sotto i 768 px un elenco a righe (titolo, poi categoria · priorità · responsabile), come già fa Clienti → Da fare.
- web/src/pages/Dashboard.tsx:106 In «Il mio lavoro» a 1280 px i titoli sono tagliati a circa 25 caratteri («Risolvere la connessione …») mentre tre pill occupano il resto della riga, e il titolo intero non compare nemmeno passando il mouse. -> titolo su due righe (`line-clamp-2`) o `title` con il testo intero; pill dello stato più compatte.
- web/src/components/GanttGrid.tsx:253 Le barre delle attività nel Gantt si aprono solo col mouse (`div` con onClick, anche alle righe 228 e 266): con la tastiera non si modifica un'attività dalla timeline. -> `<button>` per barre e traguardi (oppure role="button", tabIndex=0 e Invio).
- web/src/pages/AllWork.tsx:294 I campi «Filtra per testo…» (anche in pages/Archive.tsx:53, aggiunta tag in pages/WorkItem.tsx:706 e aggiunta attività in pages/WorkItem.tsx:584) hanno solo il segnaposto e nessuna etichetta: il segnaposto sparisce appena si scrive. -> `aria-label` uguale al segnaposto.

Minori
- web/src/components/TimerPill.tsx:20 Il pallino rosso del timer pulsa all'infinito e non rispetta «riduci movimento». -> `motion-safe:animate-pulse`.
- web/src/pages/Display.tsx:321 L'animazione di cambio pagina dello schermo non ha alternativa per «riduci movimento» (è un televisore, impatto basso).
- web/src/pages/WorkItem.tsx:41 «LAVORI ATTIVI» in maiuscolo spaziato: è l'unico titolo così nell'app. -> stesso stile degli altri titoli di sezione.
- In Clienti → Da fare e nel Backlog a 375 px il segnaposto è tagliato («Cliente: cosa fare (es. «Tal…»), quindi l'esempio non si legge.

Da chiedere prima
- web/src/pages/Dashboard.tsx:53 La Dashboard apre con «Buongiorno, Edoardo», la data e cinque riquadri di numeri; «Il mio lavoro» inizia a metà schermo. I numeri sono veri e cliccabili, ma per un sistemista che arriva la mattina la prima cosa utile sono i lavori di oggi. -> proposta: saluto e data su una riga, numeri in una striscia compatta, «Il mio lavoro» e gli scaduti in cima. Cambia la prima schermata che tutti vedono.

Da mantenere
- Codici TF in carattere monospaziato, host e riferimento esterno nei lavori, «Cliente: testo»: sono di questo prodotto, non di un modello.
- Ricerca globale con Ctrl K, viste rapide (I miei, Urgenti, Scaduti, Bloccati, Senza responsabile), filtri e vista nell'URL (?vista=dafare).
- Riquadri della Dashboard che sono veri link, indicatore «Sincronizzato» sempre visibile, conferme con «Annulla» al posto dei popup del browser.
- Nessuna barra di scorrimento orizzontale della pagina a 375 px, contenuto limitato a 1440 px e centrato a 1920, focus visibile su link e pulsanti normali, contrasto del tema chiaro senza problemi (2 casi minori su tutta la pagina).

Non verificato
- Prestazioni: non misurate (nessun profilo su elenchi lunghi o sul telefono).
- Zoom al 200%, testo ingrandito, lettore di schermo vero (nomi e ordine verificati solo dal codice e con la sonda).
- Stati offline e di errore di sincronizzazione, tablet a 768 px, app desktop Tauri, schermo in ufficio.
- Pagine non incluse: Progetti, Timeline/Gantt a schermo, Team, Timesheet a schermo, Archivio, Impostazioni.
