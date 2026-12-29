"""Persistent book work for the single server process. No page contents in monitoring records."""
import json
import logging
import shutil
import threading
import time

import db

_lock = threading.RLock()
_active = {}
_local = threading.local()
_limits = {'workers': (1, 3), 'user_mb': (1, 100000), 'books_per_user': (1, 5000), 'pdf_mb': (1, 500)}
workers = 1
_cpu = None


def settings():
    import library
    return {key: workers if key == 'workers' else library.LIMITS[key] for key in _limits}


def configure(values, persist=True):
    import library
    global workers
    if not isinstance(values, dict) or not values:
        raise ValueError('Choose processing limits.')
    for key, n in values.items():
        if key not in _limits or type(n) is not int or not _limits[key][0] <= n <= _limits[key][1]:
            raise ValueError('Invalid processing limit.')
    with _lock:
        merged = {**settings(), **values}
        if persist:
            db.run('INSERT OR REPLACE INTO processing_settings VALUES (1,?)', (json.dumps(merged),))
        workers = merged.pop('workers')
        library.LIMITS.update(merged)
        if persist:
            _dispatch()


def event(actor, bid, action):
    now = int(time.time())
    db.run('INSERT INTO processing_events(actor,book,action,stamp) VALUES(?,?,?,?)',
           (actor, bid, action, now))
    db.run('DELETE FROM processing_events WHERE id <= (SELECT MAX(id)-2000 FROM processing_events)')


def accessed(b, u, action='Opened private book'):
    if not (b and u and u['admin'] and u['id'] != b['owner'] and b['visibility'] != 'public'):
        return
    # One event per visit window, not one per image or page requested.
    if not db.one('SELECT 1 FROM processing_events WHERE actor=? AND book=? AND action=? AND stamp>? LIMIT 1',
                  (u['id'], b['id'], action, int(time.time()) - 300)):
        event(u['id'], b['id'], action)


def _notify(row, state, stage, **extra):
    import library
    preview = row['kind'] in ('layouts', 'sample')
    setter = library._set_sample if preview else library._set_job
    if state in ('waiting', 'paused'):
        state = 'working' if preview else 'waiting'
    setter(row['book'], state=state, stage=stage, error=stage if state == 'error' else '', **extra)


def recover():
    with _lock:
        saved = db.one('SELECT settings FROM processing_settings WHERE id=1')
        if saved:
            configure(json.loads(saved['settings']), False)
        db.run("UPDATE processing_jobs SET state='waiting',stage='Resuming' WHERE state IN ('working','finishing')")
        db.run("UPDATE processing_jobs SET state='paused',stage='Paused' WHERE state='pausing'")
        db.run("UPDATE book_uploads SET state='interrupted' WHERE state='working'")
        for row in db.rows("SELECT * FROM processing_jobs WHERE state IN ('waiting','paused','cancelling')"):
            b = db.one('SELECT status FROM books WHERE id=?', (row['book'],))
            if not b or (row['kind'] == 'make' and b['status'] == 'ready'):
                if b and json.loads(row['retry_pages']):
                    _finish(row, 'partial', 'Some pages could not be read')
                else:
                    _finish(row, 'done', 'Finished')
            elif row['state'] == 'cancelling':
                _finish(row, 'cancelled', 'Cancelled')
            else:
                _notify(row, row['state'], row['stage'], done=row['done'], total=row['total'])
        _dispatch()


def submit(item):
    kind, bid, *args = item
    now = int(time.time())
    with _lock:
        if db.one("SELECT id FROM processing_jobs WHERE book=? AND state NOT IN ('done','error','cancelled','partial')", (bid,)):
            import library
            raise library.LibraryError('This book already has a task. Wait for it to finish or resume it in Processing Center.')
        def insert(c):
            c.execute("INSERT INTO processing_jobs(book,kind,args,state,stage,updated) VALUES(?,?,?,'waiting','Waiting',?)",
                      (bid, kind, json.dumps(args), now))
            if kind == 'make':
                c.execute("UPDATE books SET status='working',error='',updated=? WHERE id=?", (now, bid))
        db.transaction(insert)
        if kind == 'make':
            _notify({'kind': kind, 'book': bid}, 'waiting', 'Waiting', done=0, total=0)
        _dispatch()


def _waiting():
    # Prefer owners with fewer running jobs, then the owner least recently served.
    return db.rows("""
        WITH served AS (
            SELECT b.owner, MAX(j.started) AS last, SUM(j.state IN ('working','pausing','cancelling')) AS busy
            FROM processing_jobs j JOIN books b ON b.id=j.book GROUP BY b.owner
        )
        SELECT j.* FROM processing_jobs j JOIN books b ON b.id=j.book
        JOIN served s ON s.owner=b.owner WHERE j.state='waiting'
        ORDER BY j.priority DESC,s.busy,s.last,j.id""")


def _dispatch():
    while len(_active) < workers:
        jobs = _waiting()
        if not jobs:
            break
        row = jobs[0]
        jid = row['id']
        db.run("UPDATE processing_jobs SET state='working',priority=0,started=?,updated=? WHERE id=?",
               (time.time_ns(), int(time.time()), jid))
        thread = threading.Thread(target=_run, args=(row,), daemon=True, name=f'book-{jid}')
        _active[jid] = thread
        thread.start()


class _Interrupt(Exception):
    pass


def committing(retry_pages):
    row = getattr(_local, 'job', None)
    if row:
        with _lock:
            checkpoint(row['book'], {})
            row['retry_pages'] = json.dumps(retry_pages)
            db.run("UPDATE processing_jobs SET state='finishing',retry_pages=? WHERE id=?",
                   (row['retry_pages'], row['id']))


def checkpoint(bid, changes):
    row = getattr(_local, 'job', None)
    if not row or row['book'] != bid or changes.get('state') in ('done', 'error'):
        return
    with _lock:
        status = db.one('SELECT state FROM processing_jobs WHERE id=?', (row['id'],))
        if not status or status['state'] in ('pausing', 'cancelling'):
            raise _Interrupt()
        for k in ('stage', 'done', 'total'):
            if k in changes:
                row[k] = changes[k]
        db.run('UPDATE processing_jobs SET stage=?,done=?,total=?,updated=? WHERE id=?',
               (row['stage'], row['done'], row['total'], int(time.time()), row['id']))


def _finish(row, state, stage):
    now = int(time.time())
    db.run("UPDATE processing_jobs SET state=?,stage=?,updated=?,done=CASE WHEN ?='done' THEN total ELSE done END WHERE id=?",
           (state, stage[:400], now, state, row['id']))
    if state in ('error', 'cancelled') and row['kind'] == 'make':
        db.run("UPDATE books SET status='error',error=?,updated=? WHERE id=? AND status='working'",
               (stage[:400], now, row['book']))
    if state not in ('done', 'partial'):
        _notify(row, 'paused' if state == 'paused' else 'error', stage)


def _run(row):
    import library
    _local.job = row
    state, stage = 'done', 'Ready'
    try:
        library._execute(row['kind'], row['book'], *json.loads(row['args']))
        missed = json.loads(row['retry_pages'])
        if missed:
            stage = 'Unread source pages: ' + ', '.join(map(str, missed))
            state = 'partial'
    except _Interrupt:
        state = 'interrupted'
    except Exception as exc:
        state = 'error'
        stage = str(exc) if isinstance(exc, (library.LibraryError, library.ocr.OcrError)) else f'Processing failed ({type(exc).__name__}).'
        logging.exception('Book task %s failed', row['id'])
    finally:
        _local.job = None
        with _lock:
            del _active[row['id']]
            if state == 'interrupted':
                status = db.one('SELECT state FROM processing_jobs WHERE id=?', (row['id'],))
                state, stage = ('paused', 'Paused by admin') if status and status['state'] == 'pausing' else ('cancelled', 'Cancelled')
            _finish(row, state, stage)
            _dispatch()


def control(jid, action):
    # Page selection takes the PDF lock. Never hold the queue lock while waiting for PDFium.
    if action == 'retry':
        import library
        partial = db.one("SELECT * FROM processing_jobs WHERE id=? AND state='partial'", (jid,))
        if partial:
            bid = partial['book']
            if db.one('SELECT id FROM processing_jobs WHERE book=? AND id>?', (bid, jid)):
                raise ValueError('This book has a newer task.')
            library.start_pages(library.get(bid), json.loads(partial['retry_pages']))
            return bid
    with _lock:
        row = db.one('SELECT * FROM processing_jobs WHERE id=?', (jid,))
        if not row:
            raise ValueError('Task not found.')
        bid, state = row['book'], row['state']
        if action == 'priority' and state == 'waiting':
            db.run('UPDATE processing_jobs SET priority=? WHERE id=?', (time.time_ns(), jid))
        elif action in ('pause', 'cancel') and state in ('waiting', 'working', 'paused'):
            if state == 'working':
                if row['kind'] == 'pdf':
                    raise ValueError('The PDF replacement is in progress. Wait for it to finish.')
                db.run('UPDATE processing_jobs SET state=? WHERE id=?', ('pausing' if action == 'pause' else 'cancelling', jid))
            elif action == 'cancel':
                _finish(row, 'cancelled', 'Cancelled by admin')
            else:
                _finish(row, 'paused', 'Paused by admin')
        elif (action == 'resume' and state == 'paused') or (action == 'retry' and state == 'error' and row['kind'] != 'pdf'):
            if db.one('SELECT id FROM processing_jobs WHERE book=? AND id>?', (bid, jid)):
                raise ValueError('This book has a newer task.')
            db.run("UPDATE processing_jobs SET state='waiting',stage='Waiting',updated=? WHERE id=?", (int(time.time()), jid))
            if row['kind'] == 'make':
                db.run("UPDATE books SET status='working',error='' WHERE id=?", (bid,))
            _notify(row, 'waiting', 'Waiting')
        else:
            raise ValueError('The task has changed. Refresh and try again.')
        _dispatch()
        return bid


def metrics():
    global _cpu
    disk = shutil.disk_usage(db.DATA)
    result = dict(total=disk.total, free=disk.free, cpu=None, memory=None)
    try:
        with open('/proc/stat', encoding='ascii') as f:
            ticks = list(map(int, f.readline().split()[1:9]))
        sample = sum(ticks), ticks[3] + ticks[4]
        if _cpu and sample[0] > _cpu[0]:
            result['cpu'] = round(100 * (1 - (sample[1] - _cpu[1]) / (sample[0] - _cpu[0])))
        _cpu = sample
        with open('/proc/meminfo', encoding='ascii') as f:
            mem = {line.split(':')[0]: int(line.split()[1]) for line in f}
        result['memory'] = round(100 * (1 - mem['MemAvailable'] / mem['MemTotal']))
    except (OSError, KeyError, ValueError):
        try:
            import psutil
            result.update(cpu=psutil.cpu_percent(), memory=psutil.virtual_memory().percent)
        except ImportError:
            pass
    return result


def dashboard(owner):
    import prepare
    now = int(time.time())
    jobs = prepare.dashboard(history=True)
    with _lock:
        positions = {j['id']: i for i, j in enumerate(_waiting(), 1)}
        builds = db.rows("""SELECT j.*,NOT EXISTS(SELECT 1 FROM processing_jobs n
            WHERE n.book=j.book AND n.id>j.id) AS latest FROM processing_jobs j
            WHERE j.state NOT IN ('done','cancelled','error','partial') OR j.id IN
            (SELECT id FROM processing_jobs ORDER BY updated DESC,id DESC LIMIT 100)""")
    uploads = db.rows("""SELECT * FROM book_uploads WHERE state NOT IN ('done','cancelled')
        OR rowid IN (SELECT rowid FROM book_uploads ORDER BY updated DESC LIMIT 100)""")
    for row in builds + uploads:
        build = 'kind' in row
        start = row['started'] / 1e9 if build else row['started']
        state, done, total = row['state'], row['done'], row['total']
        if not build and state == 'working' and now - row['updated'] > 120:
            state = 'interrupted'
        seconds = round(max(0, now-start) * (total-done)/done) if done and total >= done and start and state == 'working' else None
        jobs.append(dict(id=row['book'], lane=row.get('kind', 'upload'), task=row.get('id'),
                         part=row.get('part'), position=positions.get(row.get('id')), state=state,
                         done=done, total=total, seconds=seconds, updated=row['updated'],
                         stage=row.get('stage', row.get('part')), latest=row.get('latest')))
    # Fetch metadata in batches, never book pages, text or raw uploads.
    metadata = {}
    ids = list({j['id'] for j in jobs})
    for start in range(0, len(ids), 400):
        chunk = ids[start:start + 400]
        placeholders = ','.join('?' for _ in chunk)
        for b in db.rows(f'''SELECT b.id,b.title,b.owner,b.visibility,u.name FROM books b
                            LEFT JOIN users u ON u.id=b.owner WHERE b.id IN ({placeholders})''', chunk):
            metadata[b['id']] = b
    result = []
    for j in jobs:
        b = metadata.get(j['id'])
        if j['state'] in ('partial', 'error') and j.get('latest') == 0:
            j['state'] = 'superseded'
        if not b:
            continue
        uid = b['owner']
        j.update(owner=uid, user=b['name'] or 'Unknown', title=b['title'], visibility=b['visibility'])
        if not owner and b['visibility'] != 'public' and j['lane'] in ('translation', 'voice', 'make', 'layouts', 'pages', 'sample', 'pdf'):
            j['stage'] = 'Private book'
        result.append(j)
    events = db.rows("""SELECT e.stamp,e.action,e.book,u.name FROM processing_events e
                        LEFT JOIN users u ON u.id=e.actor ORDER BY e.id DESC LIMIT 100""") if owner else []
    return dict(jobs=result, events=events, metrics=metrics(), limits=settings(), ranges=_limits)


def action(user, data, owner):
    import book_uploads
    import library
    import prepare
    if not isinstance(data, dict):
        raise ValueError('Invalid action.')
    op, bid, lane = data.get('action'), data.get('id'), data.get('lane')
    if op == 'settings' and owner:
        configure(data.get('settings'))
        event(user['id'], None, 'Updated processing limits')
        return
    b = library.get(bid) if isinstance(bid, str) else None
    if not b or op not in ('resume', 'retry', 'priority', 'pause', 'cancel'):
        raise ValueError('Unknown task or action.')
    if lane == 'upload' and isinstance(data.get('part'), str):
        book_uploads.control(bid, data['part'], op)
    elif lane in ('voice', 'translation'):
        if op in ('pause', 'cancel'):
            prepare.stop(bid, cancel=op == 'cancel')
        elif op == 'priority':
            prepare.prioritize(bid)
        else:
            prepare.continue_job(b, compact=True)
    else:
        jid = data.get('task')
        if type(jid) is not int or not db.one('SELECT id FROM processing_jobs WHERE id=? AND book=?', (jid, bid)):
            raise ValueError('Unknown task.')
        control(jid, op)
    event(user['id'], bid, op.capitalize())
