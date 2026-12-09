"""The boxes a page of a finished book opens with in the page layouts (web/library.py review_layout): its own saved
boxes; else one box around each paragraph it has in the book, so they fit its text at once — also once the owner
has checked the designs (not the boxes of its design, drawn on another page of that design).

Run: python -m unittest discover -s web/tests -p test_layout_boxes.py -v
"""
import json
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

TEMPLATE = [{'x': 0.05, 'y': 0.02, 'w': 0.3, 'h': 0.08, 'kind': 'text'}, {'x': 0.6, 'y': 0.7, 'w': 0.3, 'h': 0.2, 'kind': 'text'}]


class LayoutBoxesTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='lingua-layout-boxes-test-')
        self.patch = mock.patch.object(library, 'BOOKS', self.tmp.name)
        self.patch.start()
        self.b = {'id': 'L0123456789', 'kind': 'images', 'status': 'ready', 'updated': 5, 'import_options': '{"language": "en"}'}
        f = lambda *p: library.folder(self.b['id'], *p)  # noqa: E731
        for sub in ('source', 'pages', 'text'):
            os.makedirs(f(sub))
        Image.new('RGB', (1000, 1400), 'white').save(f('source', 'image-0.png'))
        Image.new('RGB', (1000, 1400), 'white').save(f('pages', '1.webp'))
        # Two paragraphs: one at the top left, one in the middle.
        words = [[100, 300, 120, 30, 'First', 0, 1], [240, 300, 160, 30, 'paragraph.', 0, 0],
                 [400, 800, 120, 30, 'Second', 1, 1], [540, 800, 160, 30, 'paragraph.', 1, 0]]
        with open(f('text', '1.json'), 'w', encoding='utf-8') as out:
            json.dump({'words': words, 'sent': [[0, 2], [2, 4]], 'clause': [[0, 2], [2, 4]], 'blocks': [[0, 1], [1, 2]]}, out)
        self.saved = {'for': {'kind': 'images', 'pages': '', 'total': 1}, 'checked': True,
                      'designs': [{'pages': [1], 'example': 1, 'areas': TEMPLATE}], 'other': [], 'pageAreas': {}}
        self.write()

    def write(self):
        with open(library.folder(self.b['id'], 'designs.json'), 'w', encoding='utf-8') as out:
            json.dump(self.saved, out)

    def tearDown(self):
        self.patch.stop()
        self.tmp.cleanup()

    def test_boxes_fit_the_paragraphs_of_the_page(self):
        got = library.review_layout(self.b, 1)
        self.assertEqual(got['how'], 'saved', 'read from the book, no OCR')
        areas = got['areas']
        self.assertEqual(len(areas), 2, 'one box a paragraph')
        self.assertNotEqual([(a['x'], a['y']) for a in areas], [(a['x'], a['y']) for a in TEMPLATE], 'not the design’s boxes')
        first = areas[0]
        self.assertTrue(first['x'] < 0.1 < first['x'] + first['w'] and first['y'] < 300 / 1400 < first['y'] + first['h'],
                        f'the first box is around the first paragraph: {first}')
        self.assertLess(first['w'], 0.4, 'and fits it')

    def test_own_boxes_are_kept(self):
        mine = [{'x': 0.1, 'y': 0.1, 'w': 0.8, 'h': 0.8, 'kind': 'paragraph'}]
        self.saved['pageAreas'] = {'1': mine}
        self.write()
        self.assertEqual(library.review_layout(self.b, 1)['areas'], mine)


if __name__ == '__main__':
    unittest.main()
