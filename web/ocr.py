"""Reads the words on page images (photos of pages, scanned PDFs), with the place of each word.

Two engines, the same result ({"w", "h", "lines": [{"words": [{"t", "x", "y", "w", "h"}]}]}, the
format web/tools/segment_text.py reads):
- Tesseract, when it is installed (on a Linux web host: apt install tesseract-ocr);
- else, on Windows, the OCR built into Windows (web/tools/ocr_windows.ps1).

Tesseract reads the pages of a book a few at a time (one thread each: many pages are read sooner,
and the server goes on serving). A page the accurate models take too long for (a big photo) is read
with the standard ones; a page even those cannot read in time is given back empty, marked
'unread': the book is made without its words, and it can be read again later.
"""
import concurrent.futures
import csv
import io
import json
import os
import re
import shutil
import subprocess
import threading
import time

import db

WEB = os.path.dirname(os.path.abspath(__file__))
WINDOWS_OCR = os.path.join(WEB, 'tools', 'ocr_windows.ps1')
# Letters of another writing than the Latin alphabet (Chinese, Arabic, Korean …).
OTHER_SCRIPT = re.compile(r'[^\W\d_\u0000-ɏḀ-ỿ]')
# An English word as English OCR reads it: small letters after the first (not "EIQ"), with the
# brackets and punctuation around it ("(indicating", "happens)", "time;").
ENGLISH_WORD = re.compile(r"[(\[“‘\"']?[A-Za-z][a-z]+(?:['’][a-z]+)?[)\]”’\"'.,;:!?]*")


class OcrError(Exception):
    pass


def engine():
    if shutil.which('tesseract'):
        return 'tesseract'
    if os.name == 'nt':
        return 'windows'
    return None


# The page languages of the books people add: (name, Tesseract's name, Windows' language tags).
LANGUAGES = {
    'en': ('English', 'eng', ('en-US', 'en')),
    'zh-Hans': ('Chinese (Simplified)', 'chi_sim', ('zh-CN', 'zh-Hans', 'zh-SG')),
    'zh-Hant': ('Chinese (Traditional)', 'chi_tra', ('zh-TW', 'zh-Hant', 'zh-HK', 'zh-MO')),
    'es': ('Spanish', 'spa', ('es-ES', 'es')),
    'fr': ('French', 'fra', ('fr-FR', 'fr')),
    'de': ('German', 'deu', ('de-DE', 'de')),
    'ja': ('Japanese', 'jpn', ('ja-JP', 'ja')),
    'ko': ('Korean', 'kor', ('ko-KR', 'ko')),
    'ar': ('Arabic', 'ara', ('ar-SA', 'ar')),
    'ru': ('Russian', 'rus', ('ru-RU', 'ru')),
    'bg': ('Bulgarian', 'bul', ('bg-BG', 'bg')),
    'fa': ('Persian', 'fas', ('fa-IR', 'fa')),
    'ur': ('Urdu', 'urd', ('ur-PK', 'ur')),
    'id': ('Indonesian', 'ind', ('id-ID', 'id')),
    # (no OCR is made for Turkmen: the one for Turkish reads nearly all its letters; ý, ž, ň and ä may be misread)
    'tk': ('Turkmen', 'tur', ('tk-TM', 'tk', 'tr-TR', 'tr')),
}
# The writing of each language: two languages of the same writing are read together by the OCR
# of the main one (Windows; Tesseract reads both at once).
SCRIPTS = {'zh-Hans': 'han', 'zh-Hant': 'han', 'ja': 'han', 'ko': 'hangul', 'ar': 'arabic', 'fa': 'arabic', 'ur': 'arabic',
           'ru': 'cyrillic', 'bg': 'cyrillic'}
SCRIPT_LETTERS = {'han': re.compile('[\u2e80-\u9fff\uf900-\ufaff]'), 'hangul': re.compile('[\u1100-\u11ff\uac00-\ud7af]'),
                  'arabic': re.compile('[\u0600-\u06ff\u0750-\u077f\ufb50-\ufdff\ufe70-\ufeff]'),
                  'cyrillic': re.compile('[\u0400-\u052f]'), 'latin': re.compile('[A-Za-z\u00c0-\u024f]')}


def script(language):
    return SCRIPTS.get(language, 'latin')


def second_of(language, english=False, second=None):
    """The second language of the pages ('' = none): `second`, or English (the first version: a yes or no)."""
    second = ('en' if english else '') if second is None else second
    return second if second in LANGUAGES and second != language else ''
_installed = None
_windows_ocr_lock = threading.Lock()


def installed(again=False):
    """{page language: the name the engine knows it by} for the languages it can read here
    (Windows: the languages added with "Optical character recognition"). Asked once (again:
    ask again, e.g. after a language was added)."""
    global _installed
    if _installed is None or again:
        found = {}
        try:
            if engine() == 'tesseract':
                r = subprocess.run(['tesseract', '--list-langs'], capture_output=True, timeout=30)
                have = set(r.stdout.decode('utf-8', 'replace').split())
                found = {k: code for k, (_, code, _) in LANGUAGES.items() if code in have}
            elif engine() == 'windows':
                r = subprocess.run(['powershell', '-NoProfile', '-Command',
                                    '$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]; '
                                    '[Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | ForEach-Object { $_.LanguageTag }'],
                                   capture_output=True, timeout=60)
                tags = r.stdout.decode('utf-8', 'replace').split()
                for k, (_, _, names) in LANGUAGES.items():
                    tag = next((t for t in tags for n in names if t.lower() == n.lower() or t.lower().startswith(n.lower() + '-')), None)
                    if tag:
                        found[k] = tag
        except (OSError, subprocess.SubprocessError):
            pass
        _installed = found
    return _installed


def passes(language, english=False, second=None):
    """The languages read_pages reads one after the other (Windows: the second language in a pass of its own)."""
    second = second_of(language, english, second)
    if engine() == 'tesseract' or not second or second not in installed() or script(second) == script(language) != 'latin':
        return [language]
    return [language, second]


# Tesseract: pages read at once (each in one thread), and how long one may take with the accurate
# models, then with the standard ones.
AT_ONCE = max(1, min(3, (os.cpu_count() or 2) - 1))
BEST_SECONDS, PLAIN_SECONDS = 180, 240


def read_pages(pngs, language='en', english=False, progress=None, second=None, page_done=None, page_read=None):
    """Raw OCR of each image path (PNG), in order. One call for all pages (starting the
    engine takes a moment). second: the pages also have this language (read by OCR made for it
    too; english: it is English). progress(k): pass k of passes() starts. page_done(k): k pages are read (Tesseract).
    page_read(i, raw): page i has just been read (Tesseract; pages are read a few at a time, not in order).
    A page Tesseract cannot read in time: {'lines': [], 'unread': 'timeout'}."""
    progress = progress or (lambda k: None)
    second = second_of(language, english, second)
    which = engine()
    if language not in LANGUAGES:
        raise OcrError('Choose a supported page language before reading this file.')
    if not which:
        raise OcrError('No OCR engine: install Tesseract (on Linux: apt install tesseract-ocr).')
    name, code, _ = LANGUAGES[language]
    if language not in installed() and language not in installed(again=True):
        if which == 'windows':
            raise OcrError(f'This computer cannot read {name} from pictures yet. In the Windows Settings: Time & language → '
                           f'Language & region → Add a language: {name}, with “Optical character recognition”. Then try again.')
        raise OcrError(f"The server cannot read {name} from pictures yet: install Tesseract's language {code} "
                       f"(apt install tesseract-ocr-{code.replace('_', '-')}).")
    if which == 'tesseract':
        if second and second != 'en' and second in installed() and LANGUAGES[second][1] != code:
            code += '+' + LANGUAGES[second][1]
        if (second == 'en' or language in ('zh-Hans', 'zh-Hant', 'ja', 'ko')) and language != 'en' and 'en' in installed():
            code += '+eng'  # pinyin, romaji and English words in these books
        progress(0)
        return _tesseract_pages(pngs, code, page_done, page_read)
    # (Windows' Chinese reads Latin letters too, but not the tone marks of pinyin well: ǎ -> ä; and
    # English much worse than English OCR, so with English on the pages both read them.)
    progress(0)
    pages = _windows(pngs, installed()[language])
    if len(passes(language, second=second)) == 1:
        return pages
    progress(1)
    others = _windows(pngs, installed()[second])
    if second == 'en':
        return [_merge_ocr_docs(main, en) for main, en in zip(pages, others)]
    return [_merge_scripts(main, other, script(language), script(second)) for main, other in zip(pages, others)]


BEST = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'vendor', 'tessdata_best')  # (the accurate models, put there by deploy/update.sh)


def _best_args(language):
    """['--tessdata-dir', BEST, '--oem', '1'] when every language of the code (chi_sim+eng) has its accurate model there, else []."""
    parts = language.split('+')
    if parts and all(os.path.isfile(os.path.join(BEST, f'{p}.traineddata')) for p in parts):
        return ['--tessdata-dir', BEST, '--oem', '1']
    return []


def _tesseract_pages(pngs, code, page_done=None, page_read=None):
    """The pages read by Tesseract, a few at a time (one page alone: with all its threads)."""
    out = [None] * len(pngs)
    count, lock = [0], threading.Lock()

    def one(i):
        raw = _tesseract(pngs[i], code, alone=len(pngs) == 1)
        out[i] = raw
        if page_read:
            page_read(i, raw)
        with lock:
            count[0] += 1
            n = count[0]
        if page_done:
            page_done(n)

    if len(pngs) == 1 or AT_ONCE == 1:
        for i in range(len(pngs)):
            one(i)
        return out
    pool = concurrent.futures.ThreadPoolExecutor(AT_ONCE)
    try:
        for f in [pool.submit(one, i) for i in range(len(pngs))]:
            f.result()  # (an error, e.g. a language not installed: the pages not started are not read)
    finally:
        pool.shutdown(wait=True, cancel_futures=True)
    return out


def _tesseract(png, language='eng', alone=True, psm='3'):
    """One page. alone: Tesseract may use all its threads (else one: other pages are read beside it)."""
    best = _best_args(language)
    env = None if alone else {**os.environ, 'OMP_THREAD_LIMIT': '1'}
    r = None
    if best:
        try:
            r = subprocess.run(['tesseract', png, 'stdout', '-l', language, *best, '--psm', psm, 'tsv'],
                               capture_output=True, timeout=BEST_SECONDS, env=env)
        except subprocess.TimeoutExpired:
            r = None  # (too slow with the accurate models, e.g. a big photo: the standard ones are much faster)
        else:
            if r.returncode or b'level\t' not in r.stdout:
                r = None  # (a model the accurate folder lacks, e.g. chi_sim_vert for vertical text: the standard models read it)
    if r is None:
        try:
            r = subprocess.run(['tesseract', png, 'stdout', '-l', language, '--psm', psm, 'tsv'],
                               capture_output=True, timeout=PLAIN_SECONDS, env=env)
        except subprocess.TimeoutExpired:
            return {'w': 0, 'h': 0, 'angle': 0, 'lines': [], 'unread': 'timeout'}
    if r.returncode:
        message = r.stderr.decode('utf-8', 'replace')[-300:] or 'Tesseract failed.'
        if 'Failed loading language' in message or 'Error opening data file' in message:
            raise OcrError(f"The OCR language pack '{language}' is not installed in Tesseract.")
        raise OcrError(message)
    lines, size = {}, (0, 0)
    text = r.stdout.decode('utf-8', 'replace').lstrip('﻿')
    # (a warning line before the table must not hide its header: "level, page_num, …")
    rows = text.splitlines()
    start = next((i for i, line in enumerate(rows) if line.startswith('level\t')), None)
    if start is None:
        raise OcrError('Tesseract gave no text table for a page: '
                       + ((r.stderr.decode('utf-8', 'replace') + ' ' + text).strip()[-200:] or 'empty answer') + '.')
    for row in csv.DictReader(io.StringIO('\n'.join(rows[start:])), delimiter='\t', quoting=csv.QUOTE_NONE):
        if row.get('level') == '1':
            size = (int(row['width']), int(row['height']))
        if row.get('level') != '5' or not (row.get('text') or '').strip() or float(row.get('conf') or -1) < 0:
            continue
        key = (int(row['block_num']), int(row['par_num']), int(row['line_num']))
        lines.setdefault(key, []).append({'t': row['text'].strip(), 'x': int(row['left']), 'y': int(row['top']),
                                          'w': int(row['width']), 'h': int(row['height'])})
    return {'w': size[0], 'h': size[1], 'angle': 0, 'lines': [{'words': ws} for _, ws in sorted(lines.items())]}


def small_print(png, language='eng', timeout=300):
    """The words Tesseract finds anywhere on a picture, also small ones far from the lines of text
    (--psm 11: sparse text), in one thread (it runs beside the server's other work): [{'t', 'x', 'y',
    'w', 'h'}] in its pixels. [] without Tesseract or its language."""
    if engine() != 'tesseract':
        return []
    r = subprocess.run(['tesseract', png, 'stdout', '-l', language, '--psm', '11', 'tsv'], capture_output=True, timeout=timeout,
                       env={**os.environ, 'OMP_THREAD_LIMIT': '1'})
    if r.returncode:
        return []
    rows = r.stdout.decode('utf-8', 'replace').lstrip('﻿').splitlines()
    start = next((i for i, line in enumerate(rows) if line.startswith('level\t')), None)
    if start is None:
        return []
    return [{'t': row['text'].strip(), 'x': int(row['left']), 'y': int(row['top']), 'w': int(row['width']), 'h': int(row['height'])}
            for row in csv.DictReader(io.StringIO('\n'.join(rows[start:])), delimiter='\t', quoting=csv.QUOTE_NONE)
            if row.get('level') == '5' and (row.get('text') or '').strip() and float(row.get('conf') or -1) >= 0]


def _vocabulary_text(text, language):
    """Keep the chosen script only. A printed index is separate from what will be spoken."""
    import unicodedata
    text = unicodedata.normalize('NFKC', text).strip()
    prefix = re.match(r'^\s*(\d{1,5})\s*[.、:)\-]?\s*', text)
    number = int(prefix[1]) if prefix else None
    if prefix:
        text = text[prefix.end():]
    if language.startswith('zh'):
        text = ''.join(re.findall(r'[\u3400-\u9fff\uf900-\ufaff\U00020000-\U000323af]', text))
    elif language == 'ar':
        text = ' '.join(re.findall(r'[\u0620-\u065f\u066e-\u06d3\u06fa-\u06fc]+', text))
    else:
        # Discard pronunciation notes and whole syllables with vowel tone marks.
        text = re.sub(r'\([^)]*\)|\[[^]]*\]', '', text)
        text = ' '.join(t for t in text.split() if re.fullmatch(r"[a-zA-Z]+(?:['’-][a-zA-Z]+)*", t))
    return {'text': text, 'number': number}


def vocabulary_grid(image, grid, folder):
    """Lay out each cell on its own scan line. Map by position, never by OCR result count."""
    from PIL import Image, ImageOps
    if not isinstance(grid, dict):
        raise OcrError('Choose a valid vocabulary grid.')
    rows, cols, lang = (grid.get(k) for k in ('rows', 'cols', 'language'))
    if (type(rows) is not int or type(cols) is not int or not 1 <= rows <= 40 or not 1 <= cols <= 12
            or rows * cols > 100 or lang not in ('zh-Hans', 'zh-Hant', 'en', 'ar')):
        raise OcrError('Choose a supported language and up to 100 cells.')
    width, height = image.size
    if width < cols * 10 or height < rows * 7:
        raise OcrError('Draw a larger box or reduce the number of rows or columns.')
    if lang not in installed() and lang not in installed(again=True):
        raise OcrError(f'OCR for {LANGUAGES[lang][0]} is unavailable on this server.')
    cells = []
    for r in range(rows):
        for i in range(cols):
            c = cols - i - 1 if grid.get('rtl') is True else i
            cell = image.crop((round(c * width / cols), round(r * height / rows),
                               round((c + 1) * width / cols), round((r + 1) * height / rows))).convert('L')
            cell = ImageOps.autocontrast(cell)
            # Small print needs enlargement. Keep the same scale on both axes.
            scale = min(80 / cell.height, 1000 / cell.width, 6)
            cells.append(cell.resize((max(1, round(cell.width * scale)), max(1, round(cell.height * scale))),
                                     Image.Resampling.LANCZOS))
    pitch = 96
    result = [{'text': '', 'number': None} for _ in cells]
    path = os.path.join(folder, 'vocabulary.png')
    for first in range(0, len(cells), 30):
        group = cells[first:first + 30]
        strip = Image.new('L', (max(c.width for c in group) + 32, pitch * len(group)), 255)
        for j, cell in enumerate(group):
            strip.paste(cell, (16, j * pitch + (pitch - cell.height) // 2))
        strip.save(path)
        if engine() == 'tesseract':
            raw = _tesseract(path, LANGUAGES[lang][1], alone=False, psm='6')
        else:
            raw = read_pages([path], lang)[0]
        by_cell = [[] for _ in group]
        for line in raw['lines']:
            for word in line['words']:
                j = int((word['y'] + word['h'] / 2) // pitch)
                if 0 <= j < len(group):
                    by_cell[j].append(word)
        for j, words in enumerate(by_cell):
            if lang != 'ar':
                words.sort(key=lambda w: w['x'])
            result[first + j] = _vocabulary_text(' '.join(w['t'] for w in words), lang)
    return {'cells': result}


def _windows(pngs, language='en-US'):
    # Reuse a private work folder. Windows can keep OCR image handles open after the subprocess
    # exits, which makes TemporaryDirectory cleanup fail in sandboxed installs.
    os.makedirs(db.DATA, exist_ok=True)
    tmp = os.path.join(db.DATA, 'ocr-work')
    src, out = os.path.join(tmp, 'in'), os.path.join(tmp, 'out')
    with _windows_ocr_lock:
        os.makedirs(src, exist_ok=True)
        os.makedirs(out, exist_ok=True)
        # Only these pictures: the script reads every one in the folder (the 168 pages of a book read
        # before, still there, made each area read again take a minute and a half).
        for folder in (src, out):
            for name in os.listdir(folder):
                try:
                    os.remove(os.path.join(folder, name))
                except OSError:
                    pass
        if os.listdir(src):  # (one Windows still holds: a folder of their own)
            src, out = os.path.join(tmp, f'in-{os.getpid()}-{time.monotonic_ns()}'), os.path.join(tmp, f'out-{os.getpid()}-{time.monotonic_ns()}')
            os.makedirs(src)
            os.makedirs(out)
        for i, p in enumerate(pngs):
            shutil.copy(p, os.path.join(src, f'{i:04d}.png'))
        r = subprocess.run(['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', WINDOWS_OCR,
                            '-InputDir', src, '-OutputDir', out, '-Language', language, '-Force'],
                           capture_output=True, timeout=1800)
        if r.returncode:
            raise OcrError((r.stderr or r.stdout).decode('utf-8', 'replace')[-300:] or 'Windows OCR failed.')
        pages = []
        for i in range(len(pngs)):
            f = os.path.join(out, f'{i:04d}.json')
            if not os.path.exists(f):
                raise OcrError('Windows OCR could not read a page.')
            with open(f, encoding='utf-8-sig') as fh:
                pages.append(json.load(fh))
        return pages


def overlap(a, b):
    """How much two word boxes overlap: 0 (not) to 1 (the smaller one is inside the other)."""
    w = min(a['x'] + a['w'], b['x'] + b['w']) - max(a['x'], b['x'])
    h = min(a['y'] + a['h'], b['y'] + b['h']) - max(a['y'], b['y'])
    return 0 if w <= 0 or h <= 0 else w * h / max(1, min(a['w'] * a['h'], b['w'] * b['h']))


def _merge_scripts(primary, secondary, own, other):
    """The OCR of the main language (primary) with the OCR of the second one (secondary), each for
    its own writing (own, other: names in SCRIPT_LETTERS): the second OCR's words in its writing
    take the place of what the main OCR read there (unless that is the main language's writing).
    Both in Latin letters (French and Indonesian): the main OCR's words stay, the second OCR adds
    what the main one did not read."""
    mine, theirs = SCRIPT_LETTERS[own], SCRIPT_LETTERS[other]
    words1 = [w for ln in primary.get('lines', []) for w in ln.get('words', [])]
    kept = [w for w in words1 if mine.search(w['t'])] if own != other else words1
    added = [[w for w in ln.get('words', []) if theirs.search(w['t']) and not any(overlap(w, k) > 0.3 for k in kept)]
             for ln in secondary.get('lines', [])]
    new = [w for ln in added for w in ln]
    lines = []
    for ln in primary.get('lines', []):
        words = [w for w in ln.get('words', []) if w in kept or not any(overlap(w, n) > 0.3 for n in new)]
        if words:
            lines.append({'words': words})

    def box(words):
        return (min(w['x'] for w in words), min(w['y'] for w in words),
                max(w['x'] + w['w'] for w in words), max(w['y'] + w['h'] for w in words))

    def next_to(a, b):  # on the same line, touching or a little apart
        ax0, ay0, ax1, ay1 = box(a)
        bx0, by0, bx1, by1 = box(b)
        h = min(ay1 - ay0, by1 - by0)
        return min(ay1, by1) - max(ay0, by0) >= 0.5 * h and max(ax0 - bx1, bx0 - ax1) <= 1.5 * h
    for words in filter(None, added):
        same = next((ln for ln in lines if next_to(words, ln['words'])), None)
        if same:
            same['words'] = sorted(same['words'] + words, key=lambda w: w['x'])
        else:
            lines.append({'words': words})
    lines.sort(key=lambda line: box(line['words'])[1])
    return {'w': primary.get('w', secondary.get('w', 0)), 'h': primary.get('h', secondary.get('h', 0)),
            'angle': primary.get('angle', 0), 'lines': lines}


def _merge_ocr_docs(primary, secondary):
    """The OCR of the main language (primary) with the English OCR (secondary), each for its own
    writing: English OCR reads English much better ("doing", not "d0ing"). Its words in Latin
    letters replace those of the main OCR, except over the main language's own writing (Chinese
    characters …); the main OCR's other words stay where English OCR read nothing. English words
    right next to a line of the main OCR ("A:" before "你好") join that line; others (another
    column) stay lines of their own."""
    def box(words):
        return (min(w['x'] for w in words), min(w['y'] for w in words),
                max(w['x'] + w['w'] for w in words), max(w['y'] + w['h'] for w in words))

    words1 = [w for ln in primary.get('lines', []) for w in ln.get('words', [])]
    own = [w for w in words1 if OTHER_SCRIPT.search(w['t'])]
    # Letters with marks (pinyin: "hěn", as OCR reads it "hén", "shåO") stay as the main OCR read
    # them: English OCR drops the marks, and they tell pinyin from English.
    marked = [w for w in words1 if not OTHER_SCRIPT.search(w['t']) and any(ch.isalpha() and not ch.isascii() for ch in w['t'])]
    letters = [w for w in words1 if w not in own and w not in marked and re.search('[A-Za-z]', w['t'])]

    # The main OCR reads one character a word: one with letters or signs in it is a misreading
    # (italic English as "口褶e磊@“").
    jumbled = [w for w in own if len(w['t']) > 1 and re.search('[一-鿿]', w['t']) and re.search(r'[A-Za-z@#$%&*|]', w['t'])]

    def english_writing(e):  # italic English the main OCR read partly as its own writing ("which": "w 勖")
        return bool(ENGLISH_WORD.fullmatch(e['t'])) and any(overlap(e, w) > 0.3 for w in letters + jumbled)

    def boxed(e, line):  # a short word of a line of English the main OCR read as a box ("to indicate a": "口")
        return (bool(re.fullmatch(r'[a-z]{1,3}[.,;:!?]?', e['t'])) and sum(bool(ENGLISH_WORD.fullmatch(w['t'])) for w in line) >= 2
                and all(o['t'] == '口' for o in own if overlap(e, o) > 0.3))
    latin = [[w for w in ln.get('words', []) if re.search('[A-Za-z0-9]', w['t']) and not any(overlap(w, m) > 0.3 for m in marked)
              and (english_writing(w) or boxed(w, ln.get('words', [])) or not any(overlap(w, o) > 0.3 for o in own))]
             for ln in secondary.get('lines', [])]
    english = [w for ln in latin for w in ln]
    over = [e for e in english if any(overlap(e, o) > 0.3 for o in own)]  # (what it was taken for goes)
    spans = [dict(zip('xywh', (x0, y0, x1 - x0, y1 - y0))) for x0, y0, x1, y1 in (box(ln) for ln in latin if ln)]
    lines = []
    for ln in primary.get('lines', []):
        # Its own writing and marked letters stay; other letters where English OCR read none; digits
        # and punctuation not inside an English line (English OCR reads its own: "B:", not "B:：").
        words = [w for w in ln.get('words', []) if (OTHER_SCRIPT.search(w['t']) and not any(overlap(w, e) > 0.3 for e in over)) or w in marked
                 or (not OTHER_SCRIPT.search(w['t']) and (not any(overlap(w, e) > 0.3 for e in english) if re.search('[A-Za-z]', w['t'])
                     else not any(overlap(w, s) > 0.5 for s in spans)))]
        if words:
            lines.append({'words': words})

    def next_to(a, b):  # on the same line, touching or a little apart
        ax0, ay0, ax1, ay1 = box(a)
        bx0, by0, bx1, by1 = box(b)
        h = min(ay1 - ay0, by1 - by0)
        return min(ay1, by1) - max(ay0, by0) >= 0.5 * h and max(ax0 - bx1, bx0 - ax1) <= 1.5 * h
    for words in filter(None, latin):
        same = next((ln for ln in lines if next_to(words, ln['words'])), None)
        if same:
            same['words'] = sorted(same['words'] + words, key=lambda w: w['x'])
        else:
            lines.append({'words': words})
    lines.sort(key=lambda line: box(line['words'])[1])
    return {'w': primary.get('w', secondary.get('w', 0)), 'h': primary.get('h', secondary.get('h', 0)),
            'angle': primary.get('angle', 0), 'lines': lines}
