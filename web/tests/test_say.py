"""The website reads a sentence aloud (tts.say, POST /api/say), for browsers without a voice: each
piece by the voice of its language, joined, with the place of every word; kept and not made twice;
the oldest go when there are too many; a refusal told; what is not a text refused.

Run: python -m unittest web/tests/test_say.py
"""
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from unittest import mock

WEB = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WEB))
import server  # noqa: E402
import tts  # noqa: E402

FRAME = b'\xff\xf3\x64\xc4' + bytes(140)  # 24 ms of the sound these voices send


class Say(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.dir = folder.name
        self.made = []
        self.answer = None
        for target, value in ((tts, {'REC_DIR': folder.name, '_say_written': None}),):
            p = mock.patch.multiple(target, **value)
            p.start()
            self.addCleanup(p.stop)
        p = mock.patch.object(tts, '_speak', self.speak)
        p.start()
        self.addCleanup(p.stop)
        p = mock.patch.object(tts, '_note', lambda *a: None)
        p.start()
        self.addCleanup(p.stop)

    async def speak(self, text, voice, rate):
        """A stand-in for Microsoft: every word 0.5 s, then a second of silence."""
        self.made.append((text, voice, rate))
        if self.answer:
            raise self.answer
        words = [w for w in text.replace('，', ' ').replace('。', ' ').replace('.', ' ').split()]
        return FRAME * round((len(words) * 0.5 + 1) / 0.024), [(i * 0.5, i * 0.5 + 0.5, w) for i, w in enumerate(words)]

    def test_words_and_silence(self):
        info, mp3 = tts.say([{'lang': 'en', 'text': 'He said 😀 hello.'}])
        self.assertEqual(self.made, [('He said 😀 hello.', 'en-US-AriaNeural', 0)])
        # (as JavaScript counts: the smiley is two)
        self.assertEqual(info['words'], [[0.0, 0, 0, 2], [0.5, 0, 3, 4], [1.0, 0, 8, 2], [1.5, 0, 11, 5]])
        self.assertAlmostEqual(info['seconds'], 2.3, delta=0.03)  # (0.3 s of the second of silence)
        self.assertEqual(len(mp3), round(info['seconds'] / 0.024) * 144)

    def test_two_languages(self):
        info, _ = tts.say([{'lang': 'zh', 'text': '你好，'}, {'lang': 'en', 'text': 'my friend.'}], {'en': 'en-GB-SoniaNeural', 'zh': 'en-US-AriaNeural'})
        self.assertEqual(sorted(v for _, v, _ in self.made), ['en-GB-SoniaNeural', 'zh-CN-XiaoxiaoNeural'])  # (an English voice cannot be the Chinese one)
        self.assertEqual([w[1:] for w in info['words']], [[0, 0, 2], [1, 0, 2], [1, 3, 6]])
        self.assertAlmostEqual(info['words'][1][0], 0.816, places=2)

    def test_kept(self):
        one = tts.say([{'lang': 'en', 'text': 'Once only.'}])
        self.assertEqual(tts.say([{'lang': 'en', 'text': 'Once only.'}]), one)
        self.assertEqual(len(self.made), 1)
        tts.say([{'lang': 'en', 'text': 'Once only.'}], {'en': 'en-US-GuyNeural'})
        self.assertEqual(len(self.made), 2)

    def test_oldest_go(self):
        with mock.patch.object(tts, 'SAY_KEEP', 60000):
            for i in range(12):
                tts.say([{'lang': 'en', 'text': f'Sentence number {i}.'}])
                for f in Path(self.dir, 'say').rglob('*.say'):
                    os.utime(f, (f.stat().st_atime, f.stat().st_mtime - 100))
        files = list(Path(self.dir, 'say').rglob('*.say'))
        self.assertLessEqual(sum(f.stat().st_size for f in files), 60000 + 20000)
        self.assertLess(len(files), 12)
        n = len(self.made)
        tts.say([{'lang': 'en', 'text': 'Sentence number 11.'}])
        self.assertEqual(len(self.made), n)  # (the newest stayed)

    def test_refused(self):
        for parts in (None, [], 'x', [1], [{'lang': 'en', 'text': ' … '}], [{'lang': 'en', 'text': 'a ' * 900}], [{'lang': '../x', 'text': 'Hi'}], [{'lang': 'en', 'text': 'Hi'}] * 50):
            with self.assertRaises(ValueError, msg=str(parts)[:40]):
                tts.say(parts)
        self.assertEqual(self.made, [])

    def test_other_language(self):
        voices = [{'id': 'es-MX-DaliaNeural', 'locale': 'es-MX'}, {'id': 'ru-RU-SvetlanaNeural', 'locale': 'ru-RU'}]
        with mock.patch.object(tts, '_edge_voices', return_value=voices):
            self.assertEqual(tts.say_voice('ru'), 'ru-RU-SvetlanaNeural')
            with self.assertRaises(ValueError):
                tts.say_voice('eo')

    def test_route(self):
        with mock.patch.object(server, 'MODE', 'local'), mock.patch.object(tts, 'missing_packages', lambda *a: None):
            web = ThreadingHTTPServer(('127.0.0.1', 0), server.Handler)
            threading.Thread(target=web.serve_forever, daemon=True).start()
            self.addCleanup(web.server_close)
            self.addCleanup(web.shutdown)

            def ask(body):
                req = urllib.request.Request(f'http://127.0.0.1:{web.server_port}/api/say', json.dumps(body).encode(), {'Content-Type': 'application/json'})
                return urllib.request.urlopen(req, timeout=20)
            with ask({'parts': [{'lang': 'en', 'text': 'Good morning.'}]}) as r:
                data = r.read()
            size = int.from_bytes(data[:4], 'big')
            self.assertEqual([w[1:] for w in json.loads(data[4:4 + size])['words']], [[0, 0, 4], [0, 5, 7]])
            self.assertTrue(data[4 + size:].startswith(FRAME))
            with self.assertRaises(urllib.error.HTTPError) as e:
                ask({'parts': 'nothing'})
            self.assertEqual(e.exception.code, 400)
            self.answer = RuntimeError('403, message=Invalid response status')
            with self.assertRaises(urllib.error.HTTPError) as e:
                ask({'parts': [{'lang': 'en', 'text': 'Not reached.'}]})
            self.assertEqual((e.exception.code, json.loads(e.exception.read())), (502, {'error': 'The website’s voice cannot be reached now.'}))


if __name__ == '__main__':
    unittest.main()
