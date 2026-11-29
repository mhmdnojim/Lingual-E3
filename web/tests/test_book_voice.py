"""A book's own audio (/api/book-voice/<book>): the book's owner makes one of their own MP3s part of
the book; every reader of the book lists it and gets its timings and its MP3; only the owner adds
or removes it; audio of another book is refused; a book the reader may not see shows nothing.

The real server answers; who is logged in and who may read or change the book are stand-ins.
Run: python -m unittest web/tests/test_book_voice.py
"""
import http.client
import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from unittest import mock

WEB = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WEB / 'tools'))
sys.path.insert(0, str(WEB))
import db  # noqa: E402
import library  # noqa: E402
import server  # noqa: E402
import tts  # noqa: E402

BOOK, OTHER = 'L0123456789', 'L9876543210'
RID = 'r20261130-101500-0a1b'
USERS = {'owner': {'id': 1, 'admin': 0, 'name': 'Owner'}, 'reader': {'id': 2, 'admin': 0, 'name': 'Reader'},
         'stranger': {'id': 3, 'admin': 0, 'name': 'Stranger'}}


def user(handler):
    return USERS.get(handler.headers.get('X-Test-User', ''))


def book_access(handler, book, write=False):
    u = user(handler)
    if write:
        return bool(u and u['id'] == 1)
    return bool(u and u['id'] in (1, 2))


class BookVoiceTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='lingua-book-voice-')
        self.patches = [
            mock.patch.object(db, 'DATA', self.tmp.name),
            mock.patch.object(library, 'BOOKS', str(Path(self.tmp.name) / 'books')),
            mock.patch.object(server, 'MODE', 'public'),
            mock.patch.object(server, 'STUDENT', False),
            mock.patch.object(server.subscriptions, 'required', return_value=False),
            mock.patch.object(server.Handler, 'user', user),
            mock.patch.object(server.Handler, 'book_access', book_access),
            mock.patch.object(server.Handler, 'same_origin', lambda self: True),
        ]
        for patch in self.patches:
            patch.start()
        mine = Path(self.tmp.name) / 'users' / '1' / 'recordings'
        mine.mkdir(parents=True)
        self.meta = {'id': RID, 'title': 'Ana English + Xiaoxiao Chinese · p.3 offline', 'created': '2026-11-30',
                     'book': BOOK, 'bookId': '', 'bookType': 'Book', 'page': '3', 'path': '3',
                     'voice': 'en-US-AnaNeural', 'zhVoice': 'zh-CN-XiaoxiaoNeural', 'languageMode': 'both',
                     'offlineVoiceOnly': True, 'file': f'/web/recordings/{RID}.mp3',
                     'sentences': [{'a': 0, 'b': 2, 'path': '3', 'text': 'Hello.', 'start': 0, 'end': 1, 'words': ['Hello.']},
                                   {'a': 2, 'b': 4, 'path': '3', 'text': '你好。', 'start': 1, 'end': 2, 'words': ['你好。']}]}
        (mine / f'{RID}.json').write_text(json.dumps(self.meta, ensure_ascii=False), encoding='utf-8')
        (mine / f'{RID}.mp3').write_bytes(b'ID3 the audio')
        self.http = ThreadingHTTPServer(('127.0.0.1', 0), server.Handler)
        self.thread = threading.Thread(target=self.http.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.http.shutdown()
        self.http.server_close()
        self.thread.join()
        for patch in reversed(self.patches):
            patch.stop()
        self.tmp.cleanup()

    def request(self, method, path, who):
        conn = http.client.HTTPConnection(*self.http.server_address, timeout=10)
        try:
            conn.request(method, path, headers={'X-Test-User': who, 'Content-Type': 'application/json'})
            r = conn.getresponse()
            body = r.read()
            return r.status, (body if r.getheader('Content-Type', '').startswith('audio/') else json.loads(body or b'null'))
        finally:
            conn.close()

    def test_owner_shares_and_every_reader_gets_it(self):
        self.assertEqual(self.request('GET', f'/api/book-voice/{BOOK}', 'reader'), (200, []))
        status, summary = self.request('POST', f'/api/book-voice/{BOOK}/{RID}', 'owner')
        self.assertEqual(status, 200, summary)
        self.assertEqual(summary['id'], RID)
        status, listed = self.request('GET', f'/api/book-voice/{BOOK}', 'reader')
        self.assertEqual(status, 200)
        self.assertEqual([(r['id'], r['paths'], r['languageMode']) for r in listed], [(RID, ['3'], 'both')])
        status, full = self.request('GET', f'/api/book-voice/{BOOK}/{RID}', 'reader')
        self.assertEqual((status, len(full['sentences']), full['zhVoice']), (200, 2, 'zh-CN-XiaoxiaoNeural'))
        self.assertEqual(self.request('GET', f'/api/book-voice/{BOOK}/{RID}.mp3', 'reader'), (200, b'ID3 the audio'))
        # (the owner's own copy may go: the book keeps its own)
        tts.delete_recording(RID, str(Path(self.tmp.name) / 'users' / '1' / 'recordings'))
        self.assertEqual(self.request('GET', f'/api/book-voice/{BOOK}/{RID}.mp3', 'reader'), (200, b'ID3 the audio'))

    def test_only_the_owner_changes_it(self):
        self.request('POST', f'/api/book-voice/{BOOK}/{RID}', 'owner')
        self.assertEqual(self.request('POST', f'/api/book-voice/{BOOK}/{RID}', 'reader')[0], 403)
        self.assertEqual(self.request('DELETE', f'/api/book-voice/{BOOK}/{RID}', 'reader')[0], 403)
        self.assertEqual(self.request('DELETE', f'/api/book-voice/{BOOK}/{RID}', '')[0], 401)
        self.assertEqual(len(self.request('GET', f'/api/book-voice/{BOOK}', 'reader')[1]), 1)
        self.assertEqual(self.request('DELETE', f'/api/book-voice/{BOOK}/{RID}', 'owner')[0], 200)
        self.assertEqual(self.request('GET', f'/api/book-voice/{BOOK}', 'reader'), (200, []))
        self.assertEqual(self.request('GET', f'/api/book-voice/{BOOK}/{RID}.mp3', 'reader')[0], 404)

    def test_refused(self):
        self.assertEqual(self.request('POST', f'/api/book-voice/{OTHER}/{RID}', 'owner')[0], 403, 'audio of another book')
        self.assertEqual(self.request('POST', f'/api/book-voice/{BOOK}/r20261130-101500-ffff', 'owner')[0], 404, 'no such audio')
        self.request('POST', f'/api/book-voice/{BOOK}/{RID}', 'owner')
        self.assertEqual(self.request('GET', f'/api/book-voice/{BOOK}', 'stranger')[0], 404, 'a book they may not read')
        self.assertEqual(self.request('GET', f'/api/book-voice/{BOOK}/{RID}.mp3', 'stranger')[0], 404)


if __name__ == '__main__':
    unittest.main()
