"""A page Tesseract is slow on does not stop the book (ocr.py, library.py _ocr / _read): too slow with the
accurate models (a big photo), it is read with the standard ones; too slow with those too, it is given back
empty and marked unread, it is not kept (read again next time) and the book is made all the same. The pages
are read a few at a time (each Tesseract in one thread), in order in the result; each page is kept as soon
as it is read; the progress says how many are read and about how long is left.

Run: python -m unittest web/tests/test_slow_pages.py
"""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock

from PIL import Image

WEB = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WEB))
import library  # noqa: E402
import ocr  # noqa: E402

HEAD = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n'


def table(word):
    return (HEAD + '1\t1\t0\t0\t0\t0\t0\t0\t800\t600\t-1\t\n'
            f'5\t1\t1\t1\t1\t1\t10\t20\t30\t40\t95\t{word}\n').encode()


BEST = ['--tessdata-dir', 'best', '--oem', '1']


class SlowPageTest(unittest.TestCase):
    def test_too_slow_with_the_accurate_models(self):
        calls = []

        def fake(cmd, **kw):
            calls.append((cmd, kw['timeout']))
            if '--tessdata-dir' in cmd:
                raise subprocess.TimeoutExpired(cmd, kw['timeout'])
            return subprocess.CompletedProcess(cmd, 0, table('封面'), b'')
        with mock.patch.object(ocr, '_best_args', return_value=BEST), mock.patch.object(ocr.subprocess, 'run', side_effect=fake):
            page = ocr._tesseract('cover.png', 'chi_sim+eng')
        self.assertEqual([t for _, t in calls], [ocr.BEST_SECONDS, ocr.PLAIN_SECONDS])
        self.assertNotIn('--tessdata-dir', calls[1][0], 'the standard models the second time')
        self.assertEqual(page['lines'][0]['words'][0]['t'], '封面')
        self.assertNotIn('unread', page)

    def test_too_slow_with_both(self):
        def fake(cmd, **kw):
            raise subprocess.TimeoutExpired(cmd, kw['timeout'])
        with mock.patch.object(ocr, '_best_args', return_value=BEST), mock.patch.object(ocr.subprocess, 'run', side_effect=fake):
            page = ocr._tesseract('cover.png', 'chi_sim+eng')
        self.assertEqual(page, {'w': 0, 'h': 0, 'angle': 0, 'lines': [], 'unread': 'timeout'})

    def test_pages_read_a_few_at_a_time_in_order(self):
        running, most, envs, lock = [0], [0], [], threading.Lock()

        def fake(cmd, **kw):
            with lock:
                running[0] += 1
                most[0] = max(most[0], running[0])
                envs.append((kw.get('env') or {}).get('OMP_THREAD_LIMIT'))
            time.sleep(0.05)
            with lock:
                running[0] -= 1
            return subprocess.CompletedProcess(cmd, 0, table(os.path.basename(cmd[1])), b'')
        read, done = {}, []
        pngs = [f'p{i}.png' for i in range(7)]
        with mock.patch.object(ocr, 'AT_ONCE', 3), mock.patch.object(ocr, '_best_args', return_value=[]), \
                mock.patch.object(ocr.subprocess, 'run', side_effect=fake):
            out = ocr._tesseract_pages(pngs, 'eng', page_done=done.append, page_read=lambda i, raw: read.update({i: raw}))
            self.assertEqual([p['lines'][0]['words'][0]['t'] for p in out], pngs, 'in the order of the pages')
            self.assertEqual(sorted(read), list(range(7)))
            self.assertEqual(sorted(done), list(range(1, 8)))
            self.assertEqual(most[0], 3)
            self.assertEqual(set(envs), {'1'}, 'one thread each when pages are read together')
            envs.clear()
            ocr._tesseract_pages(['alone.png'], 'eng')
            self.assertEqual(envs, [None], 'a page alone: Tesseract with all its threads')

    def test_an_error_stops_the_pages_not_started(self):
        started = []

        def fake(cmd, **kw):
            started.append(cmd[1])
            if cmd[1] == 'p0.png':
                return subprocess.CompletedProcess(cmd, 1, b'', b"Failed loading language 'xyz'")
            time.sleep(0.05)
            return subprocess.CompletedProcess(cmd, 0, table('x'), b'')
        with mock.patch.object(ocr, 'AT_ONCE', 2), mock.patch.object(ocr, '_best_args', return_value=[]), \
                mock.patch.object(ocr.subprocess, 'run', side_effect=fake):
            with self.assertRaisesRegex(ocr.OcrError, 'not installed'):
                ocr._tesseract_pages([f'p{i}.png' for i in range(20)], 'xyz')
        self.assertLess(len(started), 20)

    def test_the_progress(self):
        now = time.time()
        self.assertEqual(library._reading(0, 1, now), 'Reading the words of the page (OCR)…')
        self.assertEqual(library._reading(1, 260, now), 'Reading the words of the pages (OCR): 1 of 260 read…')
        self.assertEqual(library._reading(10, 260, now - 600), 'Reading the words of the pages (OCR): 10 of 260 read, about 250 minutes left…')
        self.assertIn('less than a minute left', library._reading(258, 260, now - 60))


class BookTest(unittest.TestCase):
    """_read: pages kept as they are read, an unread page not kept and said in its info."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='lingua-slow-pages-test-')
        self.patches = [mock.patch.object(library, 'BOOKS', self.tmp.name)]
        for p in self.patches:
            p.start()
        self.b = {'id': 'L0123456789', 'kind': 'images'}
        os.makedirs(library.folder(self.b['id'], 'source'))
        for i, color in enumerate(('white', 'yellow', 'pink')):
            Image.new('RGB', (300, 400), color).save(library.folder(self.b['id'], 'source', f'image-{i}.png'))
        self.options = library._clean_options({'language': 'en'})
        self.build = os.path.join(self.tmp.name, 'build')
        os.makedirs(self.build)

    def tearDown(self):
        for p in reversed(self.patches):
            p.stop()
        self.tmp.cleanup()

    def test_an_unread_page_does_not_stop_the_book(self):
        kept_while_reading = []

        def fake_read_pages(pngs, language, english=False, second=None, page_done=None, page_read=None, progress=None):
            out = []
            for i, png in enumerate(pngs):
                raw = ({'w': 0, 'h': 0, 'angle': 0, 'lines': [], 'unread': 'timeout'} if i == 1 else
                       {'w': 300, 'h': 400, 'angle': 0, 'lines': [{'words': [{'t': 'Word', 'x': 10, 'y': 40, 'w': 50, 'h': 20}]}]})
                out.append(raw)
                page_read(i, raw)
                kept_while_reading.append(sorted(os.listdir(library.folder(self.b['id'], 'ocr-cache')))
                                          if os.path.isdir(library.folder(self.b['id'], 'ocr-cache')) else [])
                page_done(i + 1)
            return out
        said = []
        with mock.patch.object(library.ocr, 'read_pages', side_effect=fake_read_pages):
            pages = library._read(self.b, self.options, [0, 1, 2], self.build, lambda stage, done, total: said.append(stage))
        self.assertEqual([info['unread'] for _, _, info in pages], [False, True, False])
        self.assertEqual(kept_while_reading[0], ['1.json'], 'the first page is kept before the next one is read')
        self.assertEqual(sorted(os.listdir(library.folder(self.b['id'], 'ocr-cache'))), ['1.json', '3.json'],
                         'the unread page is not kept: it is read again next time')
        self.assertEqual(pages[1][2]['raw']['w'], 300, 'the unread page has the size of its picture')
        self.assertTrue(any('3 of 3 read' in s for s in said), said)


if __name__ == '__main__':
    unittest.main()
