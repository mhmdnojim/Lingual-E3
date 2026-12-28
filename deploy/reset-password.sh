#!/usr/bin/env bash
# A new password for an account of the website, set on the server (as root):
#   bash /opt/lingua-books/deploy/reset-password.sh
# It asks for the e-mail (Enter: the owner's, LB_ADMIN_EMAIL) and the new password (not shown as
# it is typed). The account is logged out everywhere. Use it when the owner forgot the password and
# the website cannot send e-mails yet ("Forgot password?" needs Admin → API → E-mail); other
# accounts get a new password from an admin too (Admin → Users → the account → Set the new password).
set -euo pipefail
APP=/opt/lingua-books
ENV_FILE=/etc/lingua-books.env
[ "$(id -u)" -eq 0 ] || { echo "Run it as root."; exit 1; }
[ -f "$ENV_FILE" ] || { echo "$ENV_FILE is missing: is the website set up on this server?"; exit 1; }
DATA_DIR=$(grep -E '^LB_DATA_DIR=' "$ENV_FILE" | cut -d= -f2- || true)
ADMIN=$(grep -E '^LB_ADMIN_EMAIL=' "$ENV_FILE" | cut -d= -f2- || true)
[ -n "$DATA_DIR" ] || { echo "LB_DATA_DIR is not in $ENV_FILE."; exit 1; }
cd "$APP/web"
sudo -u lingua env LB_DATA_DIR="$DATA_DIR" LB_ADMIN_EMAIL="$ADMIN" "$APP/.venv/bin/python" -c '
import os, getpass, accounts, db
owner = os.environ.get("LB_ADMIN_EMAIL", "").split(",")[0].strip().lower()
email = input("E-mail (Enter: " + owner + "): ").strip().lower() or owner
u = db.one("SELECT id FROM users WHERE email = ?", (email,))
if not u: raise SystemExit("No account with this e-mail: nothing changed.")
pw = getpass.getpass("New password (at least 8 characters; it is not shown as you type): ")
if len(pw) < 8: raise SystemExit("Too short: nothing changed.")
db.run("UPDATE users SET pw = ?, version = version + 1 WHERE id = ?", (accounts.hash_password(pw), u["id"]))
db.run("DELETE FROM password_resets WHERE user_id = ?", (u["id"],))
print("Password changed for " + email + ". Log in with it now.")
'
