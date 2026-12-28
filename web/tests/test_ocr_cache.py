"""The words OCR read on a page are kept (web/library.py _read): a page made again after its boxes changed
puts the same words in its boxes in seconds, without reading the scanned page again (a minute or two on the
web host). "Read this page again" (reuse=False) reads it again; another picture or other options too.

Run: python -m unittest discover -s web/tests -p test_ocr_cache.py -v
"""
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

from PIL import Image

WEB = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WEB))
import library  # noqa: E402


class OcrCacheTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='lingua-ocr-cache-test-')
        self.read = []  # (the pictures OCR was asked to read, by their color)

        def fake_ocr(images, build, options, progress, keep=None):
            out = []
            for k, image in enumerate(images):
                self.read.append(image.getpixel((0, 0)))
                out.append({'w': image.width, 'h': image.height, 'lines': [{'words': [
                    {'t': word, 'x': 10 + i * 60, 'y': 40, 'w': 50, 'h': 20} for i, word in enumerate(('Read', 'by', 'OCR.'))]}]})
                if keep:  # (as the real one: each page kept as soon as it is read)
                    keep(k, out[-1])
            return out

        self.patches = [mock.patch.object(library, 'BOOKS', self.tmp.name), mock.patch.object(library, '_ocr', side_effect=fake_ocr)]
        for p in self.patches:
            p.start()
        self.b = {'id': 'L0123456789', 'kind': 'images'}
        os.makedirs(library.folder(self.b['id'], 'source'))
        for i, color in enumerate(('white', 'yellow')):
            Image.new('RGB', (300, 400), color).save(library.folder(self.b['id'], 'source', f'image-{i}.png'))
        self.options = library._clean_options({'language': 'en'})
        self.build = os.path.join(self.tmp.name, 'build')
        os.makedirs(self.build)

    def tearDown(self):
        for p in reversed(self.patches):
            p.stop()
        self.tmp.cleanup()

    def words(self, result):
        return [[w[4] for w in doc['words']] for _, doc, _ in result]

    def test_kept_and_read_again_only_when_asked(self):
        first = library._read(self.b, self.options, [0, 1], self.build, lambda *_: None)
        self.assertEqual(len(self.read), 2, 'both pages are read with OCR the first time')
        again = library._read(self.b, self.options, [0, 1], self.build, lambda *_: None)
        self.assertEqual(len(self.read), 2, 'made again: the words read before, no OCR')
        self.assertEqual(self.words(again), self.words(first), 'the same words')
        self.assertTrue(os.path.isfile(library.folder(self.b['id'], 'ocr-cache', '1.json')))

        library._read(self.b, self.options, [0], self.build, lambda *_: None, reuse=False)
        self.assertEqual(len(self.read), 3, '"Read this page again": OCR reads it again')

        Image.new('RGB', (300, 400), 'blue').save(library.folder(self.b['id'], 'source', 'image-1.png'))
        library._read(self.b, self.options, [0, 1], self.build, lambda *_: None)
        self.assertEqual(len(self.read), 4, 'another picture (page 2): read again; page 1 not')
        self.assertEqual(self.read[-1], (0, 0, 255))

        other = library._clean_options({'language': 'en', 'enhance': True})
        library._read(self.b, other, [0], self.build, lambda *_: None)
        self.assertEqual(len(self.read), 5, 'other options: read again')

    def test_a_damaged_keep_is_read_again(self):
        library._read(self.b, self.options, [0], self.build, lambda *_: None)
        with open(library.folder(self.b['id'], 'ocr-cache', '1.json'), 'w', encoding='utf-8') as f:
            f.write('{not json')
        result = library._read(self.b, self.options, [0], self.build, lambda *_: None)
        self.assertEqual(len(self.read), 2, 'a damaged file: the page is read again')
        self.assertEqual(self.words(result), [['Read', 'by', 'OCR.']])


if __name__ == '__main__':
    unittest.main()
