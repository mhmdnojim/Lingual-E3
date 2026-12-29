import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from PIL import Image, ImageDraw, ImageFont

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import library
import ocr
import designs


class VocabularyGridTests(unittest.TestCase):
    def test_scripts(self):
        self.assertEqual(ocr._vocabulary_text('５５. 长 (cháng, adj.)', 'zh-Hans'), {'number': 55, 'text': '长'})
        self.assertEqual(ocr._vocabulary_text('41 不同 bù tóng different', 'en')['text'], 'different')
        self.assertEqual(ocr._vocabulary_text('٤. كتاب book', 'ar'), {'number': 4, 'text': 'كتاب'})

    def test_order_and_empty_slot(self):
        def read(path, code, **kwargs):
            self.assertEqual(code, 'chi_sim')
            self.assertEqual(kwargs['psm'], '6')
            return {'lines': [{'words': [{'x': 10, 'y': y, 'h': 20, 't': t}
                                         for y, t in [(315, '4. 安静'), (22, '1. 啊'), (214, '3. 爱人')]]}]}
        with tempfile.TemporaryDirectory() as tmp, patch.object(ocr, 'installed', return_value={'zh-Hans': 'zh-CN'}), \
                patch.object(ocr, 'engine', return_value='tesseract'), patch.object(ocr, '_tesseract', read):
            cells = ocr.vocabulary_grid(Image.new('L', (250, 100)), dict(rows=2, cols=2, language='zh-Hans'), tmp)['cells']
        self.assertEqual([c['text'] for c in cells], ['啊', '', '爱人', '安静'])

    def test_missing_area_survives_layout_rebuild(self):
        areas = [dict(x=i / 5, y=0, w=.18, h=.1, kind='paragraph', text=t)
                 for i, t in enumerate(['啊', '爱情', '爱人', '安静', '安全'])]
        doc, _ = library._doc_in_areas(dict(w=1000, h=600, lines=[]), {}, None, False, areas)
        self.assertEqual([''.join(w[4] for w in doc['words'][a:b]) for a, b in doc['sent']],
                         [a['text'] for a in areas])

    def test_grid_tags_survive_layout_clean_and_rebuild(self):
        areas = designs.clean_areas([dict(x=0, y=i / 5, w=.5, h=.14, kind='paragraph', text=t, vocabulary=i > 0)
                                     for i, t in enumerate(['Lesson 1', 'look after', 'pick up'])])
        doc, _ = library._doc_in_areas(dict(w=1000, h=600, lines=[]), {}, None, False, areas)
        self.assertEqual(doc['vocabulary'], [1, 2])

    def test_limits(self):
        with self.assertRaises(ocr.OcrError):
            ocr.vocabulary_grid(Image.new('L', (500, 600)), dict(rows=30, cols=6, language='en'), '')

    @unittest.skipUnless(os.environ.get('RUN_WINDOWS_GRID'), 'Optional real Windows OCR check')
    def test_real_windows_grid(self):
        words = '啊 爱情 爱人 安静 安全 白色 班长 办 办法 办公室 半夜 帮助 饱 报名 报纸 北方 背 比如 比如说 笔'.split()
        im = Image.new('RGB', (1200, 256), 'white')
        draw = ImageDraw.Draw(im)
        font = ImageFont.truetype('msyhbd.ttc', 32)
        for i, text in enumerate(words):
            draw.text((i % 5 * 240 + 10, i // 5 * 64 + 8), f'{i+1}. {text}', fill='black', font=font)
        with tempfile.TemporaryDirectory() as tmp, patch.object(ocr.db, 'DATA', tmp):
            cells = ocr.vocabulary_grid(im, dict(rows=4, cols=5, language='zh-Hans'), tmp)['cells']
        print([c['text'] for c in cells])
        self.assertGreaterEqual(sum(c['text'] == t for c, t in zip(cells, words)), 18)
