"""Chunked source uploads. Per-book serialization and a short shared quota reservation."""
import contextlib
import mmap
import os
import re
import secrets
import threading
import time

import db
import library

CHUNK = 2 * 1024 * 1024
_locks = [threading.Lock() for _ in range(64)]
_capacity = threading.BoundedSemaphore(8)
_quota = threading.Lock()
_office = threading.Lock()


class InvalidSource(library.LibraryError):
    """A rejected source is different from a recoverable interruption."""


def _lock(bid):
    return _locks[hash(bid) % len(_locks)]


def status(bid, part):
    return db.one('SELECT * FROM book_uploads WHERE book=? AND part=?', (bid, part))


def _path(bid, part):
    return library.folder(bid, 'upload-' + part + '.part')


def control(bid, part, action):
    with _lock(bid):
        row = status(bid, part)
        if not row or row['state'] in ('done', 'cancelled'):
            raise ValueError('This upload has already ended.')
        if action == 'cancel':
            with contextlib.suppress(FileNotFoundError):
                os.remove(_path(bid, part))
            state = 'cancelled'
        elif action == 'pause':
            state = 'paused'
        elif action == 'resume' and row['state'] == 'paused':
            state = 'interrupted'
        else:
            raise ValueError('This upload cannot be changed.')
        db.run('UPDATE book_uploads SET state=?,updated=? WHERE book=? AND part=?',
               (state, int(time.time()), bid, part))


def _reserve(b, u, part, token, total):
    now = int(time.time())
    with _quota:
        if not u['admin']:
            reserved = db.one("""SELECT COALESCE(SUM(a.total),0) AS n FROM book_uploads a
                JOIN books b ON b.id=a.book WHERE b.owner=? AND b.status!='ready'
                AND a.state!='cancelled' AND NOT (a.book=? AND a.part=?)""",
                              (b['owner'], b['id'], part))['n']
            if library._used_bytes(b['owner']) + reserved + total > library.LIMITS['user_mb'] * 2**20:
                raise library.LibraryError('Your storage limit includes unfinished uploads. Remove unused books first.')
        db.run("INSERT OR REPLACE INTO book_uploads VALUES(?,?,?,0,?,'working',?,?)",
               (b['id'], part, token, total, now, now))


def receive(b, user, part, stream, length, headers):
    """Old clients can still send a single PUT. Never buffer an entire PDF in memory."""
    bid = b['id']
    chunked = 'X-Upload-Key' in headers
    token = headers.get('X-Upload-Key', secrets.token_hex(32))
    try:
        offset = int(headers['X-Upload-Offset']) if chunked else 0
        total = int(headers['X-Upload-Size']) if chunked else length
    except (KeyError, TypeError, ValueError):
        raise library.LibraryError('Invalid upload size.')
    document = part in ('pdf', 'word') and b['kind'] == 'pdf'
    photo = b['kind'] == 'images' and re.fullmatch(r'image-\d{1,3}', part) and int(part[6:]) < library.LIMITS['images']
    if not (document or photo or (part in ('picture', 'text') and b['kind'] == 'text')):
        raise library.LibraryError('Unexpected upload type.')
    limit = library.limits(user)['pdf_mb' if document else 'image_mb'] * 2**20
    if not (re.fullmatch('[0-9a-f]{64}', token) and 0 < length <= total <= limit and
            0 <= offset <= total - length and (not chunked or length <= CHUNK)):
        raise library.LibraryError('Invalid upload or file size above the limit.')
    with _lock(bid), _capacity:
        current = library.get(bid)
        if not current or current['status'] != 'new' or current['owner'] != user['id']:
            raise library.LibraryError('Choose a new book to upload this file.')
        path = _path(bid, part)
        row = status(bid, part)
        if row and row['state'] == 'paused':
            raise library.LibraryError('An administrator paused this upload. Retry after it is resumed.')
        if row and row['state'] == 'cancelled' and row['token'] == token:
            raise library.LibraryError('This upload was cancelled. Start a new upload.')
        if not row or row['token'] != token:
            if offset or (chunked and row and row['state'] != 'cancelled'):
                raise library.LibraryError('Choose the original file to resume.')
            try:
                _reserve(b, user, part, token, total)
            except library.LibraryError as exc:
                raise InvalidSource(str(exc)) from exc
        elif row['total'] != total or row['done'] != offset:
            raise library.LibraryError('Upload position changed. Retry to resume.')
        mode = 'r+b' if offset else 'wb'
        if offset and (not os.path.exists(path) or os.path.getsize(path) < offset):
            raise library.LibraryError('The partial upload is missing. Start a new upload.')
        try:
            with open(path, mode) as f:
                f.seek(offset)
                f.truncate()
                remaining = length
                while remaining:
                    data = stream.read(min(CHUNK, remaining))
                    if not data:
                        raise library.LibraryError('Upload interrupted. Select the same file to resume.')
                    f.write(data)
                    remaining -= len(data)
                    if not chunked and remaining:
                        db.run("UPDATE book_uploads SET done=?,updated=? WHERE book=? AND part=?",
                               (f.tell(), int(time.time()), bid, part))
                f.flush()
                os.fsync(f.fileno())
            end = offset + length
            if end == total:
                with open(path, 'rb') as f:
                    if document:
                        with _office if part == 'word' else contextlib.nullcontext():
                            with mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as data:
                                library.save_source(b, user, part, data)
                    else:
                        library.save_source(b, user, part, f.read())
            db.run('UPDATE book_uploads SET done=?,state=?,updated=? WHERE book=? AND part=?',
                   (end, 'done' if end == total else 'working', int(time.time()), bid, part))
            if end == total:
                with contextlib.suppress(OSError):
                    os.remove(path)
            return {'ok': True, 'done': end}
        except (OSError, library.LibraryError) as exc:
            if isinstance(exc, library.LibraryError) and not remaining:
                with contextlib.suppress(OSError):
                    os.remove(path)
                db.run("UPDATE book_uploads SET state='cancelled',updated=? WHERE book=? AND part=?",
                       (int(time.time()), bid, part))
                raise InvalidSource(str(exc)) from exc
            db.run("UPDATE book_uploads SET state='interrupted',updated=? WHERE book=? AND part=?",
                   (int(time.time()), bid, part))
            raise
