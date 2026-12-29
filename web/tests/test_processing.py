"""No external services. Temporary database, book sources and task workers."""
import concurrent.futures
import io
import sys
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import book_uploads
import db
import library
import processing
from test_give_books import isolate, restore


class Center(unittest.TestCase):
    def setUp(self):
        isolate(self)
        self.addCleanup(restore, self)
        limits = processing.settings()
        self.addCleanup(processing.configure, limits, False)
        self.addCleanup(self.wait)
        db.conn()
        self.reader = {'id': 10, 'admin': False}
        self.helper = {'id': 2, 'admin': True, 'email': 'helper@example.test'}
        self.site = {'id': db.LOCAL_USER, 'admin': True}

    def wait(self):
        until = time.monotonic() + 40
        while time.monotonic() < until:
            with processing._lock:
                if not processing._active:
                    return
            time.sleep(.02)
        self.fail('Queue did not drain')

    def book(self, uid=10, kind='pdf'):
        return library.create({'id': uid, 'admin': False}, {'title': 'Test', 'kind': kind})

    def send(self, book, data, offset, total, token='a' * 64):
        return book_uploads.receive(book, self.reader, 'pdf', io.BytesIO(data), len(data),
                                    {'X-Upload-Offset': offset, 'X-Upload-Size': total, 'X-Upload-Key': token})

    def test_upload_reconnect_and_permissions(self):
        book = self.book()
        bid = book['id']
        self.send(book, b'%PDF', 0, 7)
        processing.recover()
        self.assertEqual(book_uploads.status(bid, 'pdf')['state'], 'interrupted')
        with self.assertRaises(library.LibraryError):
            self.send(book, b'BAD', 4, 7, 'b' * 64)
        with self.assertRaises(library.LibraryError):
            self.send(book, b'No', 5, 7)
        book_uploads.control(bid, 'pdf', 'pause')
        with self.assertRaises(library.LibraryError):
            self.send(book, b'123', 4, 7)
        book_uploads.control(bid, 'pdf', 'resume')
        self.send(book, b'123', 4, 7)
        self.assertEqual(Path(library.folder(bid, 'source', 'book.pdf')).read_bytes(), b'%PDF123')
        self.assertFalse(library.can_read(book, self.helper))
        self.assertFalse(library.can_edit(book, self.helper))
        self.assertTrue(library.can_read(book, self.site))
        self.assertTrue(library.can_read(book, self.reader))
        self.assertTrue(library.give(self.helper, [bid], [], True)['problems'])
        processing.accessed(book, self.site)
        processing.accessed(book, self.site)
        self.assertEqual(len(processing.dashboard(True)['events']), 1)
        self.assertEqual(processing.dashboard(False)['events'], [])

    def test_quota_and_cancel(self):
        processing.configure({'user_mb': 1})
        one, two = self.book(), self.book()
        self.send(one, b'%PDF', 0, 900000)
        with self.assertRaises(library.LibraryError):
            self.send(two, b'%PDF', 0, 900000)
        book_uploads.control(one['id'], 'pdf', 'cancel')
        self.send(two, b'%PDF', 0, 900000)
        self.assertFalse(Path(library.folder(one['id'], 'upload-pdf.part')).exists())
        with self.assertRaises(ValueError):
            processing.configure({'workers': 100})

    def test_recovery_priority_and_fairness(self):
        books = [self.book(i)['id'] for i in (10, 10, 11, 12)]
        order = []
        with mock.patch.object(processing, '_dispatch'):
            for bid in books:
                processing.submit(('layouts', bid))
            ids = [r['id'] for r in processing._waiting()]
            processing.control(ids[3], 'priority')
            processing.control(ids[1], 'pause')
            db.run("UPDATE processing_jobs SET state='working' WHERE id=?", (ids[0],))
        with mock.patch.object(library, '_execute', side_effect=lambda _, bid: order.append(bid)):
            processing.recover()
            self.wait()
            self.assertEqual(order, [books[3], books[0], books[2]])
            processing.control(ids[1], 'resume')
            self.wait()
            self.assertEqual(order[-1], books[1])
            with mock.patch.object(processing, '_dispatch'):
                for bid in books[:3]:
                    processing.submit(('layouts', bid))
            with processing._lock:
                processing._dispatch()
            self.wait()
            self.assertEqual(order[-3:], [books[2], books[0], books[1]])

    def test_pause_running_retry_and_cancel(self):
        bid = self.book()['id']
        running, proceed = threading.Event(), threading.Event()

        def fake(_, book):
            running.set()
            proceed.wait(5)
            library._set_job(book, done=1, total=2, stage='Saving')

        with mock.patch.object(library, '_execute', side_effect=fake):
            processing.submit(('make', bid))
            self.assertTrue(running.wait(5))
            jid = db.one('SELECT id FROM processing_jobs')['id']
            processing.control(jid, 'pause')
            proceed.set()
            self.wait()
        self.assertEqual(processing.dashboard(True)['jobs'][0]['state'], 'paused')
        with mock.patch.object(library, '_execute', side_effect=library.LibraryError('Check file')), self.assertLogs(level='ERROR'):
            processing.control(jid, 'resume')
            self.wait()
        self.assertEqual(library.get(bid)['status'], 'error')
        with mock.patch.object(processing, '_dispatch'):
            processing.control(jid, 'retry')
            processing.control(jid, 'cancel')
        self.assertEqual(processing.dashboard(True)['jobs'][0]['state'], 'cancelled')

    def test_retry_only_missing_source_pages(self):
        book = self.book()
        bid = book['id']
        def partial(*args):
            processing.committing([5, 9])
            db.run("UPDATE books SET status='ready' WHERE id=?", (bid,))
            library._set_job(bid, state='done')
        with mock.patch.object(library, '_execute', side_effect=partial):
            processing.submit(('make', bid))
            self.wait()
        job = processing.dashboard(True)['jobs'][0]
        self.assertEqual(job['state'], 'partial')
        with mock.patch.object(library, '_selection', return_value=([1, 4, 8], 10)), \
                mock.patch.object(library, '_execute') as execute:
            processing.control(job['task'], 'retry')
            self.wait()
            execute.assert_called_once_with('pages', bid, [5, 9])

    def test_concurrent_uploads_and_build_dispatch(self):
        # Actual source writes and scheduler, simulated rendering. No paid API or large OCR load.
        processing.configure({'workers': 2})
        peak = active = 0
        lock = threading.Lock()

        def build(_, bid):
            nonlocal peak, active
            with lock:
                active += 1
                peak = max(active, peak)
            try:
                self.assertTrue(Path(library.folder(bid, 'source', 'text.json')).exists())
                time.sleep(.01)
                db.run("UPDATE books SET status='ready' WHERE id=?", (bid,))
            finally:
                with lock:
                    active -= 1

        for count in (15, 50, 100):
            barrier = threading.Barrier(count, timeout=30)
            def submit(uid):
                user = dict(id=uid, admin=False)
                db.run('INSERT INTO users(id,email,name,created) VALUES(?,?,?,1)', (uid, f'{uid}@example.test', str(uid)))
                barrier.wait()
                b = self.book(uid, 'text')
                raw = b'{"text":"A short lesson."}'
                book_uploads.receive(b, user, 'text', io.BytesIO(raw), len(raw), {})
                library.start(b)

            with mock.patch.object(library, '_execute', side_effect=build):
                with concurrent.futures.ThreadPoolExecutor(count) as pool:
                    list(pool.map(submit, range(count * 10, count * 11)))
                self.wait()
            self.assertEqual(db.one("SELECT COUNT(*) AS n FROM processing_jobs WHERE state='done'")['n'], count)
            self.assertLessEqual(peak, 2)
            db.run('DELETE FROM processing_jobs')
        self.assertEqual(peak, 2)
