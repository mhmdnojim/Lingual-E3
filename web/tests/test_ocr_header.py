"""Tesseract's table is read even when a warning line comes before its header (that gave "KeyError: 'level'");
without a table the real message is shown. Run: python -m unittest web/tests/test_ocr_header.py"""
from pathlib import Path
import subprocess
import sys
import unittest
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import ocr

HEAD = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n'
TABLE = HEAD + '1\t1\t0\t0\t0\t0\t0\t0\t800\t600\t-1\t\n5\t1\t1\t1\t1\t1\t10\t20\t30\t40\t95\t你好\n'


def run(stdout, stderr=b'', code=0):
    return mock.patch.object(ocr.subprocess, 'run', return_value=subprocess.CompletedProcess([], code, stdout, stderr))


class OcrHeaderTest(unittest.TestCase):
    def test_plain_table(self):
        with run(TABLE.encode()):
            page = ocr._tesseract('x.png', 'chi_sim')
        self.assertEqual((page['w'], page['h']), (800, 600))
        self.assertEqual(page['lines'][0]['words'][0]['t'], '你好')

    def test_warning_line_before_the_header(self):
        with run(('Warning: Invalid resolution 0 dpi. Using 70 instead.\n' + TABLE).encode()):
            page = ocr._tesseract('x.png', 'chi_sim')
        self.assertEqual(page['lines'][0]['words'][0]['t'], '你好')

    def test_no_table_shows_what_tesseract_said(self):
        with run(b'', b'Segmentation fault'):
            with self.assertRaisesRegex(ocr.OcrError, 'Segmentation fault'):
                ocr._tesseract('x.png', 'chi_sim')


if __name__ == '__main__':
    unittest.main()
