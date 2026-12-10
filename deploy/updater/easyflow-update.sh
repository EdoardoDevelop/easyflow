#!/bin/sh
# EasyFlow: servizio di aggiornamento del server (gira sull'host come root, ogni minuto, da easyflow-update.timer).
#
# EasyFlow non ha accesso a Docker: lascia solo una richiesta in <volume>/update/request («Aggiorna ora» in
# Impostazioni → Server) e le preferenze in <volume>/update/config. Qui si fa il lavoro vero:
#   1. battito in update/heartbeat (EasyFlow mostra «servizio attivo»);
#   2. richiesta presente, oppure aggiornamento automatico acceso e ora giusta (una volta al giorno) con una release
#      più nuova su GitHub;
#   3. backup del database con controllo d'integrità (se fallisce non si aggiorna);
#   4. scarica l'immagine ufficiale <IMAGE>:<versione>, la etichetta come l'immagine del compose e riavvia il servizio;
#   5. controlla che /api/version risponda con la nuova versione; altrimenti rimette immagine e database di prima.
# Esito in update/status e update/log (li mostra EasyFlow). Configurazione: /etc/easyflow-update.conf.
#
# Uso a mano:  easyflow-update.sh            un giro (quello del timer)
#              easyflow-update.sh status     stato in breve

set -u
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
CONF=${EASYFLOW_UPDATE_CONF:-/etc/easyflow-update.conf}
[ -r "$CONF" ] || { echo "manca $CONF" >&2; exit 1; }
# shellcheck disable=SC1090
. "$CONF"
: "${COMPOSE_FILE:?COMPOSE_FILE mancante in $CONF}"
PROJECT=${PROJECT:-easyflow}
SERVICE=${SERVICE:-easyflow}
VOLUME=${VOLUME:-${PROJECT}_easyflow-data}
BACKUP_DIR=${BACKUP_DIR:-/var/backups/easyflow}
IMAGE=${IMAGE:-ghcr.io/edoardodevelop/easyflow}
REPO=${REPO:-EdoardoDevelop/easyflow}
KEEP_BACKUPS=${KEEP_BACKUPS:-14}
STATE_DIR=${STATE_DIR:-/var/lib/easyflow-update}
HEALTH_SECS=${HEALTH_SECS:-120}
# Ora dell'aggiornamento automatico e orari del registro come in EasyFlow (ora italiana), anche se l'host è in UTC.
TZ=${TZ:-Europe/Rome}
export TZ

compose() { docker compose -p "$PROJECT" -f "$COMPOSE_FILE" "$@"; }

exec 9>/run/easyflow-update.lock
flock -n 9 || exit 0
mkdir -p "$STATE_DIR" "$BACKUP_DIR"

DATA=$(docker volume inspect -f '{{.Mountpoint}}' "$VOLUME" 2>/dev/null) || { echo "volume $VOLUME non trovato" >&2; exit 1; }
U="$DATA/update"
mkdir -p "$U" && chown 10001:10001 "$U" && chmod 755 "$U"

put() { printf '%s\n' "$2" > "$1.tmp" && chmod 644 "$1.tmp" && mv "$1.tmp" "$1"; }
kv() { grep -m1 "^$1=" "$2" 2>/dev/null | cut -d= -f2-; }
is_version() { printf '%s' "$1" | grep -Eq '^[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}$'; }
# a > b ?
newer() { [ "$1" != "$2" ] && [ "$(printf '%s\n%s\n' "$1" "$2" | sort -t. -k1,1n -k2,2n -k3,3n | tail -n1)" = "$1" ]; }
log() {
  printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >> "$U/log"
  tail -n 300 "$U/log" > "$U/log.tmp" && mv "$U/log.tmp" "$U/log" && chmod 644 "$U/log"
}
status() { # stato messaggio
  put "$U/status" "state=$1
target=${TARGET:-}
from=${FROM:-}
reason=${REASON:-}
started=${STARTED:-}
finished=$(date -Iseconds)
backup=${BACKUP:-}
message=$2"
}
container() { compose ps -q "$SERVICE" 2>/dev/null | head -n1; }
running_version() {
  c=$(container); [ -n "$c" ] || return 1
  docker run --rm --network "container:$c" alpine:3 wget -qO- -T 5 http://127.0.0.1:8080/api/version 2>/dev/null \
    | sed -n 's/.*"version":"\([0-9.]*\)".*/\1/p'
}
# Immagine del servizio nel compose (con più servizi l'ordine non è garantito: si chiede quella del servizio).
local_tag() { compose config --images "${1:-$SERVICE}" 2>/dev/null | head -n1; }
# Motori dell'assistente (servizio «agente», se c'è nel compose): stessa versione di EasyFlow. Se non riesce, EasyFlow
# resta aggiornato e l'assistente continua con l'immagine di prima.
update_agent() {
  compose config --services 2>/dev/null | grep -qx agente || return 0
  atag=$(local_tag agente); [ -n "$atag" ] || return 0
  if docker pull -q "$IMAGE-agente:$TARGET" >> "$U/log" 2>&1; then
    docker tag "$IMAGE-agente:$TARGET" "$atag"
    compose up -d --no-build agente >> "$U/log" 2>&1 && log "agente $TARGET in linea" || log "agente: riavvio non riuscito"
  else
    log "immagine dell'agente $TARGET non disponibile: resta quella di prima"
  fi
}

put "$U/heartbeat" "$(date +%s)"

if [ "${1:-}" = status ]; then
  echo "versione in uso: $(running_version || echo '?')"; cat "$U/status" 2>/dev/null; exit 0
fi

# ---- c'è qualcosa da fare?
TARGET=""; REASON=""
if [ -f "$U/request" ]; then
  TARGET=$(kv version "$U/request"); REASON="richiesto da $(kv by "$U/request" | tr -cd '[:alnum:] ._-' | cut -c1-60)"
  rm -f "$U/request"
elif [ "$(kv auto "$U/config")" = 1 ]; then
  hour=$(kv hour "$U/config"); today=$(date +%F)
  if [ "$(date +%H | sed 's/^0//')" = "${hour:-3}" ] && [ "$(cat "$STATE_DIR/last-auto" 2>/dev/null)" != "$today" ]; then
    echo "$today" > "$STATE_DIR/last-auto"
    TARGET=$(curl -fsS -m 20 -H 'User-Agent: easyflow-update' "https://api.github.com/repos/$REPO/releases/latest" \
      | sed -n 's/.*"tag_name": *"v\{0,1\}\([^"]*\)".*/\1/p' | head -n1)
    REASON="automatico"
    [ -n "$TARGET" ] || { log "controllo automatico: GitHub non risponde"; exit 0; }
  fi
fi
[ -n "$TARGET" ] || exit 0

STARTED=$(date -Iseconds); BACKUP=""
if ! is_version "$TARGET"; then log "versione non valida nella richiesta, ignorata"; status failed "Versione non valida"; exit 1; fi
FROM=$(running_version || true)
if [ -n "$FROM" ] && ! newer "$TARGET" "$FROM"; then
  [ "$REASON" = automatico ] || { log "$TARGET non è più nuova di $FROM: niente da fare"; status ok "Già alla versione $FROM"; }
  exit 0
fi
TAG=$(local_tag); [ -n "$TAG" ] || { log "immagine del compose non trovata"; status failed "Compose non leggibile"; exit 1; }
CID=$(container); [ -n "$CID" ] || { log "container $SERVICE non trovato"; status failed "EasyFlow non è in esecuzione"; exit 1; }
PREV=$(docker inspect -f '{{.Image}}' "$CID")
log "aggiornamento ${FROM:-?} → $TARGET ($REASON)"
status running "Aggiornamento alla $TARGET in corso"

# ---- backup
BACKUP="$BACKUP_DIR/easyflow-pre-$TARGET-$(date +%Y%m%d-%H%M%S).db"
if ! docker run --rm -v "$VOLUME:/data" -v "$BACKUP_DIR:/backup" alpine:3 sh -c "
    set -e; apk add -q --no-cache sqlite >/dev/null
    sqlite3 /data/easyflow.db '.backup /backup/$(basename "$BACKUP")'
    cp '/backup/$(basename "$BACKUP")' /tmp/c.db
    [ \"\$(sqlite3 /tmp/c.db 'PRAGMA integrity_check;')\" = ok ]" >> "$U/log" 2>&1; then
  rm -f "$BACKUP"; log "backup non riuscito: aggiornamento annullato"; BACKUP=""; status failed "Backup non riuscito: niente è cambiato"; exit 1
fi
chmod 600 "$BACKUP"
log "backup: $BACKUP (integrità ok)"

# ---- nuova versione
if ! docker pull -q "$IMAGE:$TARGET" >> "$U/log" 2>&1; then
  log "immagine $IMAGE:$TARGET non disponibile"; status failed "Immagine $TARGET non ancora disponibile: riprova tra qualche minuto"; exit 1
fi
docker tag "$IMAGE:$TARGET" "$TAG"
compose up -d --no-build "$SERVICE" >> "$U/log" 2>&1

ok=""; i=0
while [ $i -lt "$HEALTH_SECS" ]; do
  sleep 5; i=$((i + 5))
  [ "$(running_version || true)" = "$TARGET" ] && { ok=1; break; }
done
if [ -n "$ok" ]; then
  log "EasyFlow $TARGET in linea"
  update_agent
  status ok "Aggiornato alla $TARGET"
  ls -1t "$BACKUP_DIR"/easyflow-pre-*.db 2>/dev/null | tail -n +"$((KEEP_BACKUPS + 1))" | xargs -r rm -f
  exit 0
fi

# ---- ritorno alla versione di prima (le migrazioni nuove potrebbero aver cambiato il database: si rimette il backup)
log "la $TARGET non risponde: torno alla ${FROM:-versione precedente}"
docker tag "$PREV" "$TAG"
compose stop "$SERVICE" >> "$U/log" 2>&1
docker run --rm -v "$VOLUME:/data" -v "$BACKUP_DIR:/backup:ro" alpine:3 sh -c "
  set -e; cp '/backup/$(basename "$BACKUP")' /data/easyflow.db; rm -f /data/easyflow.db-wal /data/easyflow.db-shm
  chown 10001:10001 /data/easyflow.db" >> "$U/log" 2>&1
compose up -d --no-build "$SERVICE" >> "$U/log" 2>&1
sleep 10
log "ripristinata la ${FROM:-versione precedente} ($(running_version || echo 'non risponde'))"
status rolled_back "La $TARGET non è partita: rimessi versione e dati di prima"
exit 1
