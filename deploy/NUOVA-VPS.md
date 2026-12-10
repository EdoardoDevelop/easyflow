# EasyFlow su una nuova VPS

Procedura completa per pubblicare EasyFlow su una VPS nuova, partendo da un PC Windows con **Git Bash** che ha solo
il repository GitHub. Il repository è pubblico: qui ci sono **solo segnaposto**. Indirizzi, utenti e passphrase veri
non vanno scritti in file versionati (al massimo in un `*.local.md`, ignorato da git).

## Segnaposto

| Segnaposto | Significato |
|---|---|
| `<IP>` | indirizzo IP della nuova VPS |
| `<UTENTE>` | utente SSH della nuova VPS (con `sudo`) |
| `<DOMINIO>` | dominio di EasyFlow sulla nuova VPS (record DNS A/AAAA verso `<IP>`) |
| `<PORTA>` | solo variante «server condiviso»: porta HTTPS dedicata (es. 18443) |
| `<VECCHIA_VPS>` | `utente@indirizzo` della VPS attuale, solo per il trasferimento dei dati |

Nomi usati:

- **PC nuovo**: il PC che raggiunge la nuova VPS (esegue questa procedura).
- **PC vecchio**: il PC che raggiunge la VPS attuale (serve solo se il PC nuovo non la raggiunge, sezione 5).

Convenzioni:

- I comandi «sul PC» sono per **Git Bash** (non PowerShell). Sulla VPS sono per bash.
- Sulla VPS i comandi Docker sono scritti con `sudo`; se `<UTENTE>` è nel gruppo `docker` si può togliere.
  Sulla VPS attuale si usa `sudo -n` (senza password).
- Il progetto Docker si chiama sempre **`easyflow`** (`-p easyflow`): volume `easyflow_easyflow-data`, container
  `easyflow-easyflow-1` e `easyflow-caddy-1`, uguali sulla VPS attuale e sulla nuova.
- **Mai stampare** `easyflow-secret.key` (niente `cat`, `xxd`, `base64`, `od`…), il database o la passphrase
  dell'archivio: si copiano solo come file. Mai incollarli in chat né salvarli nel repository.
- Non toccare nulla sulla VPS attuale oltre a quanto scritto qui (solo letture, più l'eventuale fermo concordato del
  container `easyflow-easyflow-1`).

---

## 0. Preparare il PC nuovo

```bash
# Prima volta
mkdir -p ~/src && cd ~/src
git clone https://github.com/EdoardoDevelop/easyflow.git
cd easyflow

# Le volte successive
cd ~/src/easyflow && git pull --ff-only

git log --oneline -1
grep '^version' Cargo.toml
ssh -V; scp 2>&1 | head -1; openssl version     # inclusi in Git for Windows
ssh <UTENTE>@<IP> 'echo collegato'               # la chiave SSH deve essere già configurata
```

Leggere anche `CLAUDE.md` (regole del progetto). Decisioni da prendere prima:

1. **Server libero o condiviso?** Nessun altro servizio su 80/443 → variante A (sezione 3, Caddy di EasyFlow con
   certificato automatico). Web server già presente (aaPanel, nginx, Apache…) → variante B (sezione 4, porta dedicata).
2. **Dati**: si parte da zero o si trasferiscono quelli della VPS attuale (sezione 5)? Se si trasferiscono, vanno
   copiati nel volume **prima del primo avvio**.
3. **Versione**: il codice caricato deve essere uguale o più recente di quello in produzione (un database con
   migrazioni che il codice non conosce fa fermare il server). Le migrazioni nuove partono da sole.

---

## 1. Controlli iniziali sulla nuova VPS

```bash
ssh <UTENTE>@<IP>
```

```bash
# Sistema e risorse (la build Rust vuole almeno ~2 GB di RAM, altrimenti swap)
head -4 /etc/os-release
uname -m                        # x86_64 o aarch64
nproc; free -h; df -h /

# Porte libere? (80 e 443 per la variante A, <PORTA> per la B)
sudo ss -ltnp | grep -E ':(80|443|<PORTA>)\b' || echo "porte libere"

# Firewall dell'host
sudo ufw status 2>/dev/null || true
sudo iptables -S INPUT 2>/dev/null | head -20

# Docker e compose
docker --version; docker compose version
id -nG                          # c'è «docker»?

# Il DNS punta qui?
getent hosts <DOMINIO>          # deve rispondere <IP>
```

Ricordarsi anche del **firewall del provider** (pannello della VPS): aprire 80 e 443 (variante A) oppure `<PORTA>`
(variante B).

Se la RAM è poca (< 2 GB), uno swap per la build:

```bash
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
```

### 1.1 Installare Docker (repository ufficiale), solo se manca

Ubuntu (per Debian sostituire `ubuntu` con `debian` nei due indirizzi):

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu \
  $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}") stable" \
  | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
sudo docker run --rm hello-world
```

Su un **server condiviso** non installare Docker senza averlo concordato: se c'è già, usare quello.
Facoltativo, solo su un server dedicato: `sudo usermod -aG docker <UTENTE>` (poi uscire e rientrare).

---

## 2. Caricare i sorgenti

Sul PC nuovo. `git archive` prende **HEAD** (non le modifiche non committate). Le fine riga devono essere **LF**:
con CRLF sqlx considera «modificate» le migrazioni già applicate e il server non parte.

```bash
cd ~/src/easyflow
git status --short          # deve essere vuoto, o comunque HEAD deve essere la versione voluta
git -c core.autocrlf=false -c core.eol=lf archive --format=tar.gz -o /tmp/easyflow.tar.gz HEAD
scp /tmp/easyflow.tar.gz <UTENTE>@<IP>:/tmp/easyflow.tar.gz
rm /tmp/easyflow.tar.gz
```

Sulla nuova VPS:

```bash
mkdir -p ~/easyflow && cd ~/easyflow
tar -xzf /tmp/easyflow.tar.gz && rm /tmp/easyflow.tar.gz
grep -l $'\r' server/migrations/*.sql || echo "fine riga LF: ok"     # nessun file elencato
grep '^version' Cargo.toml
```

Per gli aggiornamenti successivi: backup (sezione 8), poi di nuovo questa sezione e il solo `up -d --build` della
variante scelta.

---

## 3. Variante A: server libero (Caddy di EasyFlow su 80/443)

Usa `docker-compose.yml` nella radice e `deploy/Caddyfile`: Caddy chiede e rinnova da solo il certificato Let's
Encrypt (servono il DNS già propagato e 80/443 raggiungibili da Internet).

```bash
cd ~/easyflow
export EASYFLOW_DOMAIN=<DOMINIO>
sudo -E docker compose -p easyflow config -q && echo "configurazione ok"
sudo -E docker compose -p easyflow build          # lunga la prima volta (Node + Rust)
```

- **Senza** trasferimento dati: `sudo -E docker compose -p easyflow up -d`
- **Con** trasferimento dati: prima la sezione 5, poi `up -d`.

```bash
sudo docker compose -p easyflow ps
sudo docker logs --tail 30 easyflow-easyflow-1
sudo docker logs --tail 30 easyflow-caddy-1       # «certificate obtained successfully»
```

Indirizzo dell'app: `https://<DOMINIO>`.

## 4. Variante B: server condiviso (porta dedicata)

Usa `deploy/docker-compose.porta.yml` e `deploy/Caddyfile.porta`: Caddy ascolta solo su `<PORTA>`, non tocca 80/443
e usa **in sola lettura** il certificato già presente sull'host in
`<LETSENCRYPT_DIR>/live/<DOMINIO>/fullchain.pem` e `privkey.pem` (predefinito `/etc/letsencrypt`); ogni 12 ore
ricarica la configurazione per prendere il certificato rinnovato.

```bash
sudo ls -l /etc/letsencrypt/live/<DOMINIO>/
sudo openssl x509 -in /etc/letsencrypt/live/<DOMINIO>/fullchain.pem -noout -subject -enddate -ext subjectAltName
```

Se il certificato non è lì (per esempio il pannello lo tiene in un'altra cartella con un'altra struttura),
**fermarsi e chiedere all'utente**: non creare certificati né toccare la configurazione del web server esistente.
`LETSENCRYPT_DIR` cambia solo la cartella di partenza; la struttura `live/<DOMINIO>/` resta quella.

```bash
cd ~/easyflow
export EASYFLOW_DOMAIN=<DOMINIO> EASYFLOW_PORT=<PORTA>
# export LETSENCRYPT_DIR=/etc/letsencrypt         # solo se diversa
sudo -E docker compose -p easyflow -f deploy/docker-compose.porta.yml config -q && echo "configurazione ok"
sudo -E docker compose -p easyflow -f deploy/docker-compose.porta.yml build
```

- **Senza** trasferimento dati: `sudo -E docker compose -p easyflow -f deploy/docker-compose.porta.yml up -d`
- **Con** trasferimento dati: prima la sezione 5, poi `up -d`.

```bash
sudo docker compose -p easyflow -f deploy/docker-compose.porta.yml ps
sudo docker logs --tail 30 easyflow-easyflow-1
sudo docker logs --tail 30 easyflow-caddy-1
```

Indirizzo dell'app: `https://<DOMINIO>:<PORTA>`. Nel resto del documento, con la variante B, leggere
`https://<DOMINIO>` come `https://<DOMINIO>:<PORTA>`.

---

## 5. Trasferimento dei dati dalla VPS attuale (facoltativo)

Cosa c'è nel volume `easyflow_easyflow-data` (`/data` nel container):

| File | Cosa | Se manca |
|---|---|---|
| `easyflow.db` | database: lavori, persone, impostazioni, iscrizioni push e **chiave VAPID** (tabella `push_state`), chiavi e token solo come hash | si riparte da zero |
| `attachments/` | allegati dei lavori | i lavori restano, i file no |
| `easyflow-secret.key` | chiave AES-256 (32 byte) che cifra token Zammad, segreto dell'app Entra ID e token Microsoft 365 | tutti devono ricollegare Zammad e Microsoft, l'amministratore reinserire il segreto Entra ID |
| `easyflow.db-wal`, `-shm` | file temporanei di SQLite | **non** si copiano: `.backup` li incorpora |

La chiave VAPID non è una variabile d'ambiente: viaggia con `easyflow.db`, e le iscrizioni push restano valide.

### 5.1 Sulla VPS attuale: backup coerente (uguale nei due modi)

Il backup si fa con il server acceso (`.backup` di SQLite è coerente); il volume è montato **in sola lettura**. Se
`sqlite3` rifiutasse l'apertura in sola lettura, togliere `:ro` dal primo `-v` (il comando resta di sola lettura:
`.backup` legge soltanto).

Per una migrazione **definitiva**: avvisare il team e, solo con l'ok dell'utente, fermare **solo** il container
`easyflow-easyflow-1` subito prima del backup, così nessuna modifica arriva dopo la copia
(`sudo -n docker stop easyflow-easyflow-1`; per riattivarlo `sudo -n docker start easyflow-easyflow-1`).

```bash
ssh <VECCHIA_VPS>
```

```bash
mkdir -p ~/easyflow/backup/migrazione && cd ~/easyflow/backup/migrazione
umask 077
sudo -n docker run --rm \
  -v easyflow_easyflow-data:/data:ro \
  -v "$PWD":/backup \
  alpine sh -c '
    set -e
    apk add --no-cache sqlite >/dev/null
    sqlite3 "file:/data/easyflow.db?mode=ro" ".backup /backup/easyflow.db"
    cp /backup/easyflow.db /backup/verifica.db
    echo "integrity_check: $(sqlite3 /backup/verifica.db "PRAGMA integrity_check;")"
    echo "ultima migrazione: $(sqlite3 /backup/verifica.db "SELECT max(version) FROM _sqlx_migrations;")"
    echo "utenti: $(sqlite3 /backup/verifica.db "SELECT count(*) FROM users;")"
    rm /backup/verifica.db
    cd /data
    if [ -d attachments ]; then tar -czf /backup/allegati.tar.gz attachments; else tar -czf /backup/allegati.tar.gz -T /dev/null; fi
    if [ -f easyflow-secret.key ]; then tar -czf /backup/chiave.tar.gz easyflow-secret.key; echo "chiave: presente"; else echo "chiave: assente"; fi
    chown -R '"$(id -u):$(id -g)"' /backup
  '
ls -l
sha256sum easyflow.db allegati.tar.gz chiave.tar.gz > SHA256SUMS
```

`integrity_check` deve dire **`ok`**, altrimenti fermarsi. Annotare «ultima migrazione»: il codice caricato sulla
nuova VPS deve contenerla (`ls ~/easyflow/server/migrations/` sulla nuova VPS). Se la chiave è «assente», nei passi
seguenti togliere `chiave.tar.gz`.

### 5.2 Modo 1: il PC nuovo raggiunge anche la VPS attuale

Copia diretta passando dal PC, senza salvare nulla in locale (`scp -3`), da Git Bash:

```bash
ssh <UTENTE>@<IP> 'mkdir -p ~/easyflow/migrazione && chmod 700 ~/easyflow/migrazione'
for f in easyflow.db allegati.tar.gz chiave.tar.gz SHA256SUMS; do
  scp -3 "<VECCHIA_VPS>:easyflow/backup/migrazione/$f" "<UTENTE>@<IP>:easyflow/migrazione/$f"
done
ssh <UTENTE>@<IP> 'cd ~/easyflow/migrazione && sha256sum -c SHA256SUMS'     # tutti «OK»
```

Se `scp -3` non funziona: copiare in una cartella temporanea (`d=$(mktemp -d)`), poi verso la nuova VPS, poi
`rm -rf "$d"`. Proseguire con la sezione 5.4.

### 5.3 Modo 2: archivio cifrato creato dal PC vecchio

Il PC vecchio scarica il backup **già cifrato** (il contenuto in chiaro non tocca il suo disco) con una passphrase
scelta dall'utente; l'archivio si porta sul PC nuovo (chiavetta, cartella condivisa…) e si decifra **solo sulla
nuova VPS**.

La passphrase la scrive **l'utente**, in una sua finestra di Git Bash (o nella sessione SSH), con `read -s` che non
la mostra; non va mai passata sulla riga di comando, scritta in un file o detta a Claude. Si trasmette all'altro PC a
voce o con un gestore di password, mai insieme all'archivio.

**Sul PC vecchio** (Git Bash, finestra dell'utente):

```bash
cd ~ && umask 077
read -rsp "Passphrase dell'archivio: " EF_PASS; echo; export EF_PASS
ssh <VECCHIA_VPS> 'cd ~/easyflow/backup/migrazione && tar -cf - easyflow.db allegati.tar.gz chiave.tar.gz SHA256SUMS' \
  | openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt -pass env:EF_PASS -out easyflow-migrazione.tar.enc
# Verifica: deve elencare i quattro file (solo nomi e dimensioni, non il contenuto)
openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass env:EF_PASS -in easyflow-migrazione.tar.enc | tar -tvf -
unset EF_PASS
sha256sum easyflow-migrazione.tar.enc > easyflow-migrazione.tar.enc.sha256
ls -l easyflow-migrazione.tar.enc*
```

Alternativa con `age`, se installato: `ssh … 'tar -cf - …' | age -p -o easyflow-migrazione.tar.age` (chiede la
passphrase da sé) e sulla VPS `age -d easyflow-migrazione.tar.age | tar -xf -`.

Portare `easyflow-migrazione.tar.enc` e `.sha256` sul PC nuovo (per esempio in `~/easyflow-migrazione/`, **fuori**
dalla cartella del repository), poi **sul PC nuovo**:

```bash
cd ~/easyflow-migrazione
sha256sum -c easyflow-migrazione.tar.enc.sha256
ssh <UTENTE>@<IP> 'mkdir -p ~/easyflow/migrazione && chmod 700 ~/easyflow/migrazione'
scp easyflow-migrazione.tar.enc <UTENTE>@<IP>:easyflow/migrazione/
```

**Sulla nuova VPS** (sessione SSH dell'utente, che scrive la passphrase):

```bash
cd ~/easyflow/migrazione && umask 077
read -rsp "Passphrase dell'archivio: " EF_PASS; echo; export EF_PASS
openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass env:EF_PASS -in easyflow-migrazione.tar.enc | tar -xf -
unset EF_PASS
sha256sum -c SHA256SUMS && rm easyflow-migrazione.tar.enc
```

(Serve OpenSSL 1.1.1 o più recente per `-pbkdf2`, presente su Ubuntu 20.04+ e Debian 10+.)

Dopo il trasferimento riuscito cancellare l'archivio cifrato anche dal PC vecchio, dal PC nuovo e dal supporto usato
(`rm ~/easyflow-migrazione.tar.enc*`, `rm -rf ~/easyflow-migrazione`).

### 5.4 Copia nel nuovo volume PRIMA del primo avvio

Dopo la build (sezione 3 o 4) e **prima** di `up -d`. `up --no-start` crea volume e container senza avviarli, così
il volume nasce con le etichette di compose. Il server nel container gira come utente `10001`.

```bash
cd ~/easyflow
# Variante A:
sudo -E docker compose -p easyflow up --no-start
# Variante B:
# sudo -E docker compose -p easyflow -f deploy/docker-compose.porta.yml up --no-start

# Il volume deve essere vuoto: se c'è già easyflow.db il server è già partito una volta, fermarsi e chiedere.
sudo docker run --rm -v easyflow_easyflow-data:/data alpine ls -la /data

sudo docker run --rm \
  -v easyflow_easyflow-data:/data \
  -v "$HOME/easyflow/migrazione":/src:ro \
  alpine sh -c '
    set -e
    apk add --no-cache sqlite >/dev/null
    [ ! -e /data/easyflow.db ] || { echo "volume non vuoto: mi fermo"; exit 1; }
    cp /src/easyflow.db /data/easyflow.db
    tar -xzf /src/allegati.tar.gz -C /data
    [ -f /src/chiave.tar.gz ] && tar -xzf /src/chiave.tar.gz -C /data && chmod 600 /data/easyflow-secret.key
    chown -R 10001:10001 /data
    echo "integrity_check: $(sqlite3 /data/easyflow.db "PRAGMA integrity_check;")"
    ls -la /data; echo "allegati: $(ls /data/attachments 2>/dev/null | wc -l)"
  '
```

Poi `up -d` della variante scelta e i log: le migrazioni mancanti vengono applicate e non deve comparire
«previously applied but has been modified».

Pulizia delle copie di passaggio, dopo le verifiche della sezione 7:

```bash
rm -rf ~/easyflow/migrazione                 # nuova VPS
```
```bash
rm -rf ~/easyflow/backup/migrazione          # VPS attuale (i backup abituali in ~/easyflow/backup restano)
```

---

## 6. Variabili d'ambiente

Il server legge `EASYFLOW_<nome>` (`crate::env` in `server/src/lib.rs`).

| Variabile | Dove | Valore | Note |
|---|---|---|---|
| `EASYFLOW_DOMAIN` | compose (Caddy) | `<DOMINIO>` | obbligatoria in entrambe le varianti |
| `EASYFLOW_PORT` | compose porta (Caddy) | `<PORTA>` | solo variante B, predefinita 18443 |
| `LETSENCRYPT_DIR` | compose porta (Caddy) | `/etc/letsencrypt` | solo variante B, se diversa |
| `EASYFLOW_ADDR` | container | `0.0.0.0:8080` | già nel `Dockerfile` |
| `EASYFLOW_DB` | container | `/data/easyflow.db` | già nel `Dockerfile`; allegati e `easyflow-secret.key` stanno nella stessa cartella |
| `EASYFLOW_SECURE_COOKIES` | container | `1` | già nei compose (HTTPS) |
| `TZ` | container | `Europe/Rome` | già nel `Dockerfile` |
| `RUST_LOG` | container | `info` | già nei compose |
| `EASYFLOW_PUBLIC_URL` | container | `https://<DOMINIO>` | **facoltativa**: senza, l'indirizzo pubblico si ricava da `Host` e `X-Forwarded-Proto` passati da Caddy. Serve solo con un altro proxy davanti. Determina gli indirizzi OAuth di `/mcp` e l'URI di ritorno di Microsoft 365 |
| `EASYFLOW_CORS_ORIGINS` | container | — | solo sviluppo (Vite locale) |
| `EASYFLOW_M365_LOGIN`, `EASYFLOW_M365_GRAPH` | container | — | solo test (finto Microsoft): in produzione non impostarle |

Niente variabili VAPID: la chiave è nel database. Zammad e Microsoft 365 si configurano da Impostazioni →
Integrazioni e stanno nel database, cifrati con `easyflow-secret.key`.

---

## 7. Verifiche dopo l'avvio

Dal PC nuovo (Git Bash):

```bash
curl -sI https://<DOMINIO>/ | head -1                                    # 200, certificato valido
curl -s https://<DOMINIO>/api/setup; echo                                # {"needs_setup":true} da zero, false con i dati
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://<DOMINIO>/mcp   # 401
curl -s https://<DOMINIO>/.well-known/oauth-protected-resource; echo     # "resource":"https://<DOMINIO>/mcp"
curl -sI http://<DOMINIO>/ | head -1                                     # solo variante A: 308 verso https
```

Sulla VPS:

```bash
sudo docker logs --tail 30 easyflow-easyflow-1      # «EasyFlow in ascolto…», nessun errore di migrazione
sudo docker logs --tail 30 easyflow-caddy-1
```

**Installazione da zero**: chi apre per primo `https://<DOMINIO>` crea l'amministratore: farlo subito dopo l'avvio.

**Con i dati trasferiti**: accedere con un utente esistente, scaricare un allegato da un lavoro, controllare in
Impostazioni → Integrazioni che Zammad e Microsoft 365 risultino collegati (se la chiave non fosse arrivata giusta,
risulterebbero da ricollegare).

---

## 8. Dopo il trasloco

- **Microsoft 365 (Entra ID)**: nella registrazione dell'app → Autenticazione → URI di reindirizzamento (Web)
  aggiungere `https://<DOMINIO>/api/m365/callback` (variante B: `https://<DOMINIO>:<PORTA>/api/m365/callback`).
  Impostazioni → Integrazioni mostra l'indirizzo esatto. Il vecchio URI si toglie quando la vecchia VPS è spenta.
- **App desktop**: su ogni PC, Impostazioni → Connessione e sincronizzazione → Server → «cambia» →
  `https://<DOMINIO>`. Prima aspettare che non ci siano modifiche in coda: cambiando server la copia locale si
  cancella e si riscarica. Serve un nuovo accesso.
- **Browser e PWA**: l'indirizzo cambia: reinstallare la PWA dal nuovo indirizzo, rifare l'accesso, riattivare le
  notifiche push (le iscrizioni sono legate all'indirizzo del sito).
- **Schermi in ufficio**: riaprire `/schermo` dal nuovo indirizzo; le chiavi «schermo» trasferite restano valide.
- **Claude**: le chiavi personali restano valide ma l'indirizzo cambia. Claude Code: `claude mcp remove easyflow`
  e di nuovo `claude mcp add --transport http --scope user easyflow https://<DOMINIO>/mcp --header "Authorization: Bearer <chiave>"`;
  claude.ai: togliere il connettore e aggiungerlo con `https://<DOMINIO>/mcp`, poi «Connetti».
- **Zammad**: nulla da cambiare (è EasyFlow a chiamare Zammad); se Zammad limita gli accessi per IP, autorizzare `<IP>`.
- **Appunti locali**: indirizzo e procedura della nuova VPS vanno in un file `*.local.md` (fuori da git), mai qui.
- **VPS attuale**: lasciarla com'è finché la nuova non è verificata; non cancellare il volume.

### 8.1 Backup periodico sulla nuova VPS

Script `~/easyflow/backup.sh`: database coerente, allegati e chiave, conservati 14 giorni.

```bash
mkdir -p ~/easyflow/backup && chmod 700 ~/easyflow/backup
cat > ~/easyflow/backup.sh <<'EOF'
#!/bin/sh
set -e
DIR="$HOME/easyflow/backup"
D=$(date +%F)
umask 077
docker run --rm -v easyflow_easyflow-data:/data:ro -v "$DIR":/backup alpine sh -c "
  set -e
  apk add --no-cache sqlite >/dev/null
  sqlite3 'file:/data/easyflow.db?mode=ro' '.backup /backup/easyflow-$D.db'
  [ \"\$(sqlite3 /backup/easyflow-$D.db 'PRAGMA integrity_check;')\" = ok ]
  cd /data
  if [ -d attachments ]; then tar -czf /backup/allegati-$D.tar.gz attachments; fi
  if [ -f easyflow-secret.key ]; then tar -czf /backup/chiave-$D.tar.gz easyflow-secret.key; fi
  chown -R $(stat -c %u:%g "$DIR") /backup
"
find "$DIR" -maxdepth 1 -type f \( -name 'easyflow-*.db' -o -name 'allegati-*.tar.gz' -o -name 'chiave-*.tar.gz' \) -mtime +14 -delete
EOF
chmod 700 ~/easyflow/backup.sh
sudo HOME="$HOME" ~/easyflow/backup.sh && ls -l ~/easyflow/backup      # prova
```

Cron di root (ogni notte alle 2:30):

```bash
( sudo crontab -l 2>/dev/null; echo "30 2 * * * HOME=$HOME $HOME/easyflow/backup.sh >> $HOME/easyflow/backup/backup.log 2>&1" ) | sudo crontab -
sudo crontab -l
```

Copiare ogni tanto i backup **fuori dalla VPS** (un backup sulla stessa macchina non protegge dalla sua perdita),
cifrati come nella sezione 5.3, per esempio dal PC nuovo:

```bash
read -rsp "Passphrase: " EF_PASS; echo; export EF_PASS
ssh <UTENTE>@<IP> 'cd ~/easyflow/backup && tar -cf - $(ls -t | grep -E "^(easyflow|allegati|chiave)-" | head -3)' \
  | openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt -pass env:EF_PASS -out "easyflow-backup-$(date +%F).tar.enc"
unset EF_PASS
```

**Ripristino**: fermare il solo server (`sudo docker compose -p easyflow [-f deploy/docker-compose.porta.yml] stop easyflow`),
mettere nel volume il `.db` scelto come `easyflow.db` togliendo `easyflow.db-wal` e `easyflow.db-shm`, più allegati
e chiave, con un container come nella sezione 5.4 (`chown -R 10001:10001 /data`), poi `start easyflow`.

---

## 8.2 Aggiornamenti dall'app (Impostazioni → Server)

Dalla 0.5.11 gli amministratori vedono in **Impostazioni → Server** la versione in uso e l'ultima pubblicata, e
possono premere **«Aggiorna ora»** o accendere l'**aggiornamento automatico** notturno. EasyFlow non ha accesso a
Docker: lascia una richiesta nel volume dei dati (`update/request`) e il lavoro lo fa un servizio systemd sull'host
(`deploy/updater/`), ogni minuto:

1. backup del database in `BACKUP_DIR` con controllo d'integrità (se fallisce non si aggiorna);
2. `docker pull ghcr.io/edoardodevelop/easyflow:<versione>` (pubblicata da GitHub a ogni release), etichettata come
   l'immagine del compose, e `docker compose up -d --no-build <servizio>`;
3. controllo di `/api/version` per 2 minuti; se la nuova versione non risponde rimette immagine **e** database di prima.

Funziona con qualsiasi compose (anche uno scritto a mano fuori dal repository, con un solo container e senza Caddy):
basta indicare file, progetto, servizio e volume. Non pubblica porte, non tocca il web server dell'host.

Installazione, una volta sola, con un utente che ha `sudo`, dalla cartella dei sorgenti:

```bash
cd <CARTELLA_SORGENTI>
sudo sh deploy/updater/install.sh          # la prima volta crea /etc/easyflow-update.conf e si ferma
sudo nano /etc/easyflow-update.conf        # COMPOSE_FILE, PROJECT, SERVICE, VOLUME, BACKUP_DIR
sudo sh deploy/updater/install.sh          # installa e avvia il timer, fa un giro e mostra lo stato
```

Verifica: in EasyFlow, Impostazioni → Server deve dire «Servizio di aggiornamento: Attivo» entro un minuto.
Comandi utili: `sudo easyflow-update.sh status`, `systemctl list-timers easyflow-update.timer`,
`journalctl -u easyflow-update --since today`. Per sospendere: `sudo systemctl disable --now easyflow-update.timer`.
Gli aggiornamenti a mano con la build locale (sezioni 2–4) continuano a funzionare.

## 8.3 Motori dell'assistente sul server (Claude Code e Antigravity)

Dalla 0.5.14 l'assistente può usare Claude Code e Antigravity (agy) **sul server**, con l'account di ogni persona
(abbonamento Claude o account Google, niente chiavi API): così funzionano anche dal browser e dal telefono. Girano nel
servizio `agente` dei compose del repository (cartella `agente/`, come in EasyMemory): nessuna porta pubblicata, non vede
il database né la chiave, parla solo con EasyFlow con un segreto che crea da solo nel volume `agente-segreto`.
Ogni persona collega il suo account in Impostazioni → Assistente (Claude Code: codice di `claude setup-token`;
Antigravity: «Collega» e il codice di Google), sigillato nel database con la chiave del server.

Una volta sola, sulla VPS, dopo aver aggiornato i sorgenti (`git pull` nella cartella del progetto) e con lo stesso
file compose usato per EasyFlow:

```bash
cd <CARTELLA_SORGENTI>
sudo -E docker compose -p easyflow -f <COMPOSE_FILE> pull agente     # immagine ghcr.io/edoardodevelop/easyflow-agente
sudo -E docker compose -p easyflow -f <COMPOSE_FILE> up -d            # crea agente e i volumi, riavvia easyflow
sudo docker logs --tail 5 easyflow-agente-1                            # «agente in ascolto sulla 7070»
sudo sh deploy/updater/install.sh                                      # updater nuovo: aggiorna anche l'agente
```

Con un compose scritto a mano basta copiare il servizio `agente`, i volumi `agente-lavoro` e `agente-segreto` e le tre
variabili `EASYFLOW_AGENTE*` del servizio easyflow da `deploy/docker-compose.porta.yml`. Senza servizio `agente`
EasyFlow funziona come prima: in Impostazioni → Assistente il motore sul server risulta «non attivo».

## 9. Informazioni da chiedere all'utente

1. `<IP>` della nuova VPS e `<UTENTE>` SSH; chiave SSH già configurata sul PC nuovo? `sudo` senza password?
2. Sistema operativo (Ubuntu/Debian e versione) e architettura, se noti.
3. `<DOMINIO>` e se il record DNS punta già a `<IP>`.
4. Server **libero** (variante A) o **condiviso** (variante B)? Se condiviso: quale pannello o web server c'è, quale
   `<PORTA>` usare, dove si trova il certificato del dominio e chi lo rinnova.
5. Docker già installato? Se no, si può installare dal repository ufficiale?
6. Firewall del provider: chi apre le porte (80/443 oppure `<PORTA>`)?
7. Trasferire i dati? Se sì: il PC nuovo raggiunge la VPS attuale (modo 1) o serve l'archivio cifrato dal PC
   vecchio (modo 2)? Quando, e si può fermare `easyflow-easyflow-1` durante la copia finale?
8. Dopo il trasloco la VPS attuale resta accesa (per quanto) o va dismessa?
9. Dove tenere le copie dei backup fuori dalla VPS.
