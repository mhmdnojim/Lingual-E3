#!/usr/bin/env bash
# The whole website in one file: accounts, books, recordings, translations, new words, the AI keys
# and the settings. With it, deploy/restore.sh brings the website back, on this server or on a
# new one. On the server, as root:
#
#     bash /opt/lingua-books/deploy/backup.sh              one backup now (in /root/lingua-books-backups)
#     bash /opt/lingua-books/deploy/backup.sh --stop       the same, the website stopped meanwhile (before a move)
#     bash /opt/lingua-books/deploy/backup.sh --daily on   a backup every night at 03:30 (the 3 newest are kept)
#     bash /opt/lingua-books/deploy/backup.sh --daily off  no more nightly backups
#
# Then keep a copy away from the server. On your computer (PowerShell), for example:
#     scp root@dolinguabooks.com:/root/lingua-books-backups/lingua-books-backup-DATE.tar.gz .
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
[ "$(id -u)" = 0 ] || { echo "Run it as root (the backup has everyone's data and the keys)."; exit 1; }

if [ "${1:-}" = "--daily" ]; then
  UNIT=/etc/systemd/system/lingua-books-backup
  case "${2:-}" in
    on)
      cat > "$UNIT.service" <<EOF
[Unit]
Description=Lingua Books: the nightly backup

[Service]
Type=oneshot
Nice=10
IOSchedulingClass=idle
ExecStart=/usr/bin/env bash $HERE/backup.sh --quiet --keep ${3:-3}
EOF
      cat > "$UNIT.timer" <<EOF
[Unit]
Description=Lingua Books: a backup every night

[Timer]
OnCalendar=*-*-* 03:30:00
RandomizedDelaySec=15m
Persistent=true

[Install]
WantedBy=timers.target
EOF
      systemctl daemon-reload
      systemctl enable --now lingua-books-backup.timer >/dev/null
      echo "On: a backup every night at about 03:30 (server time) in /root/lingua-books-backups; the ${3:-3} newest are kept."
      echo "The last one: journalctl -u lingua-books-backup -n 5"
      ;;
    off)
      systemctl disable --now lingua-books-backup.timer 2>/dev/null || true
      rm -f "$UNIT.service" "$UNIT.timer"
      systemctl daemon-reload
      echo "Off: no more nightly backups (the ones made are still in /root/lingua-books-backups)."
      ;;
    *) echo "Use: --daily on   or   --daily off"; exit 1 ;;
  esac
  exit 0
fi

# --stop: the website stopped while the backup is made (nothing can change meanwhile), started again after
STOP="" ARGS=()
for a in "$@"; do if [ "$a" = --stop ]; then STOP=1; else ARGS+=("$a"); fi; done
if [ -n "$STOP" ]; then
  echo "Stopping the website while the backup is made (a few minutes)…"
  systemctl stop lingua-books
  trap 'systemctl start lingua-books; echo "The website is running again."' EXIT
fi
python3 "$HERE/backup.py" ${ARGS[@]+"${ARGS[@]}"}
