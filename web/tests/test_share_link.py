"""A link to a book (library.share_link / share_info / accept_share): whoever opens it, logged in, gets a private
copy. An account that is not an admin makes links that work one time only; an admin's can work many times;
a link ends after a while; your own book, a book that is not ready, and a full library are refused.
Run: python -m unittest web/tests/test_share_link.py"""
import os
from pathlib import Path
import sys
import tempfile
import time
import unittest
from unittest import mock

WEB = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WEB / 'tools'))
sys.path.insert(0, str(WEB))
import accounts  # noqa: E402
import db  # noqa: E402
import library  # noqa: E402


class ShareLinkTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='lingua-share-link-')
        self.old_conn, db._conn = db._conn, None
        self.patches = [mock.patch.object(db, 'DATA', self.tmp.name),
                        mock.patch.object(library, 'BOOKS', str(Path(self.tmp.name) / 'books')),
                        mock.patch.object(accounts, 'ADMINS', {'boss@example.com'}),
                        mock.patch.dict(os.environ, {'LB_REQUIRE_SUBSCRIPTION': ''}),
                        mock.patch.object(accounts, '_tries', {}), mock.patch.object(accounts, '_seen', {})]
        for patch in self.patches:
            patch.start()
        self.boss = accounts.sign_up('boss@example.com', 'Boss', 'secret-123', '1.1.1.1')
        self.ann = accounts.sign_up('ann@example.com', 'Ann', 'secret-123', '1.1.1.2')
        self.bob = accounts.sign_up('bob@example.com', 'Bob', 'secret-123', '1.1.1.3')
        self.cy = accounts.sign_up('cy@example.com', 'Cy', 'secret-123', '1.1.1.4')
        self.book = self.make_book(self.ann['id'], 'Ann’s book')

    def tearDown(self):
        if db._conn is not None:
            db._conn.close()
        db._conn = self.old_conn
        for patch in reversed(self.patches):
            patch.stop()
        self.tmp.cleanup()

    def make_book(self, owner, title, status='ready', size=1000):
        bid = 'L' + os.urandom(5).hex()
        folder = Path(library.folder(bid))
        folder.mkdir(parents=True)
        (folder / 'pages').mkdir()
        (folder / 'pages' / '1.webp').write_bytes(b'x' * 10)
        now = int(time.time())
        db.run('INSERT INTO books (id, owner, title, author, about, branch, lang, import_options, kind, visibility, license, source, hidden, '
               'status, error, pages, bytes, created, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)',
               (bid, owner, title, '', '', None, 'en', '{}', 'pdf', 'private', '', '', status, '', 1, size, now, now))
        return library.get(bid)

    def test_a_one_time_link_gives_one_private_copy(self):
        link = library.share_link(self.ann, self.book['id'])
        self.assertTrue(link['once'])
        info = library.share_info(link['token'])
        self.assertEqual((info['title'], info['by'], info['once']), ('Ann’s book', 'Ann', True))
        copy = library.accept_share(self.bob, link['token'])
        self.assertEqual((copy['owner'], copy['title'], copy['visibility']), (self.bob['id'], 'Ann’s book', 'private'))
        self.assertNotEqual(copy['id'], self.book['id'])
        self.assertTrue(Path(library.folder(copy['id'], 'pages', '1.webp')).is_file())
        self.assertIsNone(library.share_info(link['token']), 'used up')
        with self.assertRaisesRegex(library.LibraryError, 'does not work any more'):
            library.accept_share(self.cy, link['token'])

    def test_someone_else_cannot_make_a_link_and_a_non_admin_cannot_make_it_reusable(self):
        with self.assertRaisesRegex(library.LibraryError, 'Only the owner'):
            library.share_link(self.bob, self.book['id'])
        link = library.share_link(self.ann, self.book['id'], once=False)
        self.assertTrue(link['once'], 'only an admin can make a link that works many times')

    def test_an_admin_link_can_work_many_times(self):
        link = library.share_link(self.boss, self.book['id'], once=False)
        self.assertFalse(link['once'])
        for who in (self.bob, self.cy):
            self.assertEqual(library.accept_share(who, link['token'])['owner'], who['id'])
        self.assertIsNotNone(library.share_info(link['token']))
        one = library.share_link(self.boss, self.book['id'], once=True)
        self.assertTrue(one['once'])

    def test_refused(self):
        link = library.share_link(self.ann, self.book['id'])
        with self.assertRaisesRegex(library.LibraryError, 'your own book'):
            library.accept_share(self.ann, link['token'])
        self.assertIsNotNone(library.share_info(link['token']), 'not used up by a refusal')
        db.run('UPDATE book_links SET expires = ? WHERE token = ?', (int(time.time()) - 1, link['token']))
        self.assertIsNone(library.share_info(link['token']), 'ended')
        for bad in ('', 'x', '0' * 31, '../' + '0' * 29):
            self.assertIsNone(library.share_info(bad))
        draft = self.make_book(self.ann['id'], 'Draft', status='working')
        with self.assertRaisesRegex(library.LibraryError, 'not ready'):
            library.share_link(self.ann, draft['id'])
        big = self.make_book(self.ann['id'], 'Big', size=(library.LIMITS['user_mb'] + 1) * 2 ** 20)
        with self.assertRaisesRegex(library.LibraryError, 'over'):
            library.accept_share(self.bob, library.share_link(self.ann, big['id'])['token'])

    def test_few_unused_links(self):
        for _ in range(library.MOST_LINKS):
            library.share_link(self.ann, self.book['id'])
        with self.assertRaisesRegex(library.LibraryError, 'many links'):
            library.share_link(self.ann, self.book['id'])
        library.share_link(self.boss, self.book['id'])  # (an admin has no such limit)


if __name__ == '__main__':
    unittest.main()
