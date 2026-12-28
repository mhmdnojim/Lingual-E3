#!/usr/bin/env bash
# Sets up Lingua Books as a public website on a new Ubuntu server (22.04, 24.04 or 26.04). Once, as root:
#
#     bash setup-server.sh books.example.com git@github.com:YOUR-NAME/YOUR-REPO.git
#
# It installs Python, Tesseract (reads photos of pages), LibreOffice (makes Word files into PDFs) and
# Caddy (the web server that gets the HTTPS certificate by itself), copies the code from GitHub, asks
# for the admin's e-mail address, and starts the app as a service that also starts again after a
# restart of the server.
# The website starts with an empty library: sign up with the admin's e-mail and add books.
set -euo pipefail
DOMAIN="${1:?Give the domain, e.g. books.example.com}"
REPO="${2:?Give the GitHub address of the repository, e.g. git@github.com:you/lingua-books.git}"
APP=/opt/lingua-books        # the code (from GitHub)
DATA=/var/lib/lingua-books   # accounts, books, MP3s, translations (never touched by updates)

echo "== Programs"
# A new server first installs its own updates by itself (unattended-upgrades): meanwhile nothing
# else can be installed. Wait for it (up to 30 minutes) instead of stopping.
apt() { apt-get -o DPkg::Lock::Timeout=1800 "$@"; }
if pgrep -f '/usr/bin/unattended-upgrade' >/dev/null; then
  echo "Ubuntu is installing its own updates first: waiting until it has finished (a few minutes)…"
fi
. /etc/os-release 2>/dev/null || true
case "${VERSION_ID:-}" in
  22.04|24.04|26.04) echo "Ubuntu ${VERSION_ID}" ;;
  *) echo "This is ${PRETTY_NAME:-an unknown system}: the setup is made for Ubuntu 22.04, 24.04 or 26.04 (it goes on; something may be missing)." ;;
esac
apt update -q
# What the website cannot work without
apt install -y -q python3 python3-venv unar git curl gpg openssl tesseract-ocr tesseract-ocr-eng
# The languages Tesseract reads pages in (one by one if they cannot all be installed together:
# a newer Ubuntu may lack one; the others are still installed)
OCR_LANGS="tesseract-ocr-rus tesseract-ocr-bul tesseract-ocr-fas tesseract-ocr-urd tesseract-ocr-ind tesseract-ocr-tur tesseract-ocr-fra
  tesseract-ocr-chi-sim tesseract-ocr-chi-tra tesseract-ocr-spa tesseract-ocr-deu tesseract-ocr-jpn tesseract-ocr-kor tesseract-ocr-ara"
# shellcheck disable=SC2086
apt install -y -q $OCR_LANGS || for p in $OCR_LANGS; do
  apt install -y -q "$p" || echo "The OCR language $p could not be installed: scans in it cannot be read yet."
done
# Caddy (HTTPS): from Caddy's own packages (the newest); if they cannot be used (e.g. a newer Ubuntu's
# stricter key checks), from Ubuntu's own packages.
if ! command -v caddy >/dev/null; then
  apt install -y -q debian-keyring debian-archive-keyring apt-transport-https || true  # (helpers Caddy's guide asks for; not needed on every Ubuntu)
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --batch --yes --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg || true
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list || true
  { apt update -q && apt install -y -q caddy; } || true
fi
if ! command -v caddy >/dev/null; then
  echo "Caddy's own packages could not be used: Caddy from Ubuntu's packages instead."
  rm -f /etc/apt/sources.list.d/caddy-stable.list
  apt update -q
  apt install -y -q caddy
fi
# LibreOffice (without its windows) makes the Word files of books into PDFs (web/office.py), with the
# fonts of Chinese and those of Word's own documents (Calibri, Cambria: the same sizes).
apt install -y -q libreoffice-writer-nogui fonts-noto-cjk fonts-crosextra-carlito fonts-crosextra-caladea \
  || apt install -y -q libreoffice-writer fonts-noto-cjk

echo "== The app's own user and folders"
id lingua >/dev/null 2>&1 || useradd --system --home-dir "$DATA" --create-home --shell /usr/sbin/nologin lingua
mkdir -p "$DATA/library" "$DATA/voices" "$DATA/translations"
chown -R lingua:lingua "$DATA"

echo "== The code from GitHub"
if [ ! -d "$APP/.git" ]; then
  if [[ "$REPO" == git@* ]]; then
    # A private repository: the server gets its own key, which you allow (read only) on GitHub.
    if [ ! -f "$DATA/.ssh/id_ed25519" ]; then
      sudo -u lingua mkdir -p "$DATA/.ssh"
      sudo -u lingua ssh-keygen -q -t ed25519 -N '' -C "lingua-books-server" -f "$DATA/.ssh/id_ed25519"
    fi
    sudo -u lingua sh -c "ssh-keyscan -q github.com >> '$DATA/.ssh/known_hosts'"
    echo
    echo "On GitHub, open the repository → Settings → Deploy keys → Add deploy key,"
    echo "give it a name (e.g. server), paste this line and save (leave \"Allow write access\" off):"
    echo
    cat "$DATA/.ssh/id_ed25519.pub"
    echo
    read -rp "Press Enter when the key is added... " _
  fi
  mkdir -p "$APP" && chown lingua:lingua "$APP"
  sudo -u lingua git clone "$REPO" "$APP"
fi

echo "== Python packages"
[ -d "$APP/.venv" ] || sudo -u lingua python3 -m venv "$APP/.venv"
sudo -u lingua "$APP/.venv/bin/pip" install -q --upgrade pip
sudo -u lingua "$APP/.venv/bin/pip" install -q -r "$APP/web/requirements.txt"

echo "== Settings"
if [ ! -f /etc/lingua-books.env ]; then
  # (Enter: the address in brackets; anything that is not an e-mail address, e.g. "y": asked again)
  while :; do
    read -rp "Your admin e-mail (Enter: mhmd.nojim@gmail.com): " ADMIN
    ADMIN=${ADMIN:-mhmd.nojim@gmail.com}
    [[ "$ADMIN" == ?*@?*.?* ]] && break
    echo "That is not an e-mail address. Type it, or press Enter for the one in brackets."
  done
  while :; do
    read -rp "E-mail address for questions and copyright complaints, shown in the terms (Enter: $ADMIN): " CONTACT
    CONTACT=${CONTACT:-$ADMIN}
    [[ "$CONTACT" == ?*@?*.?* ]] && break
    echo "That is not an e-mail address. Type it, or press Enter for the one in brackets."
  done
  ADMIN_SETUP_TOKEN=$(openssl rand -hex 16)
  umask 077
  cat > /etc/lingua-books.env <<EOF
LB_ADMIN_EMAIL=$ADMIN
LB_CONTACT_EMAIL=${CONTACT:-$ADMIN}
LB_DATA_DIR=$DATA/library
AEF_RECORDINGS_DIR=$DATA/voices
AEF_TRANSLATIONS_DIR=$DATA/translations
LB_REQUIRE_SUBSCRIPTION=1
LB_PUBLIC_URL=https://$DOMAIN
LB_ADMIN_SETUP_TOKEN=$ADMIN_SETUP_TOKEN
EOF
fi

echo "== The app as a service"
cat > /etc/systemd/system/lingua-books.service <<EOF
[Unit]
Description=Lingua Books
After=network-online.target

[Service]
User=lingua
EnvironmentFile=/etc/lingua-books.env
WorkingDirectory=$APP
ExecStart=$APP/.venv/bin/python $APP/web/server.py --public --proxy --no-browser --port 8765
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable --now lingua-books

echo "== HTTPS for $DOMAIN"
cat > /etc/caddy/Caddyfile <<EOF
$DOMAIN {
	encode gzip
	reverse_proxy 127.0.0.1:8765
}
EOF
# A whole domain (example.com, not books.example.com): www.example.com leads to it too
# (its DNS: a CNAME "www" to the domain, or an A record to this server).
if [ "$(echo "$DOMAIN" | tr -cd . | wc -c)" -eq 1 ]; then
  cat >> /etc/caddy/Caddyfile <<EOF

www.$DOMAIN {
	redir https://$DOMAIN{uri} permanent
}
EOF
fi
systemctl reload caddy || systemctl restart caddy
if command -v ufw >/dev/null && ufw status | grep -q active; then ufw allow 80,443/tcp; fi

echo "== Speech recognition (Whisper) and the accurate OCR models (once: a few minutes)"
# (the same steps as an update: deploy/update.sh, without taking the code again)
LB_UPDATE_NEW=1 bash "$APP/deploy/update.sh" \
  || echo "Some extras could not be installed now: run  bash $APP/deploy/update.sh  later (the website works without them)."

echo
echo "Done. Open https://$DOMAIN and create your admin account using the configured e-mail address."
if [ -n "${ADMIN_SETUP_TOKEN:-}" ]; then
  echo "Owner setup code (enter once during admin sign-up): $ADMIN_SETUP_TOKEN"
  echo "Keep this code private. It is also stored in /etc/lingua-books.env."
fi
