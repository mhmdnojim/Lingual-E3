"""A book's flashcards (cards.py): what the builder sends is checked and kept for good; built again, replaced;
none built yet: an empty list."""
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import cards


def lesson(**kw):
    out = {'unit': 'Unit 1', 'title': 'Lesson 1', 'pages': [3, 4],
           'words': [{'text': '不同', 'pronunciation': 'bù tóng', 'meaning': 'different', 'number': 41, 'page': 3, 'path': 'p3'}],
           'sentences': [{'text': '你好吗？', 'page': 4, 'path': 'p4'}], 'more': [], 'checks': [{'page': 3, 'reason': 'Missing number 42.'}]}
    out.update(kw)
    return out


class Cards(unittest.TestCase):
    def test_none_built_yet(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(cards.load(os.path.join(tmp, 'cards.json')), {'lessons': [], 'built': None})

    def test_kept_and_read_back(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, 'L0123456789', 'cards.json')
            saved = cards.save(path, {'lessons': [lesson()], 'language': 'zh-Hans'})
            self.assertIsInstance(saved['built'], int)
            back = cards.load(path)
            self.assertEqual(back, saved)
            l = back['lessons'][0]
            self.assertEqual((l['unit'], l['title'], l['pages']), ('Unit 1', 'Lesson 1', [3, 4]))
            self.assertEqual(l['words'][0], {'text': '不同', 'meaning': 'different', 'pronunciation': 'bù tóng', 'path': 'p3', 'number': 41, 'page': 3})
            self.assertEqual(l['sentences'][0]['text'], '你好吗？')
            self.assertEqual(l['checks'], [{'page': 3, 'reason': 'Missing number 42.'}])
            self.assertEqual(back['language'], 'zh-Hans')
            self.assertNotIn('by', back)  # (nothing about who built them: every reader gets this file)
            # Built again: the cards before are replaced.
            cards.save(path, {'lessons': [lesson(title='Lesson 2', words=[], sentences=[{'text': 'Hello.'}])]})
            self.assertEqual([l['title'] for l in cards.load(path)['lessons']], ['Lesson 2'])
            self.assertFalse(os.path.exists(path + '.tmp'))

    def test_pinyin_and_sentence_kept(self):
        w = {'text': '不同', 'reading': 'bù tóng', 'example': '我们不同。', 'exampleReading': 'wǒ men bù tóng', 'examplePath': 'p4'}
        data = cards.clean({'lessons': [lesson(words=[w])], 'version': 2})
        self.assertEqual(data['lessons'][0]['words'][0], w)
        self.assertEqual(data['version'], 2)
        self.assertEqual(cards.clean({'lessons': [lesson()]})['version'], 1)  # (built before: the window asks for building again)
        self.assertEqual(cards.clean({'lessons': [lesson()], 'version': 'x'})['version'], 1)

    def test_translations_kept(self):
        # Made once (building, or "Translate the cards"), by language; the page label of a book uploaded ('71') too.
        w = {'text': '不同', 'page': '71', 'tr': {'en': ' different ', 'ar': 'مختلف', 'bad code': 'x', 'fr': '', 'de': 5},
             'exampleTr': {'en': 'We are different.'}}
        data = cards.clean({'lessons': [lesson(words=[w])], 'translated': ['en', 'en', 'no way', 3]})
        got = data['lessons'][0]['words'][0]
        self.assertEqual(got['page'], '71')
        self.assertEqual(got['tr'], {'en': 'different', 'ar': 'مختلف', 'de': '5'})
        self.assertEqual(got['exampleTr'], {'en': 'We are different.'})
        self.assertEqual(data['translated'], ['en'])
        self.assertEqual(cards.clean({'lessons': [lesson()]})['translated'], [])
        many = {chr(97 + i // 26) + chr(97 + i % 26): 't' for i in range(40)}  # ('aa', 'ab', …)
        self.assertEqual(len(cards.clean({'lessons': [lesson(words=[{'text': 'a', 'tr': many}])]})['lessons'][0]['words'][0]['tr']), cards.MAX_LANGS)

    def test_cleaned(self):
        data = cards.clean({'lessons': [lesson(
            title='  Lesson\n 3 ', pages=[1, 'ii', 'x y', -2, True, 5],
            words=[{'text': '  a   b ', 'number': True, 'page': 1.5, 'meaning': 'one\ntwo', 'extra': 'dropped'}, {'text': ''}, 'x', None],
            checks=[{'page': 'x y', 'reason': 'no page'}, {'page': 2, 'reason': ''}, {'page': '12', 'reason': 'ok'}])]})
        l = data['lessons'][0]
        self.assertEqual(l['title'], 'Lesson 3')
        self.assertEqual(l['pages'], [1, 'ii', 5])  # (numbers, or the labels of the disc's pages)
        self.assertEqual(l['words'], [{'text': 'a b', 'meaning': 'one\ntwo'}])  # (a meaning keeps its lines: senses)
        self.assertEqual(l['checks'], [{'page': '12', 'reason': 'ok'}])

    def test_refused(self):
        for bad in (None, [], {'lessons': 'x'}, {'lessons': []}, {'lessons': [lesson(words=[], sentences=[], more=[])]}):
            with self.assertRaises(ValueError):
                cards.clean(bad)
        many = [{'text': f'w{i}'} for i in range(cards.MAX_CARDS + 1)]
        with self.assertRaises(ValueError):
            cards.clean({'lessons': [lesson(words=many)]})
        with self.assertRaises(ValueError):
            cards.clean({'lessons': [lesson() for _ in range(cards.MAX_LESSONS + 1)]})

    def test_a_damaged_file_is_none_built(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, 'cards.json')
            with open(path, 'w', encoding='utf-8') as f:
                f.write('{not json')
            self.assertEqual(cards.load(path)['lessons'], [])
            with open(path, 'w', encoding='utf-8') as f:
                json.dump({'other': 1}, f)
            self.assertEqual(cards.load(path)['lessons'], [])


if __name__ == '__main__':
    unittest.main()
