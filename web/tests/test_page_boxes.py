"""Boxes for every page of a finished book (web/library.py set_page_boxes): one box round each paragraph of a page, from
the text the book has (no OCR), saved as its boxes and marked as the app's ('auto'): put when the book is made, and by
"Read all / next / previous pages" in the page layouts. The owner's own boxes are kept unless asked; a whole book made
again reads the app's pages as before (designs.plan); a box the owner changes is the owner's again (save_designs).

Run: python -m unittest discover -s web/tests -p test_page_boxes.py -v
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
import designs  # noqa: E402
import library  # noqa: E402

TEMPLATE = [{'x': 0.05, 'y': 0.02, 'w': 0.9, 'h': 0.9, 'kind': 'text'}]
MINE = [{'x': 0.1, 'y': 0.1, 'w': 0.8, 'h': 0.8, 'kind': 'paragraph'}]


class PageBoxesTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='lingua-page-boxes-test-')
        self.patch = mock.patch.object(library, 'BOOKS', self.tmp.name)
        self.patch.start()
        self.b = {'id': 'L0123456789', 'kind': 'images', 'status': 'ready', 'updated': 5, 'import_options': '{"language": "en"}',
                  'pages': json.dumps([{'n': str(k), 'w': 1000, 'h': 1400, 'words': 4} for k in (1, 2, 3)])}
        f = lambda *p: library.folder(self.b['id'], *p)  # noqa: E731
        for sub in ('source', 'pages', 'text'):
            os.makedirs(f(sub))
        for k in (1, 2, 3):
            Image.new('RGB', (1000, 1400), 'white').save(f('source', f'image-{k - 1}.png'))
            Image.new('RGB', (1000, 1400), 'white').save(f('pages', f'{k}.webp'))
        # Pages 1 and 2: two paragraphs each; page 3: no words (a picture).
        words = [[100, 300, 120, 30, 'First', 0, 1], [240, 300, 160, 30, 'paragraph.', 0, 0],
                 [400, 800, 120, 30, 'Second', 1, 1], [540, 800, 160, 30, 'paragraph.', 1, 0]]
        for k, doc in ((1, {'words': words, 'sent': [[0, 2], [2, 4]], 'clause': [[0, 2], [2, 4]], 'blocks': [[0, 1], [1, 2]]}),
                       (2, {'words': words, 'sent': [[0, 2], [2, 4]], 'clause': [[0, 2], [2, 4]], 'blocks': [[0, 1], [1, 2]]}),
                       (3, {'words': [], 'sent': [], 'clause': [], 'blocks': []})):
            with open(f('text', f'{k}.json'), 'w', encoding='utf-8') as out:
                json.dump(doc, out)
        self.saved = {'for': {'kind': 'images', 'pages': '', 'total': 3}, 'checked': True,
                      'designs': [{'pages': [1, 2, 3], 'example': 1, 'areas': TEMPLATE}], 'other': [], 'pageAreas': {}}
        self.write()

    def write(self):
        with open(library.folder(self.b['id'], 'designs.json'), 'w', encoding='utf-8') as out:
            json.dump(self.saved, out)

    def kept(self):
        with open(library.folder(self.b['id'], 'designs.json'), encoding='utf-8') as f:
            return json.load(f)

    def tearDown(self):
        self.patch.stop()
        self.tmp.cleanup()

    def test_every_page_gets_its_paragraph_boxes(self):
        put = library.set_page_boxes(self.b)
        self.assertEqual(sorted(put), ['1', '2'], 'a page without words gets no boxes')
        self.assertEqual(len(put['1']), 2, 'one box a paragraph')
        kept = self.kept()
        self.assertEqual(kept['pageAreas'], put, 'saved as the pages’ boxes')
        self.assertEqual(kept['auto'], [1, 2], 'marked as put by the app')
        self.assertEqual(library.review_layout(self.b, 1)['areas'], put['1'], 'the page opens with them')
        self.assertEqual(designs.plan(kept)[1], TEMPLATE, 'made again: the page is read as before (not box by box)')

    def test_owner_boxes_kept_when_the_book_is_made(self):
        self.saved['pageAreas'] = {'1': MINE}
        self.write()
        with mock.patch.object(library, 'get', return_value=self.b):
            library._boxes_when_made(self.b['id'])
        kept = self.kept()
        self.assertEqual(kept['pageAreas']['1'], MINE, 'the owner’s boxes are kept')
        self.assertEqual(len(kept['pageAreas']['2']), 2)
        self.assertEqual(kept['auto'], [2])
        self.assertEqual(designs.plan(kept)[1][0]['strict'], True, 'the owner’s boxes are still read box by box')

    def test_read_pages_again_replaces_and_chooses_pages(self):
        self.saved['pageAreas'] = {'1': MINE}
        self.write()
        put = library.set_page_boxes(self.b, [1])
        self.assertEqual(list(put), ['1'])
        kept = self.kept()
        self.assertNotEqual(kept['pageAreas']['1'], MINE, 'asked: the owner’s boxes are replaced')
        self.assertNotIn('2', kept['pageAreas'], 'only the pages asked')
        self.assertEqual(kept['auto'], [1])
        with self.assertRaises(library.LibraryError):
            library.set_page_boxes(self.b, ['x'])

    def test_not_a_finished_book(self):
        with self.assertRaises(library.LibraryError):
            library.set_page_boxes({**self.b, 'status': 'working'})
        with mock.patch.object(library, 'get', return_value={**self.b, 'status': 'failed'}):
            library._boxes_when_made(self.b['id'])  # (never fails the making)
        self.assertEqual(self.kept()['pageAreas'], {})

    def test_changed_by_the_owner_the_boxes_are_the_owners(self):
        put = library.set_page_boxes(self.b)
        changed = {**put, '2': MINE}
        library.save_designs(self.b, {'designs': self.saved['designs'], 'pageAreas': changed})
        kept = self.kept()
        self.assertEqual(kept['auto'], [1], 'page 1 as the app put it; page 2 changed by the owner')
        self.assertEqual(designs.plan(kept)[2][0]['strict'], True)
        # A page opened in the window gets its boxes saved by itself: the app's too.
        library.save_designs(self.b, {'designs': self.saved['designs'], 'pageAreas': {**changed, '3': MINE}, 'auto': [3]})
        self.assertEqual(self.kept()['auto'], [1, 3])
        self.assertEqual(library.designs_info(self.b)['auto'], [1, 3])

    def test_only_the_pages_changed_are_sent(self):
        put = library.set_page_boxes(self.b)
        # (a big book has boxes on every page: Apply sends the pages changed only, and gets a short answer)
        got = library.save_designs(self.b, {'designs': self.saved['designs'], 'pageAreasChanged': {'2': MINE, '3': MINE}})
        self.assertEqual(got, {'ok': True})
        kept = self.kept()
        self.assertEqual(kept['pageAreas'], {'1': put['1'], '2': MINE, '3': MINE}, 'the other pages keep their boxes')
        self.assertEqual(kept['auto'], [1])
        library.save_designs(self.b, {'designs': self.saved['designs'], 'pageAreasChanged': {'3': None}})
        self.assertEqual(sorted(self.kept()['pageAreas']), ['1', '2'], 'None: the page has no boxes of its own again')
        with self.assertRaises(library.LibraryError):
            library.save_designs(self.b, {'designs': self.saved['designs'], 'pageAreasChanged': {'9': MINE}})


if __name__ == '__main__':
    unittest.main()
