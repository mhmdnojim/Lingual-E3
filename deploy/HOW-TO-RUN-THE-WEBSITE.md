# How to run the Lingua Books website

This guide is for the people who look after **https://dolinguabooks.com**. You don't need to
know programming. You copy the commands below and paste them into the server's terminal.

More details for programmers are in [README.md](README.md) (in this folder).

---

## 1. The parts, and where they are

| Part | Where | What it is |
|---|---|---|
| **Code** | GitHub: https://github.com/mhmdnojim/Lingual-E3 (branch `main`) | The app itself. The owner changes it on a laptop and *pushes* it to GitHub. |
| **Server** | Hostinger → **VPS** (KVM 4, Ubuntu 26.04 LTS), named `srv2313191.hstgr.cloud` | The computer that runs the website, day and night. |
| **Domain** | Hostinger → **Domains** → `dolinguabooks.com` | The website's name. Its **A record** says which server it goes to. |
| **People's data** | On the server, in `/var/lib/lingua-books` | Accounts, books, recordings, translations. **Only on the server**: back it up (part 4). |
| **Settings** | On the server, in `/etc/lingua-books.env` | The owner's e-mail, the owner setup code, the website's address. Secret. |
| **Keys** | On the server, in `/opt/lingua-books/web/server-config.json` | AI keys, Google sign-in, the e-mail account. Set in **Admin → API**. Secret. |

```
owner's laptop ── push ──▶ GitHub ── update.sh ──▶ server ──▶ https://dolinguabooks.com
```

---

## 2. Open the server's terminal

1. Log in to **hPanel** (hostinger.com).
2. Go to **VPS** → **Manage** → **Browser terminal**. You are logged in as `root`, the main user.
3. Paste a command (right-click → Paste, or Ctrl+Shift+V), then press **Enter**.

**Important:**
- When a command asks a question, type the answer or press **Enter**. **Do not press Ctrl+C**:
  it stops the command. (If you typed an e-mail and saw `command not found`, the command was
  stopped. Run it again.)
- When you type a password in the terminal, **nothing shows on the screen**. That's normal.

---

## 3. Update the website (after the owner pushes a change)

```
bash /opt/lingua-books/deploy/update.sh
```

It takes from a few seconds to a few minutes. Then open the website and press **Ctrl+F5**, so the
browser loads the new version.

---

## 4. Backups

**Turn on a backup every night** (once is enough; it runs at 03:30 every night):
```
bash /opt/lingua-books/deploy/backup.sh --daily on
```

**Make a backup now:**
```
bash /opt/lingua-books/deploy/backup.sh
```

- Backups are kept in `/root/lingua-books-backups`. The 3 newest stay; older ones are deleted.
- **Keep a copy away from the server too.** If the server is lost, its backups are lost with it.
  On your computer, in PowerShell (`backup.sh` prints this line with the real file name):
  ```
  scp root@dolinguabooks.com:/root/lingua-books-backups/lingua-books-backup-DATE.tar.gz .
  ```
- Hostinger can also save the whole server: hPanel → VPS → **Snapshots & backups** → **Create snapshot**.

**Pay the server on time.** When the VPS subscription ends, Hostinger stops the server, and after
a few weeks deletes it with everything on it. Keep **auto-renewal** on for the VPS and the domain.

---

## 5. Forgotten passwords

### For everyone: "Forgot password?"

In the **Log in** window there is a **Forgot password?** link.
1. The person types their e-mail and presses **Send me a code**.
2. The website e-mails them an **8-digit code**. It works for **30 minutes**, for 5 tries.
3. They type the code and a new password. They are logged in, and logged out on every other device.

This works only after the owner gives the website an **e-mail account to send from** (next part).
Until then, the link says: "Ask the website's admin".

### The owner: give the website an e-mail account (once)

Log in as the owner → **Admin** → **API** → **E-mail (for "Forgot password?")**. Fill in:

| | With Gmail | With a Hostinger mailbox |
|---|---|---|
| **Server** | `smtp.gmail.com` | `smtp.hostinger.com` |
| **Port** | `465` | `465` |
| **E-mail address** | your Gmail address | the mailbox, e.g. `no-reply@dolinguabooks.com` |
| **Password** | an **App password** (see below), not your usual password | the mailbox's password |
| **Sender's name** | `Lingua Books` | `Lingua Books` |

Then press **Save e-mail**, then **Send a test e-mail**. A test e-mail comes to the owner's
address. Look in spam too.

**A Gmail App password:**
1. Open https://myaccount.google.com → **Security**.
2. Turn on **2-Step Verification**, if it is off.
3. Open https://myaccount.google.com/apppasswords, type the name `Lingua Books`, and press **Create**.
4. Copy the 16-letter password into the **Password** box.

**If the test fails:**
- "refused the address or password": check the password. Gmail needs the App password.
- "could not be reached": try port **587**. If that fails too, ask Hostinger support to allow
  outgoing e-mail (ports 465 and 587) from the VPS.

The password is kept on the server only, and the page never shows it again.

### An admin sets a new password for someone

**Admin** → **Users** → open the account → type a new password → **Set the new password**.
Tell the person their new password. They are logged out everywhere.

### The owner forgot their own password

In the server's terminal:
```
bash /opt/lingua-books/deploy/reset-password.sh
```
1. **E-mail:** press **Enter** for the owner's e-mail (or type another account's e-mail).
2. **New password:** type it (nothing shows on the screen) and press **Enter**.

Then log in on the website with the new password. Leave the **owner setup code** box empty.

If the website says "Too many tries", wait 15 minutes, or run `systemctl restart lingua-books`.

---

## 6. Adding a book: the steps

After a PDF or photos are uploaded, the book is made in steps, in one window:

1. **Add the file**: the upload.
2. **Check the pages** (optional): boxes show where the text of each page is, and numbers show the
   order it is read in. Fix a wrong box if you like. Nothing is read yet. Then press
   **Apply changes & build the book**.
3. **Build the book**: now every page is read (OCR), a few pages at a time. It shows how many pages
   are read and about how long is left. A Chinese book of 260 pages can take an hour or more.
   When it is done, the next step opens by itself.
4. to 7. **Audio & video**, **Voice & sharing**, **Translations & voices** (admins), **Finish**: each says what it is for; the optional ones can be skipped with Next.
   In **Audio & video**, **Add a folder…** takes every recording in the folder, its subfolders too
   ("Unit 1", "Unit 2"…). It sends only the recordings the book doesn't have yet: a recording with the
   same file name is skipped. So when new units are added to the folder, add the whole folder again and
   only the new ones are sent. **Stop** (beside the Add buttons while it sends) stops sending; those
   sent stay, and adding the folder again sends the rest.
   A play button goes on the page where each one's number is printed:
   - a CD track: `…_1.26.mp3` goes where **1.26** is printed (or **15-4** beside a loudspeaker);
   - a word list, one recording for each word: `121. 等到.mp3` goes beside **121 等到** (the number with the
     same word after it). If the word is also in the unit's "Target words" table on that page, the
     button goes beside the word's own entry.

   Recordings not found on any page are named under the buttons. Put them by hand (correction mode →
   **Audio** tab: **Add a play button** puts a new button in the middle of the page; click its recording in
   the list, or double-click the button to choose one or upload a file; drag it where it goes), or fix
   the page's text and press **Put their buttons on the pages again**.

   In the Audio tab each button shows the name of its recording above it. A click on a button marks
   its file in the list (and scrolls to it); then **Delete** takes that button away from the page. The
   search puts the name or number typed first: "5" finds "5. 爸爸" before "50." and "195.".

- A click outside the window does not close it. If you close it with ×, the book goes on being built
  on the server. **My books** shows how far it is.
- A page that takes too long to read (a big photo, or a busy server) does not stop the book. The book
  is made without that page's words, and step 3 names the page. To read it again: Check the pages →
  that page → Read tab → **Read this page only**.

**Flashcards.** When the book is ready, its owner (or an admin) opens the book, presses the
**Flashcards** button (C) and then **Build the flashcards from the book**. The app reads every page
once and makes the new words and new sentences of each unit and lesson, the sentence printed after
each word, and (Chinese) the pinyin of all of them. If the book has no printed word lists at all, each
lesson's words are the words of its text that no earlier lesson had. The cards are kept on the server
in the book's folder (`/var/lib/lingua-books/books/<book>/cards.json`), so they are part of the backup, and everyone who can
open the book gets the same cards, with nothing to build. After correcting pages or the Contents,
build them again: ⚙ in the Flashcards window → **Build again from the book**. Each reader's own
"I knew it" answers stay in their own browser.
- Building also **translates every card** into the language chosen in Settings → Translation (a
  Chinese book: English) and keeps the translations with the cards, so they show at once, for
  everyone. A meaning printed in the book needs no translation.
- If the translation stops (Stop, the window closed, or the translator refusing), what was done is
  kept. The line above the card then says "N cards are not translated into English yet": press
  **Translate them now** to finish. For another language, choose it in Settings → Translation, then
  ⚙ → **Translate the cards into …**.
- If one card can't be translated, it says why ("Not translated: …") and has **Try again**.

**A clearer copy of the same PDF.** A finished PDF book can get a better scan of the same book in place
of its PDF, and everything else stays: the text and its corrections, the play buttons, the scripts, the
page layouts, the translations, voices and flashcards, and the pictures replaced on pages. Only the
pictures of the pages are drawn again, the same size as before, so every button and box keeps its place.
The words are not read again. Three places do it:

- **My books** → the book's ⋮ menu → **Replace the PDF with a better copy…**
- the book's **Settings and sharing…** → **The PDF**
- the page layouts of the book (an admin: the steps above them) → step **1 Add the file**. After it is
  done, **Next: check the pages** shows the new pages.

The new PDF must have the same number of pages, each of about the same shape; if not, the website
refuses it, names the page, and the old PDF stays.

---

## 7. Move the website to a new server

This is what we did on 28 December 2026, when the old server's subscription ended.

**1. Book the new VPS** in Hostinger. Operating system: **Plain OS → Ubuntu 26.04 LTS** (or
24.04 LTS). Don't choose a template with an app or a control panel. Write down its name
(`srvNNNNNNN.hstgr.cloud`) and its **IPv4** (hPanel → VPS → Overview).

**2. If you want to keep the old data:** on the old server, make a backup with
`bash /opt/lingua-books/deploy/backup.sh --stop`, then follow
"Move to a new server" in [README.md](README.md) (`restore.sh`). After that, go to step 5 below.
**If you start empty** (as we did), go on with step 3.

**3. Install the website** on the new server (in its Browser terminal). Replace
`srvNNNNNNN.hstgr.cloud` with the new server's name:
```
curl -O https://raw.githubusercontent.com/mhmdnojim/Lingual-E3/main/deploy/setup-server.sh
bash setup-server.sh srvNNNNNNN.hstgr.cloud https://github.com/mhmdnojim/Lingual-E3.git
```
- We use the server's own name first, because the domain still goes to the old server. If the
  domain already points to the new server, write `dolinguabooks.com` instead and skip step 6.
- It takes 15–30 minutes. At the two questions, press **Enter**.
- At the end it shows **Done** and an **owner setup code**. Keep the code private.

**4. Make the owner's account.** Open `https://srvNNNNNNN.hstgr.cloud/web/`, then
**Create an account** with the owner's e-mail (the one the setup showed), and type the
**owner setup code**. This account is now the admin.

**5. Point the domain to the new server.** hPanel → **Domains** → dolinguabooks.com → **Manage**
→ **DNS / Nameservers**:
- Find the record **Type A, Name @**, press **Edit**, put the **new IPv4**, and save.
- Keep **CNAME www → dolinguabooks.com** as it is.
- Delete other A records that still point to the old server's IP.
- Don't press **Add Record** at the top of the page: it adds a second copy of the record.

It works after 5–30 minutes. To check, in PowerShell on your computer:
`nslookup dolinguabooks.com 8.8.8.8`. It must show the new IP.

**6. Switch the server from its own name to dolinguabooks.com.** Do this only after step 5
shows the new IP. Replace `srvNNNNNNN.hstgr.cloud` with the server's name, then paste it all:
```
sed -i 's#^LB_PUBLIC_URL=.*#LB_PUBLIC_URL=https://dolinguabooks.com#' /etc/lingua-books.env
cat > /etc/caddy/Caddyfile <<'EOF'
dolinguabooks.com {
    encode gzip
    reverse_proxy 127.0.0.1:8765
}

www.dolinguabooks.com {
    redir https://dolinguabooks.com{uri} permanent
}

srvNNNNNNN.hstgr.cloud {
    redir https://dolinguabooks.com{uri} permanent
}
EOF
systemctl reload caddy && systemctl restart lingua-books && echo OK
```
When it prints **OK**, wait one minute (the server gets its HTTPS certificate). Then
https://dolinguabooks.com/web/ opens, and www and the server's own name lead there.

**7. Set things up again** (if you started empty):
- **Admin → API**: the AI keys (ElevenLabs, OpenAI), the Google sign-in client ID, and the
  e-mail account (part 5).
- Turn on the nightly backup (part 4).
- Upload the books again.

**8. Keep the old server for a few days**, until everything works. Then cancel it, or let it end.

---

## 8. The domain

- `dolinguabooks.com` is paid until **9 November 2027**. Keep **auto-renewal** on.
- **The records** (hPanel → Domains → dolinguabooks.com → DNS / Nameservers):

  | Type | Name | Points to |
  |---|---|---|
  | A | `@` | the server's IPv4 (since 28 Dec 2026: `72.60.195.230`) |
  | CNAME | `www` | `dolinguabooks.com` |

- **If the domain is in a Hostinger account you can't open** (closed, or nobody has the password):
  in the account you use now, open Hostinger's support **chat** and ask them to verify that the
  domain is yours and move it to this account. They ask for proof, such as old receipts or the
  old account's e-mail. Their help pages: "How to verify domain ownership at Hostinger" and
  "How to move a domain between Hostinger accounts". For us it took less than a day.

---

## 9. When something is wrong

| What you see | What to do |
|---|---|
| The website doesn't open at all | `systemctl restart lingua-books`, then look: `systemctl status lingua-books --no-pager` |
| You need to see the app's errors | `journalctl -u lingua-books -n 50 --no-pager` |
| HTTPS error, or "not secure" | Check that the domain points to this server (part 7, step 5). Then `systemctl restart caddy` and `journalctl -u caddy -n 50 --no-pager` |
| Building a book stopped with an error | Press **Try again** in step 3. If the window is closed: open the book from **My books** (it opens at step 2) and press **Apply changes & build the book**. The pages read already are kept, so it goes faster. |
| Translations & voices says Microsoft's voices said "too many" (429) | Nothing to do: it waits (10, 20, 40, then 60 minutes), then goes on one sound at a time by itself. Only after about 4 hours of refusals does it stop; then press **Start** later. To open that step again: open the book, press **Open page layouts** in the top bar, then click **Translations & voices**. |
| The page is empty or old after a change | Press **Ctrl+F5**. The app keeps a copy in the browser so it works offline. |
| "Too many tries" when logging in | Wait 15 minutes, or `systemctl restart lingua-books` |
| `command not found` after typing an e-mail | Ctrl+C stopped the command at its question. Run the command again and press Enter. |
| The disk is full | `df -h /`. Old backups are in `/root/lingua-books-backups`. |

---

## 10. Keep these secret

Never put these in a chat, a screenshot you share, or the GitHub code (**the GitHub code is
public**):
- the **owner setup code**, and the file `/etc/lingua-books.env`;
- the **AI keys** and the **e-mail password** (Admin → API);
- the server's **root password** and your Hostinger password.

To let someone help with users and books, make them a **helper admin**: Admin → Users → their
account → **Make admin**. Only the owner can change the API keys and other admins.
