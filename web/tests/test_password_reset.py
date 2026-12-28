""""Forgot password?" (accounts.py start_reset / finish_reset, mailer.py, services.py): an 8-digit
code by e-mail, good for 30 minutes and 5 wrong tries, kept only as an HMAC; the code and a new
password change the password, log the account out everywhere and use the code up; an address
without an account is answered the same; the e-mail account of the website (Admin → API) is
checked, its password never sent back, and e-mails go out by SSL (465) or STARTTLS (587).

Run: python -m unittest web/tests/test_password_reset.py
"""
import os
from pathlib import Path
import re
import smtplib
import sys
import tempfile
import time
import unittest
from unittest import mock

WEB = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WEB))
import accounts  # noqa: E402
import admin_users  # noqa: E402
import auth  # noqa: E402
import db  # noqa: E402
import mailer  # noqa: E402
import services  # noqa: E402


class ResetTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='lingua-reset-test-')
        self.old_conn, db._conn = db._conn, None
        self.patches = [mock.patch.object(db, 'DATA', self.tmp.name),
                        mock.patch.object(auth, 'CONFIG', os.path.join(self.tmp.name, 'server-config.json')),
                        mock.patch.object(accounts, 'ADMINS', {'boss@example.com'}),
                        mock.patch.dict(os.environ, {'LB_REQUIRE_SUBSCRIPTION': '', 'LB_PUBLIC_URL': 'https://books.example.com',
                                                     'LB_MAIL_OUTBOX': ''}),
                        mock.patch.object(accounts, '_tries', {}), mock.patch.object(accounts, '_seen', {}),
                        mock.patch.object(time, 'sleep', lambda s: None)]
        for patch in self.patches:
            patch.start()
        self.ann = accounts.sign_up('ann@example.com', 'Ann', 'old-secret-1', '1.1.1.1')

    def tearDown(self):
        if db._conn is not None:
            db._conn.close()
        db._conn = self.old_conn
        for patch in reversed(self.patches):
            patch.stop()
        self.tmp.cleanup()

    def wrong(self, code, pw='new-secret-2', email='ann@example.com'):
        with self.assertRaisesRegex(accounts.AccountError, 'not right, or it is too old'):
            accounts.finish_reset(email, code, pw, '2.2.2.2')

    def test_the_code_sets_a_new_password(self):
        u, code = accounts.start_reset(' Ann@Example.com ', '9.9.9.9')
        self.assertEqual(u['id'], self.ann['id'])
        self.assertRegex(code, r'^\d{8}$')
        row = db.one('SELECT * FROM password_resets WHERE user_id = ?', (u['id'],))
        self.assertNotIn(code, row['code'], 'only an HMAC of the code is kept')
        self.assertAlmostEqual(row['expires'], time.time() + 30 * 60, delta=5)
        version = accounts.user(u['id'])['version']
        done = accounts.finish_reset('ann@example.com', f'{code[:4]} {code[4:]}', 'new-secret-2', '2.2.2.2')
        self.assertEqual(done['id'], self.ann['id'])
        self.assertEqual(done['version'], version + 1, 'logged out everywhere')
        self.assertEqual(accounts.log_in('ann@example.com', 'new-secret-2', '3.3.3.3')['id'], self.ann['id'])
        with self.assertRaisesRegex(accounts.AccountError, 'Wrong e-mail or password'):
            accounts.log_in('ann@example.com', 'old-secret-1', '3.3.3.4')
        self.wrong(code, 'another-pw-3')  # (used up)

    def test_unknown_address_and_bad_input(self):
        self.assertEqual(accounts.start_reset('nobody@example.com', '9.9.9.9'), (None, None))
        with self.assertRaisesRegex(accounts.AccountError, 'Enter your e-mail'):
            accounts.start_reset('not-an-address', '9.9.9.9')
        _, code = accounts.start_reset('ann@example.com', '9.9.9.9')
        with self.assertRaisesRegex(accounts.AccountError, 'at least 8'):
            accounts.finish_reset('ann@example.com', code, 'short', '2.2.2.2')
        self.wrong(code, email='nobody@example.com')
        accounts.finish_reset('ann@example.com', code, 'new-secret-2', '2.2.2.2')  # (still good after both)

    def test_a_new_code_replaces_the_old_one(self):
        _, first = accounts.start_reset('ann@example.com', '9.9.9.9')
        _, second = accounts.start_reset('ann@example.com', '9.9.9.9')
        if first != second:
            self.wrong(first)
        accounts.finish_reset('ann@example.com', second, 'new-secret-2', '2.2.2.2')

    def test_five_wrong_codes_and_old_codes(self):
        _, code = accounts.start_reset('ann@example.com', '9.9.9.9')
        bad = f'{(int(code) + 1) % 10 ** 8:08d}'
        for _ in range(accounts.RESET_TRIES):
            self.wrong(bad)
        self.wrong(code)  # (the right one, too late)
        _, code = accounts.start_reset('ann@example.com', '9.9.9.9')
        db.run('UPDATE password_resets SET expires = ? WHERE user_id = ?', (int(time.time()) - 1, self.ann['id']))
        self.wrong(code)

    def test_too_many_asks(self):
        for _ in range(3):
            accounts.start_reset('ann@example.com', '9.9.9.9')
        with self.assertRaisesRegex(accounts.AccountError, 'Too many codes'):
            accounts.start_reset('ann@example.com', '9.9.9.8')
        for i in range(5):
            accounts.start_reset(f'x{i}@example.com', '7.7.7.7')
        with self.assertRaisesRegex(accounts.AccountError, 'Too many codes'):
            accounts.start_reset('y@example.com', '7.7.7.7')

    def test_blocked_and_deleted_accounts(self):
        db.run('UPDATE users SET disabled = 1 WHERE id = ?', (self.ann['id'],))
        self.assertEqual(accounts.start_reset('ann@example.com', '9.9.9.9'), (None, None))
        db.run('UPDATE users SET disabled = 0 WHERE id = ?', (self.ann['id'],))
        accounts.start_reset('ann@example.com', '9.9.9.9')
        admin_users.delete(self.ann['id'])
        self.assertIsNone(db.one('SELECT * FROM password_resets WHERE user_id = ?', (self.ann['id'],)),
                          'a deleted account takes its code with it (a new account may get its id)')

    def test_the_email(self):
        u, code = accounts.start_reset('ann@example.com', '9.9.9.9')
        subject, text = accounts.reset_email(u, code)
        self.assertIn('new password', subject)
        self.assertNotIn(code, subject)
        self.assertIn(f'Your code: {code}', text)
        self.assertIn('https://books.example.com', text)
        self.assertIn('30 minutes', text)


class MailTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='lingua-mail-test-')
        self.patches = [mock.patch.object(auth, 'CONFIG', os.path.join(self.tmp.name, 'server-config.json')),
                        mock.patch.object(accounts, 'ADMINS', {'boss@example.com'}),
                        mock.patch.dict(os.environ, {'LB_MAIL_OUTBOX': ''}), mock.patch.object(services, '_state', {})]
        for patch in self.patches:
            patch.start()

    def tearDown(self):
        for patch in reversed(self.patches):
            patch.stop()
        self.tmp.cleanup()

    def test_settings_are_checked_and_the_password_never_sent_back(self):
        self.assertFalse(services.listing()['mail']['ready'])
        for bad, why in [({'mailHost': 'not a host'}, 'the server is a name'), ({'mailPort': '80'}, 'the port is 465'),
                         ({'mailUser': 'nobody'}, 'the address'), ({'mailPassword': 'a\nb'}, 'one line'),
                         ({'mailName': 'x' * 61}, '60 characters')]:
            with self.assertRaisesRegex(services.ServiceError, why):
                services.save(bad)
        d = services.save({'mailHost': 'smtp.gmail.com', 'mailPort': '465', 'mailUser': 'books@example.com',
                           'mailPassword': ' abcd efgh ijkl mnop ', 'mailName': 'Lingua Books'})
        self.assertEqual(d['mail'], {'host': 'smtp.gmail.com', 'port': 465, 'user': 'books@example.com', 'name': 'Lingua Books',
                                     'saved': True, 'hint': 'mnop', 'ready': True, 'state': None})
        self.assertNotIn('abcd', str(d))
        self.assertEqual(auth.config()['mailPassword'], 'abcd efgh ijkl mnop')
        d = services.save({'mailHost': 'smtp.hostinger.com'})  # (the password is kept when it is not typed again)
        self.assertTrue(d['mail']['ready'])
        d = services.save({'mailHost': '', 'mailPort': '', 'mailUser': '', 'mailPassword': '', 'mailName': ''})
        self.assertFalse(d['mail']['ready'])
        self.assertFalse(any(k.startswith('mail') for k in auth.config()))

    def sent_with(self, port):
        services.save({'mailHost': 'smtp.example.com', 'mailPort': str(port), 'mailUser': 'books@example.com', 'mailPassword': 'pw-123456'})
        server = mock.MagicMock()
        server.__enter__.return_value = server
        with mock.patch.object(smtplib, 'SMTP_SSL', return_value=server) as ssl_class, \
                mock.patch.object(smtplib, 'SMTP', return_value=server) as plain_class:
            result = services.test('mail', to='boss@example.com')
        msg = server.send_message.call_args[0][0]
        return result, server, ssl_class, plain_class, msg

    def test_ssl_on_465_and_starttls_on_587(self):
        result, server, ssl_class, plain_class, msg = self.sent_with(465)
        self.assertTrue(result['ok'], result)
        self.assertIn('boss@example.com', result['said'])
        self.assertEqual(ssl_class.call_args[0][:2], ('smtp.example.com', 465))
        plain_class.assert_not_called()
        server.starttls.assert_not_called()
        server.login.assert_called_once_with('books@example.com', 'pw-123456')
        self.assertEqual((msg['To'], msg['From']), ('boss@example.com', 'Lingua Books <books@example.com>'))
        self.assertTrue(services.listing()['mail']['state']['ok'])
        result, server, ssl_class, plain_class, _ = self.sent_with(587)
        self.assertTrue(result['ok'], result)
        ssl_class.assert_not_called()
        server.starttls.assert_called_once()

    def test_a_refused_password_is_told_plainly(self):
        services.save({'mailHost': 'smtp.gmail.com', 'mailUser': 'books@example.com', 'mailPassword': 'wrong-pw'})
        server = mock.MagicMock()
        server.__enter__.return_value = server
        server.login.side_effect = smtplib.SMTPAuthenticationError(535, b'Username and Password not accepted')
        with mock.patch.object(smtplib, 'SMTP_SSL', return_value=server):
            result = services.test('mail', to='boss@example.com')
        self.assertFalse(result['ok'])
        self.assertIn('App password', result['said'])
        self.assertFalse(services.listing()['mail']['state']['ok'])

    def test_without_an_account_nothing_is_sent(self):
        self.assertFalse(services.test('mail', to='boss@example.com')['ok'])
        with self.assertRaisesRegex(mailer.MailError, 'No e-mail account'):
            mailer.send('boss@example.com', 'Hi', 'Text')

    def test_the_outbox_of_tests(self):
        outbox = os.path.join(self.tmp.name, 'outbox.txt')
        with mock.patch.dict(os.environ, {'LB_MAIL_OUTBOX': outbox}):
            self.assertTrue(mailer.ready())
            mailer.send('ann@example.com', 'Your code for a new password', 'Your code: 12345678')
        text = Path(outbox).read_text(encoding='utf-8')
        self.assertIn('To: ann@example.com', text)
        self.assertTrue(re.search(r'Your code: 12345678', text))
        with self.assertRaisesRegex(mailer.MailError, 'not an e-mail'):
            mailer.send('nobody', 'Hi', 'Text')


if __name__ == '__main__':
    unittest.main()
