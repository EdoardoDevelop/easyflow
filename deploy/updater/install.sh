#!/bin/sh
# Installa (o aggiorna) il servizio di aggiornamento di EasyFlow. Da eseguire con sudo dalla cartella dei sorgenti:
#   sudo sh deploy/updater/install.sh
# Rieseguibile: non tocca /etc/easyflow-update.conf se esiste già.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
install -m 755 "$here/easyflow-update.sh" /usr/local/sbin/easyflow-update.sh
install -m 644 "$here/easyflow-update.service" /etc/systemd/system/easyflow-update.service
install -m 644 "$here/easyflow-update.timer" /etc/systemd/system/easyflow-update.timer
if [ ! -f /etc/easyflow-update.conf ]; then
  install -m 600 "$here/easyflow-update.conf.example" /etc/easyflow-update.conf
  echo "Creato /etc/easyflow-update.conf: controlla COMPOSE_FILE, PROJECT, VOLUME e BACKUP_DIR, poi riesegui questo comando."
  exit 0
fi
systemctl daemon-reload
systemctl enable --now easyflow-update.timer
/usr/local/sbin/easyflow-update.sh && /usr/local/sbin/easyflow-update.sh status
systemctl list-timers easyflow-update.timer --no-pager
