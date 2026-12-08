"""A finished book's PDF replaced by a better copy of it (web/library.py: replace_pdf): every page's
picture drawn again from the new PDF, as big as before; the text and its corrections, the play
buttons and the pictures replaced (put in the new one again) stay. Another book (other pages, or
pages of another shape) is refused, and nothing changes.

Run: python -m unittest web/tests/test_better_pdf.py
"""
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

from PIL import Image

WEB = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WEB / 'tools'))
sys.path.insert(0, str(WEB))
import db  # noqa: E402
import library  # noqa: E402

GREY, YELLOW, BLUE = (150, 150, 150), (240, 220, 90), (30, 60, 220)


def make_pdf(path, color, pages=2, size=(600, 800)):
    """A PDF of these pages, each a picture of one color over it all (a scan)."""
    import pypdfium2 as pdfium
    pdf = pdfium.PdfDocument.new()
    for _ in range(pages):
        page = pdf.new_page(*size)
        img = pdfium.PdfImage.new(pdf)
        img.set_bitmap(pdfium.PdfBitmap.from_pil(Image.new('RGB', (60, 80), color)))
        img.set_matrix(pdfium.PdfMatrix().scale(*size))
        page.insert_obj(img)
        page.gen_content()
    pdf.save(path)
    pdf.close()


def pdf_bytes(color, pages=2, size=(600, 800)):
    with tempfile.TemporaryDirectory() as d:
        make_pdf(f'{d}/x.pdf', color, pages, size)
        return Path(f'{d}/x.pdf').read_bytes()


def near(a, b, by=40):
    return all(abs(x - y) <= by for x, y in zip(a, b))


class BetterPdfTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='lingua-better-pdf-test-')
        self.old_conn, db._conn = db._conn, None
        self.patches = [mock.patch.object(db, 'DATA', self.tmp.name),
                        mock.patch.object(library, 'BOOKS', str(Path(self.tmp.name) / 'books'))]
        for patch in self.patches:
            patch.start()
        self.user = {'id': db.LOCAL_USER, 'name': 'You', 'admin': True}
        b = library.create(self.user, {'kind': 'pdf', 'title': 'Scan', 'importOptions': {'language': 'en'}})
        self.bid = b['id']
        make_pdf(library.folder(self.bid, 'source', 'book.pdf'), GREY)
        for sub in ('pages', 'thumbs', 'text', 'edits'):
            Path(library.folder(self.bid, sub)).mkdir(parents=True)
        self.size = (1600, 2133)
        for n in (1, 2):
            Image.new('RGB', self.size, GREY).save(library.folder(self.bid, 'pages', f'{n}.webp'), 'WEBP')
            Image.new('RGB', (240, 320), GREY).save(library.folder(self.bid, 'thumbs', f'{n}.webp'), 'WEBP')
            doc = {'words': [[100, 1500, 120, 30, f'Page{n}.', 0, 0]], 'sent': [[0, 1]], 'clause': [[0, 1]], 'blocks': [[0, 1]]}
            Path(library.folder(self.bid, 'text', f'{n}.json')).write_text(json.dumps(doc), encoding='utf-8')
        # What was made on the pages: a correction, a play button, a recording.
        Path(library.folder(self.bid, 'edits', '2.json')).write_text(json.dumps({'words': [[100, 1500, 120, 30, 'Corrected.', 0, 0]], 'sent': [[0, 1]],
                                                                                 'clause': [[0, 1]], 'blocks': [[0, 1]], 'edited': True}), encoding='utf-8')
        Path(library.folder(self.bid, 'migration-assets.json')).write_text(json.dumps(
            {'version': 1, 'pages': {'2': [{'t': 'audio', 'x': 70, 'y': 90, 'title': 'Track 2.01', 'src': '/m/a.mp3', 'added': True}]}}), encoding='utf-8')
        db.run("UPDATE books SET status = 'ready', pages = ?, updated = 1000 WHERE id = ?",
               (json.dumps([{'n': str(n), 'w': self.size[0], 'h': self.size[1], 'words': 1} for n in (1, 2)]), self.bid))
        self.kept = {p: Path(library.folder(self.bid, p)).read_bytes() for p in ('text/1.json', 'text/2.json', 'edits/2.json', 'migration-assets.json')}

    def tearDown(self):
        if db._conn is not None:
            db._conn.close()
        db._conn = self.old_conn
        for patch in reversed(self.patches):
            patch.stop()
        self.tmp.cleanup()

    def look(self, n):
        with Image.open(library.folder(self.bid, 'pages', f'{n}.webp')) as im:
            return im.convert('RGB')

    def replace(self, data):
        with mock.patch.object(library, '_queue_up') as queued:
            pages = library.replace_pdf(library.get(self.bid), self.user, data)
        self.assertEqual(queued.call_args.args[0], ('pdf', self.bid))
        library._replace_pdf(self.bid)
        return pages

    def test_pages_drawn_again_all_else_kept(self):
        # A picture replaced on page 1 before: put in the new pages and PDF again.
        box = [200, 300, 400, 300]
        out = io.BytesIO()
        Image.new('RGB', (200, 150), BLUE).save(out, 'PNG')
        library.replace_picture(library.get(self.bid), '1', box, out.getvalue(), 'cover')
        self.kept['text/1.json'] = Path(library.folder(self.bid, 'text', '1.json')).read_bytes()
        new = pdf_bytes(YELLOW)
        self.assertEqual(self.replace(new), 2)
        self.assertEqual(library.job(self.bid)['state'], 'done')
        for n in (1, 2):
            page = self.look(n)
            self.assertEqual(page.size, self.size, 'as big as before: what is on it keeps its place')
            self.assertTrue(near(page.getpixel((1200, 1800)), YELLOW), page.getpixel((1200, 1800)))
            with Image.open(library.folder(self.bid, 'thumbs', f'{n}.webp')) as th:
                self.assertTrue(near(th.convert('RGB').getpixel((120, 200)), YELLOW))
        self.assertTrue(near(self.look(1).getpixel((400, 450)), BLUE), 'the picture replaced is in the new page')
        self.assertEqual(Path(library.folder(self.bid, 'source', 'book.original.pdf')).read_bytes(), new)
        import pypdfium2 as pdfium
        pdf = pdfium.PdfDocument(library.folder(self.bid, 'source', 'book.pdf'))
        img = pdf[0].render(scale=1600 / 600).to_pil().convert('RGB')
        pdf.close()
        self.assertTrue(near(img.getpixel((400, 450)), BLUE) and near(img.getpixel((1200, 1800)), YELLOW), 'the PDF to download: new, with the picture')
        for path, data in self.kept.items():
            self.assertEqual(Path(library.folder(self.bid, path)).read_bytes(), data, f'{path} kept')
        self.assertGreater(library.get(self.bid)['updated'], 1000, 'new addresses: the browsers take the new pictures')
        self.assertFalse(Path(library.folder(self.bid, 'source', 'book.next.pdf')).exists())

    def test_without_pictures_the_pdf_itself(self):
        new = pdf_bytes(YELLOW)
        self.replace(new)
        self.assertEqual(Path(library.folder(self.bid, 'source', 'book.pdf')).read_bytes(), new)
        self.assertFalse(Path(library.folder(self.bid, 'source', 'book.original.pdf')).exists())

    def test_another_book_refused(self):
        b = library.get(self.bid)
        old = Path(library.folder(self.bid, 'source', 'book.pdf')).read_bytes()
        for data, message in ((pdf_bytes(YELLOW, pages=3), 'has 3 pages; the book’s has 2'),
                              (pdf_bytes(YELLOW, size=(800, 800)), 'Page 1, 2 of the new PDF has another shape'),
                              (b'not a pdf', 'not a PDF')):
            with self.assertRaisesRegex(library.LibraryError, message):
                library.replace_pdf(b, self.user, data)
        self.assertEqual(Path(library.folder(self.bid, 'source', 'book.pdf')).read_bytes(), old)
        self.assertFalse(Path(library.folder(self.bid, 'source', 'book.next.pdf')).exists())
        self.assertTrue(near(self.look(1).getpixel((800, 800)), GREY))
        with self.assertRaisesRegex(library.LibraryError, 'finished book'):
            db.run("UPDATE books SET status = 'new' WHERE id = ?", (self.bid,))
            library.replace_pdf(library.get(self.bid), self.user, pdf_bytes(YELLOW))


if __name__ == '__main__':
    unittest.main()
