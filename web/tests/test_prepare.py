"""A whole book got ready for its readers on the server (prepare.py): the texts are made exactly as
the reader's browser asks for them (checked against the app's own JavaScript, on tricky words and
on the pages of the books of this computer); every sentence and word is translated into the
languages chosen and read aloud by the voices chosen, and kept; started again, nothing is made
twice; a reader's /api/say gets a kept sentence at once (not counted); only an admin may do it;
stopped, it says so; removed, its sounds go.

The translator and Microsoft's voices are stand-ins. Run: python -m unittest web/tests/test_prepare.py
"""
import asyncio
import http.client
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from http.server import ThreadingHTTPServer
from unittest import mock

WEB = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WEB))
import library  # noqa: E402
import prepare  # noqa: E402
import server  # noqa: E402
import translate  # noqa: E402
import tts  # noqa: E402

BOOK = 'L0123456789'
FRAME = b'\xff\xf3\x64\xc4' + bytes(140)  # 24 ms of the sound these voices send


def word(text, space=1, line=0):
    return [10, 10, 30, 12, line, line, space][:4] + [text, line, space]


def doc(texts, sentences, clauses=None, blocks=None):
    """A page: words (with a space after each but the ones marked '|'), its sentences, clauses, paragraphs."""
    words = [word(t.rstrip('|'), 0 if t.endswith('|') else 1) for t in texts]
    return {'words': words, 'sent': sentences, 'clause': clauses or sentences, 'blocks': blocks or [[0, len(sentences)]]}


PAGES = [
    doc(['p.104', 'Read', 'the', 'text—', 'then', 'answer:', '2was', 'it', '21st?', '=', '+', '“Hello,”', 'she', 'said',
         '(again)', 'nǐ', 'hǎo', 'don’t', 'stop'],
        [[0, 6], [6, 15], [15, 19]], [[0, 4], [4, 6], [6, 11], [11, 15], [15, 19]], [[0, 2], [2, 3]]),
    doc(['A:', '你好|', '，', '我|', '是', 'HSK', '老师。', 'B:', 'Hello', 'teacher!', '2009年', 'OK'],
        [[0, 7], [7, 10], [10, 12]]),
]


class Parity(unittest.TestCase):
    """prepare.py makes what the browser asks for: the app's own code (tests/prepare-parity.mjs) says what that is."""

    def test_same_texts_as_the_browser(self):
        node = shutil.which('node')
        if not node:
            self.skipTest('Node.js is not installed')
        docs = list(PAGES)
        for book in sorted((WEB / 'library' / 'books').glob('L*'))[:6]:  # (the books of this computer, if any)
            for f in sorted((book / 'text').glob('*.json'))[:15]:
                try:
                    docs.append(json.loads(f.read_text(encoding='utf-8')))
                except ValueError:
                    pass
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp, 'pages.json')
            path.write_text(json.dumps(docs, ensure_ascii=False), encoding='utf-8')
            run = subprocess.run([node, str(WEB / 'tests' / 'prepare-parity.mjs'), str(path)], capture_output=True, timeout=120)
        self.assertEqual(run.returncode, 0, run.stderr.decode('utf-8', 'replace'))
        js = json.loads(run.stdout.decode('utf-8'))
        for i, (d, want) in enumerate(zip(docs, js)):
            with self.subTest(page=i):
                page = prepare.Page(d)
                said = [page.sayable(a, b) for a, b in page.sent]
                words = [page.sayable(k, k + 1, sentence=False) for k in range(len(page.words))]
                self.assertEqual(page.paragraphs(), want['paragraphs'])
                self.assertEqual(page.clauses(), want['clauses'])
                self.assertEqual(page.word_entries(), want['words'])
                self.assertEqual(said, want['sentencesSaid'])
                self.assertEqual(words, want['wordsSaid'])
                self.assertEqual([prepare.pieces(t) for t in said + words if t], want['pieces'])
        # (the tricky words were what they should be)
        self.assertEqual(js[0]['sentencesSaid'][0], 'page 104 Read the text, then answer:')
        self.assertEqual(js[1]['pieces'][0], [{'lang': 'zh', 'text': 'A: 你好，我是 HSK 老师。'}])


class Base(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix='lingua-prepare-')
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        for n, d in enumerate(PAGES, 1):
            (self.dir / 'books' / BOOK / 'text').mkdir(parents=True, exist_ok=True)
            (self.dir / 'books' / BOOK / 'text' / f'{n}.json').write_text(json.dumps(d, ensure_ascii=False), encoding='utf-8')
        self.book = {'id': BOOK, 'owner': 1, 'updated': 100, 'lang': 'en', 'status': 'ready', 'visibility': 'private',
                     'pages': json.dumps([{'n': 1}, {'n': 2}, {'n': 3}])}
        self.made, self.asked, self.slow = [], [], 0
        patches = [
            mock.patch.object(library, 'BOOKS', str(self.dir / 'books')),
            mock.patch.object(library, 'get', lambda bid: self.book if bid == BOOK else None),
            mock.patch.object(translate, 'TR_DIR', str(self.dir / 'translations')),
            mock.patch.object(translate, '_translate_paragraphs', self.translate_paragraphs),
            mock.patch.object(translate, '_chrome', self.chrome),
            mock.patch.object(tts, 'REC_DIR', str(self.dir / 'voices')),
            mock.patch.object(tts, '_speak', self.speak),
            mock.patch.object(tts, '_note', lambda *a: None),
            mock.patch.object(prepare, '_plans', {}),
            mock.patch.object(prepare, '_paused', set()),
            mock.patch.object(prepare, '_recent', {}),
            mock.patch.object(prepare, '_served', {}),
        ]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)
        self.addCleanup(self.wait_idle)

    def wait_idle(self):
        prepare.stop(BOOK)
        self.idle()

    def idle(self):
        end = time.time() + 10
        while prepare._workers and time.time() < end:
            time.sleep(0.05)

    def translate_paragraphs(self, lang, paragraphs, found, src='en'):
        self.asked += [s for p in paragraphs for s in p]
        for p in paragraphs:
            for s in p:
                found[s] = f'[{lang}] {s}'

    def chrome(self, lang, items, src='en'):
        self.asked += items
        return [x.replace('<a i=0>', f'<a i=0>[{lang}] ') for x in items]

    async def speak(self, text, voice, rate):
        self.made.append((text, voice))
        if self.slow:
            import asyncio
            await asyncio.sleep(self.slow)
        n = max(1, len(text.split()))
        return FRAME * round((n * 0.4 + 1) / 0.024), [(i * 0.4, i * 0.4 + 0.4, w) for i, w in enumerate(text.split())]

    def finish(self, want='done', seconds=20):
        end = time.time() + seconds
        while time.time() < end:
            s = prepare.status(self.book)
            if s.get('state') == want:
                return s
            time.sleep(0.05)
        self.fail(f'not {want}: {prepare.status(self.book)}')


class Job(Base):
    def test_cancel_and_partial_retry_in_center(self):
        self.book['title'] = 'Book'
        with mock.patch.object(prepare, '_wake'):
            prepare.start(self.book, {'langs': ['fr']})
            prepare.stop(BOOK, cancel=True)
            self.assertFalse(prepare.dashboard())
            self.assertEqual(prepare.dashboard(history=True)[0]['state'], 'cancelled')
            state = prepare._load(BOOK)
            state.update(state='done', lane='voice')
            state['steps'][0]['failed'] = 1
            prepare._save(BOOK, state, live=False)
            self.assertEqual(prepare.dashboard(history=True)[0]['state'], 'error')
            self.assertEqual(prepare.dashboard(history=True, redact=True)[0]['stage'], 'Private book')
            prepare.continue_job(self.book, compact=True)
            self.assertEqual(prepare.dashboard()[0]['lane'], 'translation')
            prepare.stop(BOOK, cancel=True)

    def test_queue_restart_keeps_pause_and_priority(self):
        ids = [BOOK, 'L1111111111', 'L2222222222']
        books = {key: dict(self.book, id=key, title=key) for key in ids}
        with mock.patch.object(library, 'get', books.get), mock.patch.object(prepare, '_wake'), \
                mock.patch.object(prepare, 'plan', return_value=prepare.plan(self.book)), \
                mock.patch.object(prepare, '_queue', []), mock.patch.object(prepare, '_live', {}):
            for b in books.values():
                prepare.start(b, {'langs': ['fr']})
            prepare.stop(ids[1])
            prepare.prioritize(ids[2])
            prepare._live.clear()
            prepare._queue.clear()
            prepare._paused.clear()
            prepare.resume()
            self.assertEqual([(row['id'], row['state']) for row in prepare.dashboard()],
                             [(ids[2], 'waiting'), (ids[0], 'waiting'), (ids[1], 'paused')])

    def test_parallel_lanes_priority_and_pause(self):
        books = {key: dict(self.book, id=key, title=key) for key in
                 (BOOK, 'L1111111111', 'L2222222222', 'L3333333333')}
        first, second, third, fourth = books.values()
        gate = threading.Event()
        voice = threading.Event()
        translating = threading.Event()
        order = []

        def hold_voice(*args):
            voice.set()
            gate.wait(5)

        def hold_translation(book, *args):
            order.append(book['id'])
            translating.set()
            gate.wait(5)

        with mock.patch.object(library, 'get', books.get), mock.patch.object(prepare, 'plan', return_value=prepare.plan(first)), \
                mock.patch.object(prepare, '_voices', hold_voice), mock.patch.object(prepare, '_translations', hold_translation):
            try:
                prepare.start(first, {'voices': {'en': ['en-US-AriaNeural']}})
                self.assertTrue(voice.wait(3))
                for b in (second, third, fourth):
                    prepare.start(b, {'langs': ['fr']})
                self.assertTrue(translating.wait(3))
                self.assertEqual(order, [second['id']])
                self.assertEqual({j['lane'] for j in prepare.dashboard() if j['state'] == 'working'}, {'voice', 'translation'})
                prepare.stop(third['id'])
                self.assertEqual(prepare.dashboard()[-1]['state'], 'paused')
                prepare.continue_job(third)
                self.assertEqual(prepare.dashboard()[-1]['position'], 2)
                prepare.prioritize(third['id'])
                self.assertEqual(prepare.dashboard()[-2]['id'], third['id'])
                self.assertGreater(prepare.dashboard()[-2]['seconds'], 0)
            finally:
                gate.set()
                self.idle()
            self.assertEqual(order, [second['id'], third['id'], fourth['id']])
            self.assertEqual(prepare.dashboard(), [])

    def test_resume_one_missing_sound_after_restart(self):
        choice = {'langs': ['fr'], 'voices': {'en': ['en-US-AriaNeural']}}
        prepare.start(self.book, choice)
        self.finish()
        self.idle()
        state = prepare._load(BOOK)
        state['state'] = 'working'
        state['steps'][1]['done'] -= 1
        key = tts.say_todo([{'lang': 'en', 'text': 'B: Hello teacher!'}], choice['voices'])[1]
        Path(tts.say_path(key, True)).unlink()
        prepare._save(BOOK, state, live=False)
        self.made.clear()
        with mock.patch.object(prepare, '_wake'), mock.patch.object(prepare, '_current', {'voice': 'other'}):
            prepare.resume()
            queued = prepare.start(self.book, choice)
            self.assertEqual(queued['ahead'], 1)
            self.assertEqual(queued['steps'], state['steps'])
            self.assertEqual(prepare._queue.count(BOOK), 1)
        with mock.patch.object(prepare, '_translations', side_effect=AssertionError('restarted translations')):
            prepare.resume()
            result = self.finish()
        self.assertEqual(self.made, [('B: Hello teacher!', 'en-US-AriaNeural')])
        for step in result['steps']:
            self.assertEqual(step['done'], step['total'])

    def test_second_tab_does_not_interrupt_active_job(self):
        choice = {'langs': ['fr']}
        with mock.patch.object(prepare, '_wake'):
            prepare.start(self.book, choice)
            prepare._queue.remove(BOOK)
            with mock.patch.object(prepare, '_current', {'translation': BOOK}):
                prepare.start(self.book, choice)
                self.assertNotIn(BOOK, prepare._stop)
                self.assertNotIn(BOOK, prepare._next)
        prepare.resume()
        self.finish()

    def test_everything_made_and_kept(self):
        choice = {'langs': ['fr', 'ar', 'en', 'xx'], 'voices': {'en': ['en-US-AriaNeural', 'en-GB-SoniaNeural', 'zh-CN-XiaoxiaoNeural'],
                                                                'zh': ['zh-CN-YunxiNeural']}, 'sentences': True, 'words': True}
        started = prepare.start(self.book, choice)
        self.assertEqual(started['choice']['langs'], ['fr', 'ar'])  # (not the book's own language, nor an unknown one)
        self.assertEqual(started['choice']['voices'], {'en': ['en-US-AriaNeural', 'en-GB-SoniaNeural'], 'zh': ['zh-CN-YunxiNeural']})
        self.assertEqual(started['counts']['pages'], 2)
        self.assertGreater(started['estimate']['sounds'], 0)
        s = self.finish()
        self.assertEqual(s['stage'], 'Ready: everything is on the server.')
        for step in s['steps']:
            self.assertEqual((step['done'], step['failed']), (step['total'], 0), step)
        self.assertEqual([st['key'] for st in s['steps']], ['tr:fr', 'tr:ar', 'voice:0', 'voice:1'])
        # The reader's page: all its sentences and words translated, from what is kept (nothing asked for).
        page = prepare.Page(PAGES[0])
        for lang in ('fr', 'ar'):
            out, fetched, missing = translate.translate_page(lang, BOOK, 'p1', page.paragraphs(), cached_only=True)
            self.assertEqual((fetched, missing), (0, 0))
            self.assertEqual(out[0][0], f'[{lang}] p.104 Read the text— then answer:')
            glosses, fetched, missing = translate.translate_words(lang, page.word_entries(), cached_only=True)
            self.assertEqual(missing, 0)
            self.assertEqual(translate.translate_word(lang, 'stop', cached_only=True), f'[{lang}] stop')  # (a word on its own)
        # Every sentence and word, by each voice: kept for good.
        for voices in ({'en': 'en-US-AriaNeural', 'zh': 'zh-CN-YunxiNeural'}, {'en': 'en-GB-SoniaNeural'}):
            for text in ('page 104 Read the text, then answer:', 'don’t', '“Hello,”'):
                self.assertIsNotNone(tts.say_kept(prepare.pieces(text), voices), (text, voices))
        self.assertIsNotNone(tts.say_kept([{'lang': 'zh', 'text': 'A: 你好，我是 HSK 老师。'}], {'zh': 'zh-CN-YunxiNeural'}))
        self.assertIsNone(tts.say_kept([{'lang': 'en', 'text': 'Not in the book.'}], {}))
        self.assertTrue(list((self.dir / 'voices' / tts.SAY_BOOKS).rglob('*.say')))
        self.assertFalse((self.dir / 'voices' / 'say').exists())
        self.assertEqual(s['kept']['files'], len(set(k for k in (self.dir / 'books' / BOOK / 'prepared-voices.txt').read_text().split())))
        # Again: nothing is made or asked for twice.
        made, asked = len(self.made), len(self.asked)
        self.idle()
        prepare.start(self.book, choice)
        again = self.finish()
        self.assertEqual((len(self.made), len(self.asked)), (made, asked))
        self.assertEqual([(st['done'], st['failed']) for st in again['steps']], [(st['total'], 0) for st in again['steps']])
        # Removed: the sounds go, the translations stay.
        prepare.forget(self.book)
        self.assertFalse(list((self.dir / 'voices' / tts.SAY_BOOKS).rglob('*.say')))
        self.assertEqual(prepare.status(self.book)['kept']['files'], 0)
        self.assertEqual(translate.translate_page('fr', BOOK, 'p1', page.paragraphs(), cached_only=True)[2], 0)

    def test_translations_read_aloud_and_a_sound_read_before(self):
        said = tts.say([{'lang': 'en', 'text': 'B: Hello teacher!'}])  # (a reader heard it before: kept the usual way)
        made = len(self.made)
        prepare.start(self.book, {'langs': ['fr'], 'voices': {'en': ['en-US-AriaNeural']}, 'sentences': True, 'words': False,
                                  'readTranslations': True})
        s = self.finish()
        self.assertEqual([st['key'] for st in s['steps']], ['tr:fr', 'voice:0', 'trvoice:fr'])
        self.assertNotIn(('B: Hello teacher!', 'en-US-AriaNeural'), self.made[made:])  # (moved to the book's, not made again)
        self.assertEqual(tts.say_kept([{'lang': 'en', 'text': 'B: Hello teacher!'}]), said)
        self.assertTrue(os.path.isfile(tts.say_path(tts.say_todo([{'lang': 'en', 'text': 'B: Hello teacher!'}])[1], True)))
        self.assertIsNotNone(tts.say_kept([{'lang': 'fr', 'text': '[fr] B: Hello teacher!'}], {}))
        self.assertTrue(any(v.startswith('fr-') for _t, v in self.made))
        self.assertFalse(any(t == 'stop' for t, _v in self.made))  # (no words chosen)

    def test_stopped(self):
        self.slow = 0.3
        prepare.start(self.book, {'langs': [], 'voices': {'en': ['en-US-AriaNeural']}})
        end = time.time() + 10
        while not self.made and time.time() < end:
            time.sleep(0.02)
        prepare.stop(BOOK)
        s = self.finish('stopped')
        self.assertIn('Stopped', s['stage'])
        self.assertLess(s['steps'][0]['done'], s['steps'][0]['total'])

    def test_nothing_chosen(self):
        with self.assertRaises(ValueError):
            prepare.start(self.book, {'langs': [], 'voices': {}})
        with self.assertRaises(ValueError):
            prepare.start(self.book, {'langs': ['fr'], 'sentences': False, 'words': False})

    def busy_voices(self, refuse):
        """Microsoft says "too many" (HTTP 429) to the calls refuse(n) is true for (n: the call's number)."""
        self.events, self.peak = [], {'after': 0}
        live = [0]
        speak = self.speak

        async def busy(text, voice, rate):
            self.events.append(('call', text))
            if refuse(sum(1 for e in self.events if e[0] == 'call')):
                raise Handshake()
            live[0] += 1
            waited = any(e[0] == 'stage' and 'said “too many”' in e[1] for e in self.events)
            if waited:
                self.peak['after'] = max(self.peak['after'], live[0])
            try:
                await asyncio.sleep(0.01)
                return await speak(text, voice, rate)
            finally:
                live[0] -= 1
        save = prepare._save

        def saved(bid, state, **kw):
            self.events.append(('stage', state.get('stage', '')))
            return save(bid, state, **kw)
        for p in (mock.patch.object(tts, '_speak', busy), mock.patch.object(prepare, '_save', saved),
                  mock.patch.object(prepare, 'BUSY_WAITS', (0.2, 0.3)), mock.patch.object(prepare, 'SLOW_GAP', 0.001)):
            p.start()
            self.addCleanup(p.stop)

    def test_too_many_waits_then_asks_again_slowly(self):
        self.busy_voices(lambda n: n <= 3)  # (the first 3 sounds asked for)
        prepare.start(self.book, {'langs': [], 'voices': {'en': ['en-US-AriaNeural']}, 'sentences': False, 'words': True})
        s = self.finish(seconds=30)
        self.assertEqual(s['stage'], 'Ready: everything is on the server.')
        self.assertEqual([(st['done'], st['failed']) for st in s['steps']], [(st['total'], 0) for st in s['steps']])
        calls = [i for i, e in enumerate(self.events) if e[0] == 'call']
        waits = [i for i, e in enumerate(self.events) if e[0] == 'stage' and 'said “too many”' in e[1]]
        self.assertTrue(waits, 'the wait is shown')
        self.assertRegex(self.events[waits[0]][1], r'Trying again in 1 minute, then one sound at a time')
        refused = [self.events[i][1] for i in calls[:3]]
        for text in refused:  # (each asked for again only after the wait: not at once, as a reader's sound is)
            again = [i for i in calls[3:] if self.events[i][1] == text]
            self.assertTrue(again and again[0] > waits[0], text)
        self.assertEqual(self.peak['after'], 1, 'one sound at a time after it')
        self.assertTrue(any('one at a time: Microsoft asked to slow down' in e[1] for e in self.events if e[0] == 'stage'))

    def test_too_many_for_hours_stops(self):
        self.busy_voices(lambda n: True)
        with mock.patch.object(prepare, 'BUSY_GIVE_UP', 2):
            prepare.start(self.book, {'langs': [], 'voices': {'en': ['en-US-AriaNeural']}, 'sentences': False, 'words': True})
            s = self.finish('error', seconds=30)
        self.assertIn('kept saying “too many”', s['error'])
        self.assertEqual(s['steps'][0]['failed'], 0)  # (not made yet: asked for again by Start)
        calls = sum(1 for e in self.events if e[0] == 'call')
        self.assertEqual(calls, prepare.SAY_AT_ONCE * 8 + 8 + 8)  # (3 at once, then one at a time after each wait)
        self.assertNotIn('secret', json.dumps(s))


class Handshake(Exception):
    """What edge-tts raises when Microsoft says "too many" (aiohttp's WSServerHandshakeError)."""
    status = 429

    def __str__(self):
        return "429, message='Invalid response status', url='wss://speech.example/v1?Key=secret&Sec-MS-GEC=abc'"


class Busy(unittest.TestCase):
    def test_a_reader_is_tried_again_soon_a_whole_book_waits(self):
        calls = []

        async def speak(text, voice, rate):
            calls.append(text)
            raise Handshake()

        async def nap(_seconds):
            pass
        with mock.patch.object(tts, '_speak', speak), mock.patch.object(tts, '_note', lambda *a: None), \
                mock.patch.object(tts.asyncio, 'sleep', nap), \
                mock.patch.object(tts.auth, 'config', lambda: {'azureSpeechKey': 'k'}), \
                mock.patch.object(tts, '_azure_speak', side_effect=AssertionError('paid voices not used for "too many"')):
            with self.assertRaises(tts.TooMany) as reader:
                asyncio.run(tts._speak_again('Hello', 'en-US-AriaNeural', 0))
            self.assertEqual(len(calls), 3)  # (a reader's sound: tried again twice, a little later)
            with self.assertRaises(tts.TooMany):
                asyncio.run(tts._speak_again('Hello', 'en-US-AriaNeural', 0, bulk=True))
            self.assertEqual(len(calls), 4)  # (a whole book's: not at once; prepare.py waits)
        self.assertEqual(tts.friendly_error(reader.exception), tts.BUSY)
        self.assertEqual(tts.friendly_error(Handshake()), tts.BUSY)
        self.assertNotIn('secret', str(reader.exception))
        self.assertEqual(prepare._said(RuntimeError("500, message='Bad', url='wss://x.example/?Key=secret'")), "500, message='Bad'")


USERS = {'admin': {'id': 1, 'admin': 1, 'name': 'Admin'}, 'owner': {'id': 2, 'admin': 0, 'name': 'Owner'}}


class Api(Base):
    """Through the server: only an admin; a reader's /api/say gets a kept sentence at once, not counted."""

    def setUp(self):
        super().setUp()
        self.book['owner'] = 2
        self.counted = []
        for p in (mock.patch.object(server, 'MODE', 'public'), mock.patch.object(server, 'STUDENT', False),
                  mock.patch.object(server.subscriptions, 'required', return_value=False),
                  mock.patch.object(server.Handler, 'user', lambda h: USERS.get(h.headers.get('X-Test-User', ''))),
                  mock.patch.object(server.Handler, 'same_origin', lambda h: True),
                  mock.patch.object(server.tts, 'missing_packages', lambda *a: None),
                  mock.patch.object(server.accounts, 'limited', lambda *a: self.counted.append(a[0]) and False)):
            p.start()
            self.addCleanup(p.stop)
        self.http = ThreadingHTTPServer(('127.0.0.1', 0), server.Handler)
        threading.Thread(target=self.http.serve_forever, daemon=True).start()
        self.addCleanup(self.http.server_close)
        self.addCleanup(self.http.shutdown)

    def call(self, method, path, who, body=None):
        c = http.client.HTTPConnection('127.0.0.1', self.http.server_address[1], timeout=20)
        c.request(method, path, body=json.dumps(body) if body is not None else None,
                  headers={'X-Test-User': who, 'Content-Type': 'application/json'})
        r = c.getresponse()
        data = r.read()
        c.close()
        return r.status, r.headers, data

    def test_admin_only_and_kept_at_once(self):
        url = f'/api/books/{BOOK}/prepare'
        self.assertEqual(self.call('GET', '/api/books/prepare-queue', 'owner')[0], 403)
        self.assertEqual(self.call('GET', '/api/books/prepare-queue', 'admin')[0], 200)
        for action in ('priority', 'resume'):
            self.assertEqual(self.call('POST', url + '/' + action, 'owner')[0], 403)
            self.assertEqual(self.call('POST', url + '/' + action, 'admin')[0], 409)
        self.assertEqual(self.call('GET', url, 'owner')[0], 403)
        self.assertEqual(self.call('POST', url, 'owner', {'langs': ['fr']})[0], 403)
        status, _h, data = self.call('GET', url, 'admin')
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(data)['counts']['pages'], 2)
        self.assertEqual(self.call('POST', url, 'admin', {'langs': []})[0], 400)
        status, _h, data = self.call('POST', url, 'admin', {'langs': [], 'voices': {'en': ['en-US-AriaNeural']}, 'words': False})
        self.assertEqual(status, 200, data)
        self.finish()
        made = len(self.made)
        # A reader's browser asks for a sentence of the book: at once, from what is kept, and not counted.
        self.counted.clear()
        status, headers, data = self.call('POST', '/api/say', 'owner', {'parts': prepare.pieces('B: Hello teacher!'), 'voices': {}})
        self.assertEqual((status, headers['X-Said']), (200, 'kept'))
        self.assertEqual((len(self.made), self.counted), (made, []))
        size = int.from_bytes(data[:4], 'big')
        self.assertIn('words', json.loads(data[4:4 + size]))
        status, headers, _ = self.call('POST', '/api/say', 'owner', {'parts': [{'lang': 'en', 'text': 'Something else.'}], 'voices': {}})
        self.assertEqual((status, headers['X-Said'], self.counted), (200, 'made', ['say']))
        self.assertEqual(self.call('POST', url + '/stop', 'admin')[0], 200)
        status, _h, data = self.call('DELETE', url, 'admin')
        self.assertEqual((status, json.loads(data)['kept']['files']), (200, 0))


if __name__ == '__main__':
    unittest.main()
