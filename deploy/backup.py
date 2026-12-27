#!/usr/bin/env python3
"""Lingua Books: the whole website in one file, to bring it back on this server or on a new one
(deploy/restore.sh). Run by deploy/backup.sh, as root.

The file (lingua-books-backup-<date>-<time>.tar.gz) has:
  data/       /var/lib/lingua-books: accounts, books, recordings, voices, translations (the
              databases copied safely while the site runs)
  app/        what the website keeps in its code folder (/opt/lingua-books) but not in git: the AI
              keys (web/server-config.json), people's new words (web/words), corrections …
  etc/        /etc/lingua-books.env (the admin e-mail, the setup code, the domain), the Caddyfile,
              the service
  deploy/     these scripts (restore.sh, setup-server.sh), as they were
  INFO.json   when, which domain, which code, how many users and books (first in the file)
  MANIFEST.json  each file's size and SHA-256 (last): restore.sh checks every file with it
Not in it (made again by setup-server.sh / update.sh): the code (GitHub), its Python packages,
the downloaded OCR and Whisper models, caches.
"""
import argparse
import datetime
import hashlib
import io
import json
import os
import shutil
import socket
import sqlite3
import subprocess
import sys
import tarfile
import tempfile
import time

DATA = os.environ.get('LB_DATA', '/var/lib/lingua-books')
APP = os.environ.get('LB_APP', '/opt/lingua-books')
ETC = os.environ.get('LB_ETC', '/etc')
OUT = os.environ.get('LB_BACKUPS', '/root/lingua-books-backups')
TOP = 'lingua-books-backup'
PREFIX = 'lingua-books-backup-'
# (temporary or made again: not saved)
SKIP_DATA = ('.cache', os.path.join('library', 'ocr-work'), os.path.join('voices', 'say'))  # (voices/say: sentences read aloud, made again when asked)
SKIP_APP = ('.venv', 'web/vendor', 'web/_build', 'web/recordings/say', 'node_modules', '__pycache__', '.pytest_cache')
# (if git cannot list them: the website's own files in its code folder, as .gitignore names them)
KNOWN_WEB = ('server-config.json', 'words', 'edits', 'transcripts', 'translations', 'recordings', 'library', 'hsk2-demo/assets')
SQLITE = b'SQLite format 3\x00'


def size_text(n):
    for unit in ('bytes', 'KB', 'MB', 'GB', 'TB'):
        if n < 1024 or unit == 'TB':
            return f'{n:.0f} {unit}' if unit == 'bytes' else f'{n:.1f} {unit}'
        n /= 1024


def say(text, quiet=False):
    if not quiet:
        print(text, flush=True)


def is_sqlite(path):
    try:
        with open(path, 'rb') as f:
            return f.read(16) == SQLITE
    except OSError:
        return False


def skipped(rel, skips):
    rel = rel.replace(os.sep, '/')
    return any(rel == s.replace(os.sep, '/') or rel.startswith(s.replace(os.sep, '/') + '/') for s in skips) \
        or any(part in ('__pycache__',) for part in rel.split('/'))


def walk(root, skips=()):
    """(relative path, full path) of every folder, file and link under root (not the skipped ones)."""
    found = []
    for here, dirs, files in os.walk(root):
        rel_here = os.path.relpath(here, root)
        rel_here = '' if rel_here == '.' else rel_here
        dirs[:] = sorted(d for d in dirs if not skipped(os.path.join(rel_here, d), skips))
        for d in dirs:
            found.append((os.path.join(rel_here, d).replace(os.sep, '/'), os.path.join(here, d)))
        for name in sorted(files):
            rel = os.path.join(rel_here, name)
            if not skipped(rel, skips):
                found.append((rel.replace(os.sep, '/'), os.path.join(here, name)))
    return found


def git(*args):
    return subprocess.run(['git', '-c', 'safe.directory=*', '-C', APP, *args], capture_output=True, text=True, timeout=120)


def app_extras():
    """The files in the code folder that are not in git (the website's own): (relative path, full path)."""
    items = []
    listed = git('ls-files', '--others', '--directory', '--exclude-standard', '--ignored') if os.path.isdir(os.path.join(APP, '.git')) else None
    untracked = git('ls-files', '--others', '--directory', '--exclude-standard') if listed else None
    if listed and listed.returncode == 0 and untracked.returncode == 0:
        names = {n.rstrip('/') for n in (listed.stdout + untracked.stdout).splitlines() if n.strip()}
    else:  # (no git here: the known ones)
        names = {f'web/{n}' for n in KNOWN_WEB if os.path.exists(os.path.join(APP, 'web', n))}
    for name in sorted(names):
        if skipped(name, SKIP_APP) or name.endswith('.pyc'):
            continue
        full = os.path.join(APP, name)
        if os.path.isdir(full) and not os.path.islink(full):
            items.append((name, full))
            items += [(f'{name}/{rel}', f) for rel, f in walk(full, [s[len(name) + 1:] for s in SKIP_APP if s.startswith(name + '/')])]
        elif os.path.lexists(full):
            items.append((name, full))
    return items


class Hashing:
    """A file read into the backup: its SHA-256 made from the very bytes saved."""
    def __init__(self, f):
        self.f, self.h, self.n = f, hashlib.sha256(), 0

    def read(self, n=-1):
        b = self.f.read(n)
        self.h.update(b)
        self.n += len(b)
        return b


def safe_copy_db(path, into):
    """A copy of a SQLite database made while the website may write to it (SQLite's own backup)."""
    st = os.stat(path)
    src = sqlite3.connect(path, timeout=60)
    dst = sqlite3.connect(into)
    try:
        src.backup(dst)
    finally:
        dst.close()
        src.close()
        for extra in ('-wal', '-shm'):  # (if this made them as root: the website's user can still write them)
            if os.path.exists(path + extra) and hasattr(os, 'chown'):
                try:
                    os.chown(path + extra, st.st_uid, st.st_gid)
                except OSError:
                    pass


def count(db, table):
    try:
        con = sqlite3.connect(db)
        try:
            return con.execute(f'SELECT COUNT(*) FROM {table}').fetchone()[0]
        finally:
            con.close()
    except sqlite3.Error:
        return None


def env_value(path, key):
    try:
        with open(path, encoding='utf-8') as f:
            for line in f:
                if line.startswith(key + '='):
                    return line.split('=', 1)[1].strip()
    except OSError:
        pass
    return ''


def plan():
    """[(name in the backup, full path)] of everything to save."""
    items = [(f'data/{rel}', full) for rel, full in walk(DATA, SKIP_DATA)
             if not os.path.abspath(full).startswith(os.path.abspath(OUT) + os.sep) and os.path.abspath(full) != os.path.abspath(OUT)]
    items = [('data', DATA)] + items
    items += [(f'app/{rel}', full) for rel, full in app_extras()]
    for rel in ('lingua-books.env', 'caddy/Caddyfile', 'systemd/system/lingua-books.service', 'systemd/system/lingua-books.service.d',
                'systemd/system/lingua-books-backup.service', 'systemd/system/lingua-books-backup.timer'):
        full = os.path.join(ETC, rel)
        if os.path.isdir(full):
            items.append((f'etc/{rel}', full))
            items += [(f'etc/{rel}/{r}', f) for r, f in walk(full)]
        elif os.path.isfile(full):
            items.append((f'etc/{rel}', full))
    here = os.path.dirname(os.path.abspath(__file__))
    for name in ('restore.sh', 'setup-server.sh', 'update.sh', 'backup.sh', 'backup.py', 'README.md'):
        if os.path.isfile(os.path.join(here, name)):
            items.append((f'deploy/{name}', os.path.join(here, name)))
    return items


def make(keep=3, quiet=False):
    if not os.path.isdir(DATA):
        sys.exit(f'There is no data folder {DATA}: is the website installed on this server?')
    os.makedirs(OUT, exist_ok=True)
    try:
        os.chmod(OUT, 0o700)  # (the backups have the keys and everyone's data: only root reads them)
    except OSError:
        pass
    return _make(keep, quiet)


def _make(keep, quiet):
    stamp = datetime.datetime.now().strftime('%Y-%m-%d-%H%M')
    final = os.path.join(OUT, f'{PREFIX}{stamp}.tar.gz')
    part = final + '.part'
    try:
        return _write(final, part, keep, quiet)
    except BaseException:
        if os.path.exists(part):
            os.remove(part)  # (an unfinished backup is not kept: it would only take the space)
        raise


def _write(final, part, keep, quiet):
    started = time.time()
    say('Listing the files…', quiet)
    items = plan()
    total = sum(os.path.getsize(f) for _, f in items if os.path.isfile(f) and not os.path.islink(f))
    free = shutil.disk_usage(OUT).free
    if free < total * 1.05 + 500 * 1024 ** 2:
        sys.exit(f'Not enough free space in {OUT}: the backup needs about {size_text(total)}, there is {size_text(free)} free.\n'
                 f'Delete old backups there (ls -lh {OUT}), or make it elsewhere: --to /another/folder')
    env = os.path.join(ETC, 'lingua-books.env')
    url = env_value(env, 'LB_PUBLIC_URL')
    repo = git('remote', 'get-url', 'origin')
    head = git('log', '-1', '--format=%h %s')
    manifest, done, last = {}, 0, time.time()
    with tempfile.TemporaryDirectory(prefix='lb-backup-') as tmp:
        # The databases first: copied safely (the website may write to them meanwhile).
        dbs = {}
        for name, full in items:
            if os.path.isfile(full) and not os.path.islink(full) and is_sqlite(full):
                copy = os.path.join(tmp, f'{len(dbs)}.db')
                safe_copy_db(full, copy)
                dbs[full] = copy
        skip = {db + extra for db in dbs for extra in ('-wal', '-shm', '-journal')}  # (in the copies already)
        main_db = os.path.join(DATA, 'library', 'library.db')
        info = {
            'made': datetime.datetime.now().isoformat(timespec='seconds'),
            'server': socket.gethostname(),
            'domain': url.replace('https://', '').replace('http://', '').strip('/'),
            'public_url': url,
            'repo': repo.stdout.strip() if repo.returncode == 0 else '',
            'code': head.stdout.strip() if head.returncode == 0 else '',
            'users': count(dbs.get(main_db, ''), 'users') if main_db in dbs else None,
            'books': count(dbs.get(main_db, ''), 'books') if main_db in dbs else None,
            'files': sum(1 for _, f in items if os.path.isfile(f) and f not in skip),
            'bytes': total,
            'data_dir': DATA, 'app_dir': APP,
        }
        say(f"Saving {info['files']} files ({size_text(total)}): {info['users']} users, {info['books']} books…", quiet)
        os.umask(0o077)
        with tarfile.open(part, 'w:gz', compresslevel=1, format=tarfile.PAX_FORMAT) as tar:
            def add_bytes(name, data):
                t = tarfile.TarInfo(f'{TOP}/{name}')
                t.size, t.mtime, t.mode = len(data), int(time.time()), 0o600
                tar.addfile(t, io.BytesIO(data))
            add_bytes('INFO.json', json.dumps(info, indent=1, ensure_ascii=False).encode())
            add_bytes('INFO.txt', (
                f"Lingua Books backup, made {info['made']} on {info['server']}\n"
                f"Website: {info['public_url'] or '(no domain set)'}\n"
                f"Code: {info['code']} from {info['repo']}\n"
                f"Users: {info['users']}   Books: {info['books']}   Files: {info['files']} ({size_text(total)})\n\n"
                "To put it back (this server or a new one), as root:\n"
                "    bash restore.sh THIS-FILE.tar.gz\n"
                "(restore.sh: from GitHub, deploy/restore.sh, or in this file: lingua-books-backup/deploy/restore.sh)\n").encode())
            for name, full in items:
                if full in skip:
                    continue
                arc = f'{TOP}/{name}'
                if os.path.islink(full) or os.path.isdir(full):
                    t = tar.gettarinfo(full, arc)
                    t.uid = t.gid = 0
                    t.uname = t.gname = ''
                    tar.addfile(t)
                    continue
                source = dbs.get(full, full)
                try:
                    with open(source, 'rb') as f:
                        st = os.fstat(f.fileno())
                        t = tarfile.TarInfo(arc)
                        t.size, t.mtime, t.mode = st.st_size, int(os.stat(full).st_mtime), st.st_mode & 0o777
                        reader = Hashing(f)
                        tar.addfile(t, reader)
                except FileNotFoundError:
                    continue  # (deleted meanwhile: e.g. a temporary file)
                except OSError as e:
                    raise SystemExit(f'{full} changed while it was saved ({e}). Run the backup again (or with --stop).')
                manifest[name] = [reader.n, reader.h.hexdigest()]
                done += reader.n
                if not quiet and time.time() - last > 10:
                    last = time.time()
                    print(f'  … {size_text(done)} of {size_text(total)}', flush=True)
            add_bytes('MANIFEST.json', json.dumps({'files': manifest}, ensure_ascii=False).encode())
    # Read back once: every file as saved (a damaged backup is found now, not on the day it is needed).
    say('Checking the backup file…', quiet)
    seen = 0
    with tarfile.open(part, 'r:gz') as tar:
        for m in tar:
            name = m.name[len(TOP) + 1:]
            if m.isfile() and name in manifest:
                h = hashlib.sha256()
                with tar.extractfile(m) as f:
                    for block in iter(lambda: f.read(1 << 20), b''):
                        h.update(block)
                if h.hexdigest() != manifest[name][1]:
                    raise SystemExit(f'The backup file is damaged ({name}). Nothing was kept: run it again.')
                seen += 1
    if seen != len(manifest):
        raise SystemExit(f'The backup file is incomplete ({seen} of {len(manifest)} files). Run it again.')
    os.replace(part, final)
    old = sorted(f for f in os.listdir(OUT) if f.startswith(PREFIX) and f.endswith('.tar.gz'))
    for name in old[:-keep] if keep > 0 else []:
        os.remove(os.path.join(OUT, name))
        say(f'(old backup deleted: {name})', quiet)
    for name in os.listdir(OUT):  # (unfinished ones, from a backup stopped halfway)
        if name.endswith('.tar.gz.part') and os.path.join(OUT, name) != part:
            os.remove(os.path.join(OUT, name))
    size = os.path.getsize(final)
    print(f"Saved: {final} ({size_text(size)}, checked; {info['users']} users, {info['books']} books, "
          f"{len(manifest)} files; {time.time() - started:.0f} s)", flush=True)
    if not quiet:
        print('Keep a copy away from this server. On your computer, in PowerShell:\n'
              f"    scp root@{info['domain'] or 'SERVER-IP'}:{final} .", flush=True)
    return final


def main():
    global OUT
    p = argparse.ArgumentParser(description='Lingua Books: back up the whole website in one file.')
    p.add_argument('--keep', type=int, default=3, help='how many backups to keep in the folder (the oldest are deleted; 0: all)')
    p.add_argument('--to', help=f'the folder for the backup (default {OUT})')
    p.add_argument('--quiet', action='store_true', help='only the last line (for the daily backup)')
    a = p.parse_args()
    if a.to:
        OUT = os.path.abspath(a.to)
    make(keep=a.keep, quiet=a.quiet)


if __name__ == '__main__':
    main()
