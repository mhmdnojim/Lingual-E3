"""Google cookies must not hide Lingua Books sessions or bypass session validation.

The Google identity boundary is mocked; account linking, device registration, signed
cookies and subsequent HTTP requests use the real server with a temporary database.
"""
import http.client
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import time
import unittest
from http.cookies import SimpleCookie
from http.server import ThreadingHTTPServer
from unittest import mock

WEB = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WEB / 'tools'))
sys.path.insert(0, str(WEB))
import accounts
import auth
import db
import devices
import server

GOOGLE_STATE = 'g_state={"i_l":0,"i_ll":1795800000000}'


class GoogleSessionTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='lingua-google-session-')
        self.old_conn, db._conn = db._conn, None
        self.patches = [
            mock.patch.object(db, 'DATA', self.tmp.name),
            mock.patch.object(accounts, 'ADMINS', {'owner@gmail.com'}),
            mock.patch.object(accounts, '_tries', {}),
            mock.patch.object(accounts, '_seen', {}),
            mock.patch.object(devices, '_seen', {}),
            mock.patch.object(server, 'MODE', 'public'),
            mock.patch.object(server, 'STUDENT', False),
            mock.patch.object(server, 'TRUST_PROXY', True),
            mock.patch.object(auth, 'config', return_value={'googleClientId': 'test.apps.googleusercontent.com'}),
            mock.patch.dict(os.environ, {'LB_REQUIRE_SUBSCRIPTION': ''}),
        ]
        for patch in self.patches:
            patch.start()
        self.http = ThreadingHTTPServer(('127.0.0.1', 0), server.Handler)
        self.thread = threading.Thread(target=self.http.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.http.shutdown()
        self.http.server_close()
        self.thread.join()
        if db._conn is not None:
            db._conn.close()
        db._conn = self.old_conn
        for patch in reversed(self.patches):
            patch.stop()
        self.tmp.cleanup()

    def request(self, method, path, body=None, cookie=''):
        conn = http.client.HTTPConnection(*self.http.server_address, timeout=10)
        try:
            conn.request(method, path, body=json.dumps(body) if body is not None else None,
                         headers={'Content-Type': 'application/json', 'Cookie': cookie,
                                  'X-Forwarded-Proto': 'https'})
            response = conn.getresponse()
            return response.status, response.getheaders(), json.loads(response.read())
        finally:
            conn.close()

    def google_sign_in(self, email='ann@gmail.com', cookie=''):
        _, _, config = self.request('GET', '/api/google/config')
        nonce = config['nonce']
        profile = {'sub': 'google-' + email, 'email': email, 'name': email.split('@')[0], 'hostedDomain': ''}
        with mock.patch.object(accounts, 'verify_google_credential', return_value=profile) as verify:
            status, headers, data = self.request('POST', '/api/google-login',
                {'credential': 'test-google-credential', 'device': 'a' * 32},
                f'{GOOGLE_STATE}; lb_google_nonce={nonce}; {cookie}')
            verify.assert_called_once_with('test-google-credential', config['clientId'], nonce)
        self.assertEqual(status, 200, data)
        session = next(value for key, value in headers if key.lower() == 'set-cookie'
                       and value.startswith('lb_session='))
        self.assertIn('HttpOnly; SameSite=Lax; Secure', session)
        self.assertTrue(any(key.lower() == 'set-cookie' and value.startswith('lb_google_nonce=;')
                            for key, value in headers))
        return session.split(';', 1)[0], data

    def test_google_cookie_before_session_keeps_user_signed_in(self):
        cookie, login = self.google_sign_in()
        self.assertTrue(login['created'])
        # This ordering was silently cut off by parsing the whole header at once.
        self.assertIsNone(SimpleCookie(f'{GOOGLE_STATE}; {cookie}').get('lb_session'))
        for header in (f'{GOOGLE_STATE}; {cookie}', f'{cookie}; {GOOGLE_STATE}'):
            status, _, me = self.request('GET', '/api/me?auth=1', cookie=header)
            self.assertEqual(status, 200)
            self.assertIsNotNone(me['user'], 'A Google cookie must not hide the signed session')
            self.assertEqual(me['user']['id'], login['user']['id'])
            self.assertTrue(me['user']['googleConnected'])
        _, again = self.google_sign_in(cookie=cookie)
        self.assertFalse(again['created'])
        self.assertEqual(again['user']['id'], login['user']['id'])

    def test_owner_role_survives_the_next_request(self):
        cookie, _ = self.google_sign_in('owner@gmail.com')
        _, _, me = self.request('GET', '/api/me', cookie=f'{GOOGLE_STATE}; {cookie}')
        self.assertEqual(me['user']['role'], 'owner')
        self.assertTrue(me['user']['admin'])

    def test_unrelated_cookies_cannot_make_an_invalid_session_valid(self):
        cookie, login = self.google_sign_in()
        token = cookie.split('=', 1)[1]
        invalid = token[:-1] + ('0' if token[-1] != '0' else '1')
        _, _, me = self.request('GET', '/api/me', cookie=f'{GOOGLE_STATE}; lb_session={invalid}')
        self.assertIsNone(me['user'])
        user = accounts.user(login['user']['id'])
        with mock.patch.object(accounts.time, 'time', return_value=time.time() - 31 * 86400):
            expired = accounts.new_session(user, 'a' * 32)
        _, _, me = self.request('GET', '/api/me', cookie=f'{GOOGLE_STATE}; lb_session={expired}')
        self.assertIsNone(me['user'])
        devices.unlink(user['id'], 'a' * 32)
        _, _, me = self.request('GET', '/api/me', cookie=f'{GOOGLE_STATE}; {cookie}')
        self.assertIsNone(me['user'])

    def test_connect_google_uses_nonce_and_existing_session_with_google_cookie(self):
        user = accounts.sign_up('existing@gmail.com', 'Existing', 'secret-123', 'test-address')
        device = devices.link(user, 'b' * 32)
        session = accounts.new_session(user, device)
        _, _, config = self.request('GET', '/api/google/config')
        profile = {'sub': 'existing-google', 'email': user['email'], 'name': user['name'], 'hostedDomain': ''}
        header = f'{GOOGLE_STATE}; lb_google_nonce={config["nonce"]}; lb_session={session}'
        with mock.patch.object(accounts, 'verify_google_credential', return_value=profile) as verify:
            status, _, linked = self.request('POST', '/api/google-link', {'credential': 'link-credential'}, header)
            verify.assert_called_once_with('link-credential', config['clientId'], config['nonce'])
        self.assertEqual(status, 200, linked)
        self.assertTrue(linked['user']['googleConnected'])
        self.assertEqual(linked['user']['id'], user['id'])

    def test_cookie_names_are_exact_and_bad_app_cookie_is_rejected(self):
        self.assertEqual(accounts.request_cookie(None), '')
        self.assertEqual(accounts.request_cookie('other_lb_session=bad; lb_session_extra=bad'), '')
        self.assertEqual(accounts.request_cookie(f'{GOOGLE_STATE}; lb_session="good"'), 'good')
        self.assertEqual(accounts.request_cookie(f'{GOOGLE_STATE}; lb_session="unterminated'), '')


if __name__ == '__main__':
    unittest.main()
