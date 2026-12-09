"""deploy/backup.py: one file with the whole website (a stand-in server in a temporary folder)."""
import hashlib
import importlib.util
import json
import os
import sqlite3
import subprocess
import sys
import tarfile
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def load(env):
    """deploy/backup.py with the folders of env (it reads them when it is loaded)."""
    old = {k: os.environ.get(k) for k in env}
    os.environ.update(env)
    try:
        spec = importlib.util.spec_from_file_location('lb_backup', os.path.join(ROOT, 'deploy', 'backup.py'))
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module
    finally:
        for k, v in old.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


def write(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'wb') as f:
        f.write(data if isinstance(data, bytes) else data.encode('utf-8'))


class BackupTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        t = self.tmp.name
        self.data, self.app, self.etc, self.out = (os.path.join(t, p) for p in ('data', 'app', 'etc', 'out'))
        db = os.path.join(self.data, 'library', 'library.db')
        os.makedirs(os.path.dirname(db))
        con = sqlite3.connect(db)
        con.execute('PRAGMA journal_mode=WAL')
        con.execute('CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT)')
        con.execute('CREATE TABLE books (id TEXT PRIMARY KEY)')
        con.executemany('INSERT INTO users(email) VALUES (?)', [('a@x',), ('b@x',)])
        con.execute("INSERT INTO books VALUES ('BK1')")
        con.commit()
        self.open_db = con  # (kept open, as by the website: its -wal file is there)
        write(os.path.join(self.data, 'library', 'books', 'BK1', 'pages', '1.webp'), os.urandom(5000))
        write(os.path.join(self.data, 'library', 'books', 'BK1', 'migration-media', 'Track 1 – 中文.mp3'), os.urandom(300))
        write(os.path.join(self.data, 'library', 'ocr-work', 'regions', 'x.png'), b'temporary')
        write(os.path.join(self.data, '.cache', 'pip', 'big'), b'cache')
        write(os.path.join(self.data, 'voices', 'v.mp3'), b'voice')
        write(os.path.join(self.app, '.gitignore'), '/web/words/\n/web/server-config.json\n/web/vendor/\n/.venv/\n__pycache__/\n')
        write(os.path.join(self.app, 'web', 'server.py'), 'print(1)\n')
        git = ['git', '-c', 'user.name=t', '-c', 'user.email=t@t', '-C', self.app]
        subprocess.run(['git', 'init', '-q', self.app], check=True)
        subprocess.run([*git, 'add', '-A'], check=True)
        subprocess.run([*git, 'commit', '-qm', 'code'], check=True)
        write(os.path.join(self.app, 'web', 'server-config.json'), '{"speechKey": "k"}')
        write(os.path.join(self.app, 'web', 'words', 'u1', 'words.json'), '{"w": ["hello"]}')
        write(os.path.join(self.app, 'web', 'vendor', 'models', 'm.bin'), b'model')
        write(os.path.join(self.app, '.venv', 'bin', 'python'), b'py')
        write(os.path.join(self.etc, 'lingua-books.env'), 'LB_PUBLIC_URL=https://books.example.com\nLB_ADMIN_SETUP_TOKEN=s\n')
        write(os.path.join(self.etc, 'caddy', 'Caddyfile'), 'books.example.com {\n}\n')
        self.backup = load({'LB_DATA': self.data, 'LB_APP': self.app, 'LB_ETC': self.etc, 'LB_BACKUPS': self.out})

    def tearDown(self):
        self.open_db.close()
        self.tmp.cleanup()

    def made(self, **kw):
        final = self.backup.make(quiet=True, **kw)
        with tarfile.open(final) as tar:
            names = [m.name[len('lingua-books-backup/'):] for m in tar.getmembers()]
            files = {n: tar.extractfile(f'lingua-books-backup/{n}').read() for n, m in zip(names, tar.getmembers()) if m.isfile()}
        return final, names, files

    def test_everything_the_website_needs_and_nothing_else(self):
        _, names, files = self.made()
        self.assertEqual(names[0], 'INFO.json', 'the facts first: restore.sh reads only the start')
        self.assertEqual(names[-1], 'MANIFEST.json')
        info = json.loads(files['INFO.json'])
        self.assertEqual((info['users'], info['books'], info['domain']), (2, 1, 'books.example.com'))
        for name in ('data/library/books/BK1/pages/1.webp', 'data/library/books/BK1/migration-media/Track 1 – 中文.mp3',
                     'data/voices/v.mp3', 'app/web/server-config.json', 'app/web/words/u1/words.json',
                     'etc/lingua-books.env', 'etc/caddy/Caddyfile', 'deploy/restore.sh', 'deploy/setup-server.sh'):
            self.assertIn(name, files, name)
        for name in names:
            self.assertFalse(name.startswith(('data/.cache', 'data/library/ocr-work', 'app/.venv', 'app/web/vendor', 'app/web/server.py')), name)
            self.assertFalse(name.endswith(('-wal', '-shm')), name)
        # The database: a whole copy (what is still in its -wal file too), the users there.
        with tempfile.NamedTemporaryFile(delete=False, suffix='.db') as f:
            f.write(files['data/library/library.db'])
        try:
            con = sqlite3.connect(f.name)
            self.assertEqual(con.execute('SELECT COUNT(*) FROM users').fetchone()[0], 2)
            con.close()
        finally:
            os.remove(f.name)
        # Every file with its size and SHA-256, as restore.sh checks them.
        manifest = json.loads(files['MANIFEST.json'])['files']
        for name, (size, sha) in manifest.items():
            self.assertEqual((len(files[name]), hashlib.sha256(files[name]).hexdigest()), (size, sha), name)

    def test_the_newest_are_kept_and_unfinished_ones_deleted(self):
        os.makedirs(self.out)
        for day in ('01', '02', '03'):
            write(os.path.join(self.out, f'lingua-books-backup-2026-01-{day}-0100.tar.gz'), b'old')
        write(os.path.join(self.out, 'lingua-books-backup-2026-01-04-0100.tar.gz.part'), b'stopped halfway')
        final, _, _ = self.made(keep=2)
        self.assertEqual(sorted(os.listdir(self.out)), ['lingua-books-backup-2026-01-03-0100.tar.gz', os.path.basename(final)])


if __name__ == '__main__':
    unittest.main()
