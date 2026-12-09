#!/usr/bin/env bash
# Puts a backup made by deploy/backup.sh back: on this server (everything as it was in the backup),
# or on a new Ubuntu server (it installs the website first). As root:
#
#     bash restore.sh lingua-books-backup-2026-12-09-0330.tar.gz
#     bash restore.sh FILE --domain new.example.com    (the website under another domain)
#
# On a new server, get this script first:
#     curl -fsSLO https://raw.githubusercontent.com/mhmdnojim/Lingual-E3/main/deploy/restore.sh
# (or take it out of the backup: tar -xzf FILE --strip-components=2 lingua-books-backup/deploy/restore.sh)
#
# Nothing on this server is thrown away: what was there before is kept in
# /root/lingua-books-before-restore-<date>/ (delete it when the website is fine).
set -euo pipefail
DATA="${LB_DATA:-/var/lib/lingua-books}"
APP="${LB_APP:-/opt/lingua-books}"
ETC="${LB_ETC:-/etc}"
WORK="${LB_RESTORE_WORK:-/root/lingua-books-restore}"
KEEP="${LB_BEFORE:-/root/lingua-books-before-restore-$(date +%Y-%m-%d-%H%M)}"
PORT="${LB_PORT:-8765}"
SERVICE=lingua-books
TOP=lingua-books-backup

FILE="" DOMAIN="" YES=""
while [ $# -gt 0 ]; do
  case "$1" in
    --domain) DOMAIN="${2:?--domain needs the domain, e.g. --domain books.example.com}"; shift 2 ;;
    --yes) YES=1; shift ;;
    -h|--help) sed -n '2,14p' "$0"; exit 0 ;;
    *) FILE="$1"; shift ;;
  esac
done
[ -n "$FILE" ] || { echo "Give the backup file:  bash restore.sh lingua-books-backup-DATE.tar.gz"; exit 1; }
[ -f "$FILE" ] || { echo "There is no file $FILE (ls -lh to see the files here)."; exit 1; }
[ "$(id -u)" = 0 ] || { echo "Run it as root."; exit 1; }
FILE="$(cd "$(dirname "$FILE")" && pwd)/$(basename "$FILE")"
command -v python3 >/dev/null || { apt-get update -q && apt-get install -y -q python3; }

echo "== 1. The backup"
# (INFO.json is the first file in the backup: only the start of it is read)
info="$(python3 - "$FILE" "$TOP/INFO.json" 2>/dev/null <<'PY'
import sys, tarfile
with tarfile.open(sys.argv[1], 'r|gz') as t:
    m = t.next()
    if m is None or m.name != sys.argv[2]:
        sys.exit(1)
    print(t.extractfile(m).read().decode('utf-8'))
PY
)" || { echo "This is not a Lingua Books backup, or the file is damaged."; exit 1; }
field() { python3 -c 'import json,sys; v=json.loads(sys.argv[1]).get(sys.argv[2]); print("" if v is None else v)' "$info" "$1"; }
OLD_DOMAIN="$(field domain)"; REPO="$(field repo)"; BYTES="$(field bytes)"; USERS="$(field users)"; BOOKS="$(field books)"
echo "Made $(field made) on $(field server): $USERS users, $BOOKS books, $(field files) files."
echo "Website: ${OLD_DOMAIN:-?}   Code: $(field code)"
DOMAIN="${DOMAIN:-$OLD_DOMAIN}"
[ -n "$DOMAIN" ] || { echo "The backup has no domain: give it, e.g. --domain dolinguabooks.com"; exit 1; }
REPO="${REPO:-https://github.com/mhmdnojim/Lingual-E3.git}"
mkdir -p "$(dirname "$WORK")"
free=$(df -Pk "$(dirname "$WORK")" | awk 'NR==2 {print $4}')
need=$(( ${BYTES:-0} / 1024 + ${LB_SPARE_MB:-1024} * 1024 ))  # (the files unpacked, and 1 GB to spare)
if [ "$free" -lt "$need" ]; then
  echo "Not enough free space on this server: it needs about $(( need / 1024 )) MB, there is $(( free / 1024 )) MB."; exit 1
fi
if [ -z "$YES" ] && [ -t 0 ]; then
  read -rp "Put this backup on this server, as the website $DOMAIN? Type yes: " ok
  [ "$ok" = yes ] || { echo "Nothing was changed."; exit 1; }
fi

echo "== 2. Unpacking it and checking every file"
rm -rf "$WORK"; mkdir -p "$WORK"; chmod 700 "$WORK"
trap 'rm -rf "$WORK"' EXIT
tar -xzf "$FILE" -C "$WORK" --no-same-owner 2>/dev/null \
  || { echo "The backup file is damaged: it could not be unpacked. Nothing was changed: use another backup."; exit 1; }
B="$WORK/$TOP"
python3 - "$B" <<'PY'
import hashlib, json, os, sys
root = sys.argv[1]
with open(os.path.join(root, 'MANIFEST.json'), encoding='utf-8') as f:
    files = json.load(f)['files']
bad = []
for name, (size, sha) in files.items():
    h = hashlib.sha256()
    try:
        with open(os.path.join(root, *name.split('/')), 'rb') as f:
            for block in iter(lambda: f.read(1 << 20), b''):
                h.update(block)
    except OSError:
        bad.append(name)
        continue
    if h.hexdigest() != sha:
        bad.append(name)
if bad:
    print(f'{len(bad)} files of this backup are damaged (e.g. {", ".join(bad[:3])}). Nothing was changed: use another backup.')
    sys.exit(1)
print(f'All {len(files)} files are complete.')
PY

mkdir -p "$KEEP"; chmod 700 "$KEEP"
echo "== 3. The settings (admin e-mail, setup code, domain)"
if [ -f "$B/etc/lingua-books.env" ]; then
  [ -f "$ETC/lingua-books.env" ] && cp -p "$ETC/lingua-books.env" "$KEEP/lingua-books.env"
  cp "$B/etc/lingua-books.env" "$ETC/lingua-books.env"
  chmod 600 "$ETC/lingua-books.env"
  [ "$DOMAIN" = "$OLD_DOMAIN" ] || sed -i "s#^LB_PUBLIC_URL=.*#LB_PUBLIC_URL=https://$DOMAIN#" "$ETC/lingua-books.env"
fi

NEW=""
if [ ! -d "$APP/.git" ]; then
  NEW=1
  echo "== 4. A new server: installing the website (about 10-20 minutes)"
  bash "${LB_SETUP_SCRIPT:-$B/deploy/setup-server.sh}" "$DOMAIN" "$REPO"
else
  echo "== 4. The website is installed here already"
fi

echo "== 5. The data: accounts, books, recordings, translations"
systemctl stop "$SERVICE" 2>/dev/null || true
if [ -e "$DATA" ]; then mv "$DATA" "$KEEP/data"; fi
mkdir -p "$(dirname "$DATA")"
mv "$B/data" "$DATA"
chown -R lingua:lingua "$DATA"
# (the website's own files in its code folder: the AI keys, new words, corrections …; the ones
# there now are kept in $KEEP/app first)
if [ -d "$B/app" ]; then
  (cd "$B/app" && find . \( -type f -o -type l \) -print0) | while IFS= read -r -d '' f; do
    if [ -e "$APP/$f" ] || [ -L "$APP/$f" ]; then
      mkdir -p "$KEEP/app/$(dirname "$f")"
      cp -a "$APP/$f" "$KEEP/app/$f"
    fi
  done
  cp -a "$B/app/." "$APP/"
  chown -R lingua:lingua "$APP"
fi

if [ -f "$B/etc/caddy/Caddyfile" ] && command -v caddy >/dev/null; then
  echo "== 6. HTTPS (Caddy)"
  [ -f "$ETC/caddy/Caddyfile" ] && cp -p "$ETC/caddy/Caddyfile" "$KEEP/Caddyfile"
  mkdir -p "$ETC/caddy"
  cp "$B/etc/caddy/Caddyfile" "$ETC/caddy/Caddyfile"
  if [ "$DOMAIN" != "$OLD_DOMAIN" ] && [ -n "$OLD_DOMAIN" ]; then
    sed -i "s#$(printf '%s' "$OLD_DOMAIN" | sed 's/[.[\*^$#]/\\&/g')#$DOMAIN#g" "$ETC/caddy/Caddyfile"
  fi
  if caddy validate --config "$ETC/caddy/Caddyfile" --adapter caddyfile >/dev/null 2>&1; then
    systemctl reload caddy 2>/dev/null || systemctl restart caddy
  elif [ -f "$KEEP/Caddyfile" ]; then
    echo "(the Caddyfile of the backup does not work here: the one of this server is kept)"
    cp "$KEEP/Caddyfile" "$ETC/caddy/Caddyfile"
  fi
fi

echo "== 7. Starting the website"
if [ -n "$NEW" ]; then
  bash "$APP/deploy/update.sh"  # (the newest code, the OCR and Whisper models; it starts the website)
else
  systemctl reset-failed "$SERVICE" 2>/dev/null || true
  systemctl start "$SERVICE"
fi
if [ -f "$B/etc/systemd/system/lingua-books-backup.timer" ] && [ -f "$APP/deploy/backup.sh" ]; then
  bash "$APP/deploy/backup.sh" --daily on >/dev/null && echo "(the nightly backup is on again)"
fi
up=""
for _ in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:$PORT/api/version" >/dev/null 2>&1; then up=1; break; fi
  sleep 1
done
read -r users books < <(python3 - "$DATA/library/library.db" <<'PY'
import sqlite3, sys
try:
    con = sqlite3.connect(sys.argv[1])
    print(*(con.execute(f'SELECT COUNT(*) FROM {t}').fetchone()[0] for t in ('users', 'books')))
except Exception:
    print('? ?')
PY
)

echo
if [ -n "$up" ]; then echo "Done: the website is running."; else echo "The website did not answer yet: see  journalctl -u $SERVICE -n 50"; fi
echo "Users: $users (in the backup: $USERS)   Books: $books (in the backup: $BOOKS)"
echo "What was on this server before is kept in: $KEEP"
echo "(delete it when all is fine:  rm -rf $KEEP)"
ip="$(hostname -I 2>/dev/null | awk '{print $1}')"
dns="$(getent ahostsv4 "$DOMAIN" 2>/dev/null | awk 'NR==1 {print $1}')"
if [ -n "$ip" ] && [ "$dns" != "$ip" ]; then
  echo
  echo "Last step: the domain $DOMAIN still leads to ${dns:-nowhere}, not to this server ($ip)."
  echo "At Hostinger: Domains → $DOMAIN → DNS → the A record \"@\" → put $ip → Save."
  echo "Then wait 5-30 minutes: https://$DOMAIN opens this server and its HTTPS starts by itself."
fi
