"""Permissions an admin sets (access.matrix, access.set_features): several at once, for everyone or chosen accounts;
an account's own setting counts first; "None" takes it away; wrong choices are refused; admins are not listed.
Run: python -m unittest web/tests/test_permissions.py"""
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

WEB = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WEB / 'tools'))
sys.path.insert(0, str(WEB))
import access  # noqa: E402
import accounts  # noqa: E402
import db  # noqa: E402


class PermissionsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='lingua-permissions-')
        self.old_conn, db._conn = db._conn, None
        self.patches = [mock.patch.object(db, 'DATA', self.tmp.name), mock.patch.object(accounts, 'ADMINS', {'boss@example.com'}),
                        mock.patch.dict(os.environ, {'LB_REQUIRE_SUBSCRIPTION': ''}),
                        mock.patch.object(accounts, '_tries', {}), mock.patch.object(accounts, '_seen', {})]
        for patch in self.patches:
            patch.start()
        self.boss = accounts.sign_up('boss@example.com', 'Boss', 'secret-123', '1.1.1.1')
        self.ann = accounts.sign_up('ann@example.com', 'Ann', 'secret-123', '1.1.1.2')
        self.bob = accounts.sign_up('bob@example.com', 'Bob', 'secret-123', '1.1.1.3')

    def tearDown(self):
        if db._conn is not None:
            db._conn.close()
        db._conn = self.old_conn
        for patch in reversed(self.patches):
            patch.stop()
        self.tmp.cleanup()

    def test_matrix_lists_features_and_accounts_but_not_admins(self):
        m = access.matrix()
        self.assertEqual({u['name'] for u in m['users']}, {'Ann', 'Bob'})
        self.assertEqual({f['key'] for f in m['features']}, set(access.FEATURES))
        self.assertTrue(all(f['everyone'] for f in m['features']), 'all on at first')
        self.assertTrue({'share_links', 'public_books', 'assistant'} <= set(access.FEATURES))
        self.assertTrue(all(f['group'] in access.GROUPS for f in m['features']))

    def test_several_at_once_for_chosen_accounts(self):
        access.set_features([self.ann['id']], {'share_links': False, 'assistant': False, 'translation': True})
        self.assertFalse(access.allowed(self.ann, 'share_links'))
        self.assertFalse(access.allowed(self.ann, 'assistant'))
        self.assertTrue(access.allowed(self.bob, 'share_links'), 'Bob has no setting of his own')
        own = next(u for u in access.matrix()['users'] if u['name'] == 'Ann')['own']
        self.assertEqual(own, {'share_links': False, 'assistant': False, 'translation': True})
        access.set_features([self.ann['id']], {'share_links': None})
        self.assertTrue(access.allowed(self.ann, 'share_links'), 'as for everyone again')

    def test_everyone_and_own_setting_first(self):
        access.set_features('everyone', {'public_books': False})
        self.assertFalse(access.allowed(self.bob, 'public_books'))
        access.set_features([self.bob['id']], {'public_books': True})
        self.assertTrue(access.allowed(self.bob, 'public_books'), 'its own setting counts first')
        self.assertFalse(access.allowed(self.ann, 'public_books'))
        self.assertTrue(access.allowed(self.boss, 'public_books'), 'admins have everything')

    def test_refused(self):
        for ids, changes in (([self.ann['id']], {}), ([self.ann['id']], {'nothing': True}), ([self.ann['id']], {'assistant': 'yes'}), ([], {'assistant': True})):
            with self.assertRaises(access.AccessError):
                access.set_features(ids, changes)
        self.assertTrue(access.allowed(self.ann, 'assistant'))


if __name__ == '__main__':
    unittest.main()
