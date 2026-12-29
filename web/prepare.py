"""A whole book got ready for its readers on the server (an admin, in the steps of the book:
"Translations & voices"): every sentence and every word translated into the languages chosen, and
every sentence and every word read aloud by up to three voices. All is kept on the server, so a
reader gets it at once (no waiting for the translator or for Microsoft's voices), and a device that
keeps the book (js/keep.js) downloads it quickly.

What a reader's browser asks for is made here exactly as it asks for it (the same texts, so the same
keys): the texts of the pages as js/pagetext.js gives them, a sentence as the reader says it
(js/main.js sayable), its pieces of one language each (js/speech.js pieces), a word in its sentence as
the Translation tab's Prepare sends it (js/translation.js wordEntries). tests/test_prepare.py checks this.

One translation and one voice job can run together, on different books. A stopped book continues when
started again (what was made is kept: it is not made twice). The server restarted: it goes on by itself.
Microsoft's voices said "too many" (HTTP 429): those sounds are not counted as failed; the job waits
(10, 20, 40, then 60 minutes, the time left shown), goes on one sound at a time, and asks for them
again. Refused for about 4 hours with no sound made: it stops with an error (Go on, later).

    start(b, choice)   status(b)   stop(bid)   forget(b)   resume()
"""
import asyncio
import json
import math
import os
import re
import shutil
import threading
import time
import unicodedata

import library
import translate
import tts

MAX_VOICES = 3                 # voices of each language
WORD_BATCH = 400               # word translations asked for in one go (the translator gets 80 at a time)
SAY_AT_ONCE = 3                # sounds made at the same time (the readers' own requests come first)
BUSY_WAITS = (600, 1200, 2400, 3600)  # seconds waited when Microsoft says "too many", one after the other
BUSY_GIVE_UP = 6               # waits in a row with no sound made in between (about 4 hours): it stops
SLOW_GAP = 1.0                 # seconds between sounds once Microsoft said "too many"
SOUND_KB = {'sentence': 22, 'word': 6, 'translation': 22}  # about, for the estimate
SECONDS_EACH = 1.3             # about, for one sound (Microsoft takes a second or two)

# ---------------------------------------------------------------- The texts, as the reader's browser makes them

JS_SPACE = '\t\n\v\f\r                  　﻿'
SPACES = re.compile('[' + JS_SPACE + ']+')
# (js/pagetext.js CJK_EDGE: Chinese, Japanese, Korean characters and their punctuation)
CJK_EDGE = re.compile('[぀-ヿ㐀-䶿一-鿿豈-﫿가-힯'
                      '（《〈「『【。，、；：！？）》〉」』】]')
HAN = re.compile('[㐀-䶿一-鿿豈-﫿]')  # (js/speech.js HAN)
# \p{Script=Latin} (js/speech.js LATIN), as JavaScript has it
LATIN_RANGES = ((0x41, 0x5a), (0x61, 0x7a), (0xaa, 0xaa), (0xba, 0xba), (0xc0, 0xd6), (0xd8, 0xf6), (0xf8, 0x2b8), (0x2e0, 0x2e4),
                (0x1d00, 0x1d25), (0x1d2c, 0x1d5c), (0x1d62, 0x1d65), (0x1d6b, 0x1d77), (0x1d79, 0x1dbe), (0x1e00, 0x1eff), (0x2071, 0x2071),
                (0x207f, 0x207f), (0x2090, 0x209c), (0x212a, 0x212b), (0x2132, 0x2132), (0x214e, 0x214e), (0x2160, 0x2188), (0x2c60, 0x2c7f),
                (0xa722, 0xa787), (0xa78b, 0xa7cd), (0xa7d0, 0xa7d1), (0xa7d3, 0xa7d3), (0xa7d5, 0xa7dc), (0xa7f2, 0xa7ff), (0xab30, 0xab5a),
                (0xab5c, 0xab64), (0xab66, 0xab69), (0xfb00, 0xfb06), (0xff21, 0xff3a), (0xff41, 0xff5a), (0x10780, 0x10785),
                (0x10787, 0x107b0), (0x107b2, 0x107ba), (0x1df00, 0x1df1e), (0x1df25, 0x1df2a))
TONE_MARKS = re.compile('[āáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜńňḿ]', re.I)
ENDS = re.compile('[.!?;:…。！？；：]["\'”’)\\]）」』》]*\\Z')


def _trim(s):
    return s.strip(JS_SPACE)


def _latin(ch):
    c = ord(ch)
    return any(a <= c <= b for a, b in LATIN_RANGES)


def _letter_or_number(ch):
    return unicodedata.category(ch)[0] in 'LN'


def _units(s):
    """Its length as JavaScript counts (UTF-16)."""
    return len(s.encode('utf-16-le')) // 2


def speakable(t):
    """js/pagetext.js speakable: a word as the voice is given it."""
    if TONE_MARKS.search(t) or re.search('[a-z][̀-ͯ]', unicodedata.normalize('NFD', t), re.I):
        return ''
    t = re.sub('[•·■●▪►]', '', t)
    t = re.sub(r'^[0-9]{1,2}(?=[a-z]{2})(?!(?:st|nd|rd|th|am|pm)\b)', '', t, count=1, flags=re.ASCII)
    t = re.sub(r'^p\.([0-9])', r'page \1', t, count=1, flags=re.I)
    t = re.sub(r'^pp\.([0-9])', r'pages \1', t, count=1, flags=re.I)
    t = re.sub('[—–]', ', ', t)
    t = re.sub(r'^=\Z', 'equals', t)
    t = re.sub(r'^[+/]\Z', '', t)
    return _trim(t)


class Page:
    """One page's words (js/pagetext.js PageText)."""

    def __init__(self, doc):
        self.words = [w for w in doc.get('words') or []]
        self.sent = doc.get('sent') or []
        self.clause = doc.get('clause') or []
        self.blocks = doc.get('blocks') or []

    def t(self, k):
        w = self.words[k]
        return str(w[4]) if len(w) > 4 else ''

    def space(self, k):
        w = self.words[k]
        return len(w) > 6 and bool(w[6])

    def joined(self, k):
        if k + 1 >= len(self.words):
            return False
        here, there = self.t(k), self.t(k + 1)
        return bool(here) and bool(there) and bool(CJK_EDGE.match(here[-1])) and bool(CJK_EDGE.match(there[0]))

    def text(self, a, b):
        s = ''
        for k in range(a, b):
            s += self.t(k) + (' ' if self.space(k) and k < b - 1 and not self.joined(k) else '')
        return _trim(s)

    def speech(self, a, b):
        text = ''
        for k in range(a, b):
            spoken = speakable(self.t(k))
            text += spoken
            if self.space(k) and spoken and not self.joined(k):
                text += ' '
        return _trim(SPACES.sub(' ', text))

    def sayable(self, a, b, sentence=True):
        """js/main.js sayable: a sentence ends with a stop (a Chinese one after Chinese)."""
        text = self.speech(a, b)
        if not text or not sentence or ENDS.search(text):
            return text
        return text + ('。' if re.search('[㐀-鿿]\\Z', text) else '.')

    def paragraphs(self):
        """The sentences of each paragraph (js/translation.js selectedParagraphs, every sentence)."""
        out = []
        for sa, sb in self.blocks:
            part = [self.text(*self.sent[i]) for i in range(sa, sb) if 0 <= i < len(self.sent)]
            if part:
                out.append(part)
        return out

    def clauses(self):
        """The clauses of each sentence (js/translation.js selectedClauses)."""
        w2s = {}
        for i, (a, b) in enumerate(self.sent):
            for w in range(a, b):
                w2s[w] = i
        groups = {i: [] for i in range(len(self.sent))}
        for a, b in self.clause:
            if w2s.get(a) in groups:
                groups[w2s[a]].append(self.text(a, b))
        return [g for g in groups.values() if g]

    def word_entries(self):
        """Every word in its sentence (js/translation.js wordEntries): {word, context, contextOffset}."""
        entries = []
        for a, b in self.sent:
            context = self.text(a, b)
            for i in range(a, b):
                raw = self.t(i)
                start = 0
                while start < len(raw) and not _letter_or_number(raw[start]):
                    start += 1
                end = len(raw)
                while end > start and not _letter_or_number(raw[end - 1]):
                    end -= 1
                word = raw[start:end]
                if not word:
                    continue
                offset = sum(_units(self.t(k)) + (1 if self.space(k) and k < b - 1 else 0) for k in range(a, i))
                entries.append({'word': word, 'context': context, 'contextOffset': offset + _units(raw[:start])})
        return entries


def pieces(text):
    """js/speech.js pieces: the text in pieces of one language each ({lang, text}), as the website's voice is asked for it."""
    def language_of(ch):
        return 'zh' if HAN.match(ch) else 'en' if _latin(ch) else None
    runs = []
    chars = list(text)
    for i, ch in enumerate(chars):
        lang = language_of(ch) or (runs[-1]['lang'] if runs else None)
        j = i + 1
        while not lang and j < len(chars):
            lang = language_of(chars[j])
            j += 1
        lang = lang or 'en'
        if runs and runs[-1]['lang'] == lang:
            runs[-1]['text'] += ch
        else:
            runs.append({'lang': lang, 'text': ch})
    out = []
    for i, p in enumerate(runs):
        letters = ''.join(c for c in p['text'] if unicodedata.category(c)[0] == 'L')
        if (p['lang'] == 'en' and ((i > 0 and runs[i - 1]['lang'] == 'zh') or (i + 1 < len(runs) and runs[i + 1]['lang'] == 'zh'))
                and re.fullmatch('[A-Z]{1,4}', letters)):
            p = {**p, 'lang': 'zh'}
        if out and out[-1]['lang'] == p['lang']:
            out[-1]['text'] += p['text']
        else:
            out.append(dict(p))
    return [p for p in out if _trim(p['text'])]


# ---------------------------------------------------------------- What a book has to get ready

_plans = {}  # book id -> (its version, its plan)


def _version(b):
    edits = library.folder(b['id'], 'edits')
    try:
        changed = max((os.path.getmtime(os.path.join(edits, f)) for f in os.listdir(edits)), default=0)
    except OSError:
        changed = 0
    return f"{b['updated']}-{changed}"


def plan(b):
    """The pages of a book with their texts: [{path, paragraphs, clauses, words (in context)}], and the
    sentences and words read aloud (each different text once)."""
    v = _version(b)
    kept = _plans.get(b['id'])
    if kept and kept[0] == v:
        return kept[1]
    pages, sentences, words, chinese = [], {}, {}, False
    for p in library._pages(b):
        doc = library.text_doc(b['id'], p['n'])
        if not doc or not doc.get('words'):
            continue
        page = Page(doc)
        pages.append({'path': f"p{p['n']}", 'paragraphs': page.paragraphs(), 'clauses': page.clauses(), 'words': page.word_entries()})
        for a, b_ in page.sent:
            text = page.sayable(a, b_)
            if text:
                sentences[text] = True
        for k in range(len(page.words)):
            text = page.sayable(k, k + 1, sentence=False)
            if text:
                words[text] = True
        chinese = chinese or any(HAN.search(page.t(k)) for k in range(len(page.words)))
    out = {'pages': pages, 'sentences': list(sentences), 'words': list(words), 'chinese': chinese}
    _plans[b['id']] = (v, out)
    return out


def _alone(pages):
    """Each different word on its own, once (a breakdown asks for it so: js/translation.js preparationPlan)."""
    seen, out = set(), []
    for page in pages:
        for e in page['words']:
            if e['word'].lower() not in seen:
                seen.add(e['word'].lower())
                out.append({'word': e['word'], 'context': '', 'contextOffset': None})
    return out


def counts(b, p=None):
    """How much a book has: its pages, sentences, words."""
    p = p or plan(b)
    return {'pages': len(p['pages']), 'sentences': len(p['sentences']), 'words': len(p['words']),
            'chinese': p['chinese'], 'translations': sum(len(s) for page in p['pages'] for s in page['paragraphs'])}


# ---------------------------------------------------------------- The job

_lock = threading.Lock()
_queue = []          # book ids waiting
_current = {}        # lane -> active book id
_paused = set()
_stop = set()        # books asked to stop
_next = {}           # book id -> its new state, chosen again while it was being made
_live = {}           # book id -> its state, while it is being made (or waits)
_workers = {}
_cancel = set()
_recent = {}
_served = {}


def _remember(bid, state):
    if state.get('state') in ('done', 'cancelled'):
        _recent[bid] = state.get('updated', 0)
        if len(_recent) > 100:
            del _recent[min(_recent, key=_recent.get)]



def _lane(state):
    if state.get('lane'):
        return state['lane']
    translations = [s for s in state['steps'] if s['key'].startswith('tr:')]
    if any(s['done'] < s['total'] or s['failed'] for s in translations):
        return 'translation'
    return 'voice' if len(state['steps']) > len(translations) else 'translation'


def _waiting(lane):
    waiting = [bid for bid in _queue if _lane(_live[bid]) == lane]
    return sorted(waiting, key=lambda k: (not _live[k].get('priority'),
        _served.get((lane, _live[k].get('owner')), 0) if not _live[k].get('priority') else 0))


def _enqueue(bid, state):
    _paused.discard(bid)
    _recent.pop(bid, None)
    state.update(owner=(library.get(bid) or {}).get('owner'), priority=False)
    state.update(state='waiting', lane=_lane(state), queuedAt=time.time_ns(), stage='Waiting to start…')
    _save(bid, state)
    if bid in _queue:
        _queue.remove(bid)
    _queue.append(bid)


def prioritize(bid):
    with _lock:
        if bid not in _queue:
            raise ValueError('Only waiting books can be moved.')
        state = _load(bid)
        state['priority'] = True
        state['queuedAt'] = min(_live[k]['queuedAt'] for k in _queue) - 1
        _save(bid, state)
        _queue.remove(bid)
        _queue.insert(0, bid)


def _language(b):
    """The language of the book's pages ('en', 'zh-Hans' …)."""
    try:
        return b['lang'] or 'en'
    except (KeyError, IndexError):
        return 'en'


def _state_path(bid):
    return library.folder(bid, 'prepared.json')


def _keys_path(bid):
    return library.folder(bid, 'prepared-voices.txt')


def _load(bid):
    snapshot = _live.get(bid)
    if snapshot is not None:
        return json.loads(json.dumps(snapshot))
    for _ in range(5):
        try:
            with open(_state_path(bid), encoding='utf-8') as f:
                return json.load(f)
        except FileNotFoundError:
            return {}
        except (OSError, ValueError):  # (being written just now)
            time.sleep(0.05)
    return {}


def _save(bid, state, live=True):
    """Kept in memory while the book is being made (read from there), and on the disk (for a restart)."""
    state['updated'] = int(time.time())
    if live:
        _live[bid] = json.loads(json.dumps(state))
    else:
        _live.pop(bid, None)
    path = _state_path(bid)
    for _ in range(20):  # (Windows: not replaced while it is being read)
        try:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path + '.tmp', 'w', encoding='utf-8') as f:
                json.dump(state, f, ensure_ascii=False)
            os.replace(path + '.tmp', path)
            return
        except PermissionError:
            time.sleep(0.05)
        except OSError:
            return


def clean_choice(b, raw):
    """What the admin chose: {langs: [codes], voices: {en: [ids], zh: [ids]}, sentences, words, readTranslations}."""
    raw = raw if isinstance(raw, dict) else {}
    src = translate.source(_language(b))
    langs = [str(c) for c in raw.get('langs') or [] if str(c) in translate.CODES and str(c) != src]
    langs = list(dict.fromkeys(langs))[:len(translate.CODES)]
    voices = {}
    for lang in ('en', 'zh'):
        chosen = (raw.get('voices') or {}).get(lang) if isinstance(raw.get('voices'), dict) else None
        ok = []
        for v in chosen if isinstance(chosen, list) else []:
            v = str(v)
            if tts.VOICE_RE.fullmatch(v) and tts.speaks_language('-'.join(v.split('-')[:2]), lang) and v not in ok:
                ok.append(v)
        if ok:
            voices[lang] = ok[:MAX_VOICES]
    choice = {'langs': langs, 'voices': voices, 'sentences': bool(raw.get('sentences', True)), 'words': bool(raw.get('words', True)),
              'readTranslations': bool(raw.get('readTranslations', False))}
    if not (choice['sentences'] or choice['words']):
        raise ValueError('Choose sentences, words, or both.')
    if not langs and not voices:
        raise ValueError('Choose at least one language or one voice.')
    return choice


def _voice_sets(choice):
    """The voices of each round: round i reads English with the i-th English voice, Chinese with the i-th Chinese one."""
    en, zh = choice['voices'].get('en') or [], choice['voices'].get('zh') or []
    n = max(len(en), len(zh))
    return [{**({'en': en[min(i, len(en) - 1)]} if en else {}), **({'zh': zh[min(i, len(zh) - 1)]} if zh else {})} for i in range(n)]


def _steps(b, choice, p):
    c = counts(b, p)
    names = {code: name for code, name, *_ in translate.LANGUAGES}
    steps = []
    for lang in choice['langs']:
        total = (sum(1 for page in p['pages'] for para in page['paragraphs'] + page['clauses'] for s in para if s.strip())
                 if choice['sentences'] else 0)
        total += (sum(len(page['words']) for page in p['pages']) + len(_alone(p['pages'])) if choice['words'] else 0)
        steps.append({'key': f'tr:{lang}', 'name': f'Translation into {names.get(lang, lang)}', 'total': total,
                      'seconds': c['translations'] * 3600 / 4000, 'done': 0, 'failed': 0})
    for i, voices in enumerate(_voice_sets(choice)):
        n = (c['sentences'] if choice['sentences'] else 0) + (c['words'] if choice['words'] else 0)
        label = ' + '.join(v.split('-')[-1].replace('Neural', '') for v in voices.values())
        steps.append({'key': f'voice:{i}', 'name': f'Voice {i + 1}: {label}', 'total': n, 'done': 0, 'failed': 0, 'voices': voices})
    if choice['readTranslations'] and choice['sentences']:
        for lang in choice['langs']:
            steps.append({'key': f'trvoice:{lang}', 'name': f'{names.get(lang, lang)} read aloud', 'total': c['translations'], 'done': 0, 'failed': 0})
    return steps


def estimate(b, choice, p=None):
    """About how many sounds, megabytes and hours a choice takes."""
    c = counts(b, p)
    rounds = len(_voice_sets(choice))
    sounds = rounds * ((c['sentences'] if choice['sentences'] else 0) + (c['words'] if choice['words'] else 0))
    mb = rounds * ((c['sentences'] * SOUND_KB['sentence'] if choice['sentences'] else 0) + (c['words'] * SOUND_KB['word'] if choice['words'] else 0))
    if choice['readTranslations'] and choice['sentences']:
        sounds += len(choice['langs']) * c['translations']
        mb += len(choice['langs']) * c['translations'] * SOUND_KB['translation']
    hours = sounds * SECONDS_EACH / SAY_AT_ONCE / 3600 + len(choice['langs']) * c['translations'] / 4000
    return {'sounds': sounds, 'mb': round(mb / 1024), 'hours': round(hours, 1)}


def start(b, raw):
    """Get the book ready (queued after the one being made)."""
    choice = clean_choice(b, raw)
    p = plan(b)
    state = {'state': 'waiting', 'choice': choice, 'steps': _steps(b, choice, p), 'stage': 'Waiting to start…',
             'version': _version(b), 'source': _language(b),
             'started': int(time.time()), 'error': ''}
    with _lock:
        bid = b['id']
        previous = _next.get(bid) or _load(bid)
        same = all(previous.get(k) == state[k] for k in ('choice', 'version', 'source'))
        if same and previous.get('state') in ('working', 'waiting', 'stopped', 'error'):
            state['steps'] = previous['steps']
        if same and (bid in _queue or bid in _next or (bid in _current.values() and bid not in _stop)):
            pass  # Another tab already started this job.
        elif bid in _current.values():
            _stop.add(b['id'])
            _next[b['id']] = state
        else:
            _stop.discard(b['id'])
            if same and previous.get('state') == 'stopped':
                state['lane'] = _lane(previous)
            _enqueue(bid, state)
        _wake()
    return status(b)


def stop(bid, cancel=False):
    with _lock:
        _next.pop(bid, None)
        if cancel and bid in _current.values():
            _cancel.add(bid)
        if cancel and (bid in _queue or bid in _paused):
            if bid in _queue:
                _queue.remove(bid)
            _paused.discard(bid)
            state = _load(bid)
            state.update(state='cancelled', stage='Cancelled. Saved work kept.')
            _save(bid, state, live=False)
            _remember(bid, state)
            return
        if bid in _queue:
            _queue.remove(bid)
            state = _load(bid)
            if state:
                state.update(state='stopped', stage='Paused. Resume to continue.')
                _paused.add(bid)
                _save(bid, state, live=False)
        if bid in _current.values():
            _stop.add(bid)


def kept_voices(bid):
    """The sounds kept for this book: how many, and their megabytes."""
    n = size = 0
    try:
        with open(_keys_path(bid), encoding='utf-8') as f:
            keys = set(f.read().split())
    except OSError:
        keys = set()
    for key in keys:
        try:
            size += os.path.getsize(tts.say_path(key, True))
            n += 1
        except OSError:
            pass
    return {'files': n, 'mb': round(size / 2 ** 20, 1)}


def forget(b):
    """Remove the book's sounds from the server (its translations stay: they are small, and shared)."""
    stop(b['id'])
    with _lock:
        _recent.pop(b['id'], None)
        _paused.discard(b['id'])
    try:
        with open(_keys_path(b['id']), encoding='utf-8') as f:
            keys = set(f.read().split())
    except OSError:
        keys = set()
    for key in keys:
        try:
            os.remove(tts.say_path(key, True))
        except OSError:
            pass
    _live.pop(b['id'], None)
    for path in (_keys_path(b['id']), _state_path(b['id'])):
        try:
            os.remove(path)
        except OSError:
            pass


def dashboard(history=False, redact=False):
    """Compact snapshots only. Polling the queue must not rescan every book's audio."""
    with _lock:
        jobs = [(bid, 'pausing' if bid in _stop else 'working', 0) for bid in _current.values()]
        for lane in ('translation', 'voice'):
            jobs.extend((bid, 'waiting', i) for i, bid in enumerate(_waiting(lane), 1))
        jobs.extend((bid, 'paused', 0) for bid in sorted(_paused))
        if history:
            jobs.extend((bid, 'done', 0) for bid in _recent if bid not in _current.values() and bid not in _queue)
        snapshots = [(bid, mode, pos, _load(bid)) for bid, mode, pos in jobs]
    rows = []
    for bid, mode, pos, state in snapshots:
        b = library.get(bid)
        if not b or not state.get('choice'):
            continue
        steps = state['steps']
        total = sum(s['total'] for s in steps)
        done = sum(s['done'] for s in steps)
        left = sum(max(0, s['total'] - s['done']) *
                   (s.get('seconds', s['total'] * 0.9) / max(1, s['total'])
                    if s['key'].startswith('tr:') else SECONDS_EACH / SAY_AT_ONCE)
                   for s in steps)
        if mode == 'done':
            mode = 'error' if any(s.get('failed') for s in steps) else state['state']
        stage = state.get('error') or state.get('stage', '')
        if redact and b.get('visibility') != 'public':
            stage = 'Private book'
        rows.append(dict(updated=state.get('updated'), owner=b.get('owner'), id=bid, title=b['title'], lane=_lane(state), position=pos,
                         state='error' if state['state'] == 'error' else mode,
                         stage=stage, done=done, total=total, seconds=round(left)))
    return rows


def continue_job(b, compact=False):
    with _lock:
        state = _load(b['id'])
        if state.get('state') == 'done' and any(s.get('failed') for s in state.get('steps', [])):
            state.update(state='error', lane='translation' if any(
                s.get('failed') and s['key'].startswith('tr:') for s in state['steps']) else 'voice')
        if state.get('state') not in ('stopped', 'error'):
            raise ValueError('This book is no longer paused. Refresh the queue.')
        if b['id'] in _current.values():
            raise ValueError('The book is still pausing. Try again in a moment.')
        state.update(error='', started=int(time.time()))
        _enqueue(b['id'], state)
        _wake()
    return None if compact else status(b)


def status(b):
    bid = b['id']
    with _lock:
        state = dict(_next[bid]) if bid in _next else _load(bid)
        running = bid in _current.values() or bid in _queue
        if bid in _queue:
            lane = _lane(state)
            ahead = _waiting(lane).index(bid) + int(lane in _current)
            state.update(state='waiting', ahead=ahead, stage=(
                f'Waiting for {ahead} other book{"s" if ahead != 1 else ""} in the {lane} queue. This book will continue automatically.'
                if ahead else 'Checking saved translations and sounds…'))
    if state.get('state') in ('working', 'waiting') and not running:
        state.update(state='stopped', stage='Stopped (the server was restarted). Press Start to go on.')
    p = plan(b)
    try:
        free = shutil.disk_usage(tts.REC_DIR if os.path.isdir(tts.REC_DIR) else library.BOOKS).free
    except OSError:
        free = 0
    return {**state, 'counts': counts(b, p), 'kept': kept_voices(b['id']), 'freeMb': round(free / 2 ** 20),
            'estimate': estimate(b, state['choice'], p) if state.get('choice') else None, 'maxVoices': MAX_VOICES,
            'rates': {'sentenceKb': SOUND_KB['sentence'], 'wordKb': SOUND_KB['word'], 'translationKb': SOUND_KB['translation'],
                      'secondsEach': SECONDS_EACH, 'atOnce': SAY_AT_ONCE}}


def resume():
    """At the start of the server: the books that were being got ready go on."""
    try:
        names = os.listdir(library.BOOKS)
    except OSError:
        return
    with _lock:
        for bid in names:
            if bid in _current.values() or bid in _queue:
                continue
            state = _load(bid)
            if not state.get('choice') or not library.get(bid):
                continue
            _remember(bid, state)
            if state['state'] in ('working', 'waiting'):
                state.setdefault('owner', library.get(bid).get('owner'))
                state.setdefault('queuedAt', state.get('started', 0) * 10**9)
                state['lane'] = _lane(state)
                _live[bid] = state
                _queue.append(bid)
            elif state['state'] in ('stopped', 'error'):
                _paused.add(bid)
        _queue.sort(key=lambda k: (_live[k]['state'] != 'working', _live[k]['queuedAt']))
        _wake()


def _wake():
    for lane in ('translation', 'voice'):
        if lane not in _workers and _waiting(lane):
            thread = threading.Thread(target=_work, args=(lane,), name='prepare-' + lane, daemon=True)
            _workers[lane] = thread
            thread.start()


def _work(lane):
    while True:
        with _lock:
            waiting = _waiting(lane)
            if not waiting:
                del _workers[lane]
                return
            bid = _current[lane] = waiting[0]
            _queue.remove(bid)
            state = _load(bid)
            _served[lane, state.get('owner')] = time.monotonic()
        try:
            b = library.get(bid)
            if b and state.get('choice'):
                _run(b, state, lane)
            else:
                state = {}
        except Exception as e:
            state.update(state='error', error=str(e) if isinstance(e, RuntimeError) else f'{type(e).__name__}: {e}',
                         stage='It stopped because of an error.')
            _save(bid, state, live=False)
        finally:
            with _lock:
                if state.get('state') == 'waiting' and bid in _stop:
                    state.update(state='stopped', stage='Paused. Resume to continue.')
                    _save(bid, state, live=False)
                if bid in _cancel:
                    _cancel.discard(bid)
                    if state.get('state') in ('stopped', 'error'):
                        state.update(state='cancelled', stage='Cancelled. Saved work kept.')
                        _save(bid, state, live=False)
                _remember(bid, state)
                _stop.discard(bid)
                del _current[lane]
                _live.pop(bid, None)
                if bid in _next:
                    _enqueue(bid, _next.pop(bid))
                elif state.get('state') == 'waiting':
                    _enqueue(bid, state)
                elif state.get('state') in ('stopped', 'error'):
                    _paused.add(bid)
                _wake()


class _Stopped(Exception):
    pass


def _run(b, state, lane):
    bid = b['id']
    p = plan(b)
    choice = state['choice']
    version = _version(b)
    fresh = _steps(b, choice, p)
    if state.get('version') != version or state.get('source') != _language(b):
        state['steps'] = [dict(step) for step in fresh]
        if lane == 'voice' and choice['langs']:
            state.update(state='waiting', lane='translation')
            return
    state.update(state='working', version=version, source=_language(b), error='', stage='Checking saved work…')
    _save(bid, state)
    last = [0.0]

    def progress(force=False):
        if bid in _stop:
            raise _Stopped()
        if force or time.time() - last[0] > 2:
            last[0] = time.time()
            _save(bid, state)

    try:
        for index, step in enumerate(fresh):
            kind, _, what = step['key'].partition(':')
            if kind == 'tr' and lane == 'voice':
                continue
            if kind != 'tr' and lane == 'translation':
                state.update(state='waiting', lane='voice')
                return
            saved = state['steps'][index]
            if kind == 'tr' and saved['done'] == step['total'] and not saved['failed']:
                continue
            # Count from actual cache entries, keeping the last checkpoint visible
            # during the scan. Never add cached results to the old counter.
            def recount(force=False):
                if step['done'] >= saved['done'] or step['failed']:
                    state['steps'][index] = step
                progress(force)

            if kind == 'tr':
                _translations(b, p, what, choice, step, state, recount)
            elif kind == 'voice':
                _voices(b, p, step['voices'], choice, step, state, recount)
            elif kind == 'trvoice':
                _translation_voices(b, p, what, step, state, recount)
            state['steps'][index] = step
            progress(True)
    except _Stopped:
        state.update(state='stopped', stage='Stopped. Press Start to go on where it stopped.')
        _save(bid, state, live=False)
        return
    failed = sum(s['failed'] for s in state['steps'])
    state.update(state='done', finished=int(time.time()),
                 stage='Ready: everything is on the server.' if not failed
                 else f'Ready, but {failed:,} could not be made. Press Start again to try them again.')
    _save(bid, state, live=False)


def _wait(seconds, progress):
    end = time.time() + seconds
    while time.time() < end:
        progress()
        time.sleep(min(1, max(0, end - time.time())))


def _translations(b, p, lang, choice, step, state, progress):
    src_lang = _language(b)
    src = translate.source(src_lang)
    name = step['name']
    if choice['sentences']:
        for i, page in enumerate(p['pages']):
            paragraphs = page['paragraphs'] + page['clauses']
            n = sum(1 for para in paragraphs for s in para if s.strip())
            state['stage'] = f'{name}: sentences of page {page["path"][1:]} ({i + 1} of {len(p["pages"])})'
            progress()
            for attempt in range(6):
                try:
                    _out, _fetched, missing = translate.translate_page(lang, b['id'], page['path'], paragraphs, book_language=src_lang)
                    none = len(translate.sentences_without_translation(lang, b['id'], page['path'], paragraphs, src_lang))
                    step['done'] += n - max(0, missing - none)
                    step['failed'] += max(0, missing - none)
                    break
                except ValueError as e:  # (a sentence too long for the translator)
                    step['failed'] += n
                    step['message'] = str(e)
                    break
                except translate.Busy as e:
                    state['stage'] = f'{name}: the translator is busy, waiting {round(min(e.wait, 300))} s…'
                    _wait(min(e.wait, 300), progress)
                except translate.TranslateError as e:
                    if attempt >= 2:
                        step['failed'] += n
                        step['message'] = str(e)
                        break
                    state['stage'] = f'{name}: {e} Trying again in 30 s…'
                    _wait(30, progress)
            progress()
    if not choice['words']:
        return
    entries, seen = [], set()
    items = [e for page in p['pages'] for e in page['words']] + _alone(p['pages'])
    for i in range(0, len(items), 2000):  # (the keys the server keeps them under: translate.py)
        for item, (_w, _c, _o, key) in zip(items[i:i + 2000], translate._word_entries(lang, items[i:i + 2000], src)):
            if key in seen:
                step['done'] += 1  # (the same word in the same sentence again)
                continue
            seen.add(key)
            entries.append((key, item))
    saved = translate._load(os.path.join(translate.TR_DIR, lang, 'words-context.json'))
    none = translate._load(translate._none_path(lang))
    todo = []
    for key, item in entries:
        if saved.get(key) or key in none:
            step['done'] += 1
        else:
            todo.append(item)
    del saved, none
    for i in range(0, len(todo), WORD_BATCH):
        batch = todo[i:i + WORD_BATCH]
        state['stage'] = f'{name}: words, {step["done"]:,} of {step["total"]:,}'
        progress()
        for attempt in range(6):
            try:
                out, _fetched, _missing = translate.translate_words(lang, batch, book_language=src_lang)
                without = set(translate.words_without_meaning(lang, batch, src_lang))
                ok = sum(1 for k, t in enumerate(out) if t or k in without)
                step['done'] += ok
                step['failed'] += len(batch) - ok
                break
            except translate.Busy as e:
                state['stage'] = f'{name}: the translator is busy, waiting {round(min(e.wait, 300))} s…'
                _wait(min(e.wait, 300), progress)
            except translate.TranslateError as e:
                if attempt >= 2:
                    step['failed'] += len(batch)
                    step['message'] = str(e)
                    break
                state['stage'] = f'{name}: {e} Trying again in 30 s…'
                _wait(30, progress)
        progress()


def _sound_items(texts, voices):
    """(todo, key) of each text read by these voices; a text that cannot be read is left out."""
    out = []
    for text in texts:
        parts = pieces(text)
        if not parts:
            continue
        try:
            out.append(tts.say_todo(parts, voices))
        except ValueError:
            continue  # (nothing to read in it, or too long)
    return out


def _make_sounds(bid, items, step, state, progress, label):
    """Make the sounds not kept yet (a few at the same time); each made is kept for good."""
    try:
        with open(_keys_path(bid), encoding='utf-8') as f:
            listed = set(f.read().split())
    except OSError:
        listed = set()
    with open(_keys_path(bid), 'a', encoding='utf-8') as f:  # (the book's sounds: to count them, and to remove them)
        f.write(''.join(key + '\n' for _todo, key in items if key not in listed))
    todo = []
    for item in items:
        if tts.say_pin(item[1]):
            step['done'] += 1
        else:
            todo.append(item)
    state['stage'] = f'{label}: {step["done"]:,} ready, {len(todo):,} left to generate.'
    progress(True)
    errors_in_row = 0
    at_once, gap = SAY_AT_ONCE, 0.0  # (one at a time, with a pause, once Microsoft said "too many")
    waits, made_since_wait = 0, 0

    async def one(gate, todo_, key):
        async with gate:
            info, audio = await tts._say_parts(todo_, bulk=True)
            await asyncio.to_thread(tts.say_put, key, info, audio)
            if gap:
                await asyncio.sleep(gap)

    async def batch(items_):
        gate = asyncio.Semaphore(at_once)
        return await asyncio.gather(*(one(gate, t, k) for t, k in items_), return_exceptions=True)

    while todo:
        chunk, todo = todo[:at_once * 8], todo[at_once * 8:]
        slowly = ' (one at a time: Microsoft asked to slow down)' if gap else ''
        state['stage'] = f'{label}: {step["done"]:,} of {step["total"]:,}{slowly}'
        progress()
        results = asyncio.run(batch(chunk))
        busy = []
        for item, r in zip(chunk, results):
            if isinstance(r, Exception) and tts.too_many(r):
                busy.append(item)  # (not failed: asked for again after the wait)
            elif isinstance(r, Exception):
                step['failed'] += 1
                step['message'] = _said(r)
                errors_in_row += 1
            else:
                step['done'] += 1
                errors_in_row = 0
                made_since_wait += 1
        refused = next((r for r in results if isinstance(r, RuntimeError) and not tts.too_many(r)), None)
        if refused and not busy and all(isinstance(r, Exception) for r in results):
            raise RuntimeError(f'Microsoft’s voices refused: {_said(refused)}')
        if busy:
            todo = busy + todo
            waits = 1 if made_since_wait else waits + 1  # (waits in a row with no sound made in between)
            made_since_wait = 0
            if waits > BUSY_GIVE_UP:
                raise RuntimeError('Microsoft’s voices kept saying “too many” (HTTP 429) for about 4 hours. '
                                   'Press Start later: what was made is kept, and it goes on from there.')
            at_once, gap = 1, SLOW_GAP
            _wait_busy(BUSY_WAITS[min(waits, len(BUSY_WAITS)) - 1], label, step, state, progress)
        elif errors_in_row >= 40:
            state['stage'] = f'{label}: the voices do not answer now. Trying again in a minute…'
            _wait(60, progress)
            errors_in_row = 0
        progress()


def _wait_busy(seconds, label, step, state, progress):
    """Microsoft said "too many": wait (Stop still works), the minutes left shown."""
    end = time.time() + seconds
    while (rest := end - time.time()) > 0:
        minutes = max(1, math.ceil(rest / 60))
        state['stage'] = (f'{label}: {step["done"]:,} of {step["total"]:,}. Microsoft’s voices said “too many” '
                          f'(too many sounds in a short time). Trying again in {minutes} minute{"" if minutes == 1 else "s"}, '
                          'then one sound at a time…')
        progress(True)
        _wait(min(rest, 30), progress)


def _said(error):
    """An error in words for the page: without the web address it came from (and the keys in it)."""
    text = tts.friendly_error(error) or str(error) or type(error).__name__
    return re.sub(r"\s*,?\s*url='[^']*'|(?:wss|https?)://\S+", '', text).strip()[:300]


def _voices(b, p, voices, choice, step, state, progress):
    texts = (p['sentences'] if choice['sentences'] else []) + (p['words'] if choice['words'] else [])
    items = _sound_items(texts, voices)
    step['done'] += len(texts) - len(items)  # (nothing to read in them)
    _make_sounds(b['id'], items, step, state, progress, step['name'])


def _translation_voices(b, p, lang, step, state, progress):
    src = translate.source(_language(b))
    texts = []
    for page in p['pages']:
        cache = translate._load(translate._cache_path(lang, b['id'], page['path'], src))
        texts += [cache.get(s.strip(), '') for para in page['paragraphs'] for s in para]
    found = [t for t in texts if t]
    step['done'] += len(texts) - len(found)
    out = []
    for text in found:
        try:
            out.append(tts.say_todo([{'lang': lang, 'text': text}], {}))
        except (ValueError, RuntimeError):
            step['done'] += 1
    _make_sounds(b['id'], out, step, state, progress, step['name'])
