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

    def test_accurate_models_missing_one_falls_back_to_the_standard_ones(self):
        calls = []
        def fake(cmd, **kw):
            calls.append(cmd)
            if '--tessdata-dir' in cmd:  # (Failed loading language 'chi_sim_vert': no table)
                return subprocess.CompletedProcess(cmd, 0, b"Failed loading language 'chi_sim_vert'\n", b'')
            return subprocess.CompletedProcess(cmd, 0, TABLE.encode(), b'')
        best = ['--tessdata-dir', 'x', '--oem', '1']
        with mock.patch.object(ocr, '_best_args', return_value=best), mock.patch.object(ocr.subprocess, 'run', side_effect=fake):
            page = ocr._tesseract('x.png', 'chi_sim')
        self.assertEqual(len(calls), 2)
        self.assertEqual(page['lines'][0]['words'][0]['t'], '你好')


if __name__ == '__main__':
    unittest.main()
