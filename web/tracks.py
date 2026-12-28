"""Lingua Books: the audio and video of a book (its recordings: the tracks of its CDs, its videos),
added by its owner (web/library.py, js/library.js: a book's Settings → Audio and video).

The owner chooses a folder (or files); each recording is kept in the book's folder, by its content
(migration-media/<sha256>.mp3, as the recordings of an old app imported: served to whoever may read
the book, also in parts, and its words can be found by speech recognition, transcription.py). Its
number is in its name, as on the disc: "AEF3e_Level_3_SB_1.26.mp3" is track 1.26. A play button goes
on every page where that number is printed — where a recording is marked in the book, "⊙1.26 Watch
or listen…" (OCR reads the ⊙ as 0: "01.26"), over the ⊙. Kept in tracks.json; the buttons with the
page's others in migration-assets.json ('added': ours, made again when placed again).

The recordings of a word list, one for each word: "121. 等到.mp3" (the word's number in the book's list,
then the word; in folders "Unit 1", "Unit 2"… or not). Its button goes where that number is printed
with that word after it ("121 等到 děngdào prep. …"): beside the number. On a page where it is printed
twice (the unit's "Target words" table, and the word's own entry), beside the entry's.

The owner can change them by hand (correction mode → Play buttons): a button put where they click
('manual': kept when the buttons are placed again), one moved (then manual) or taken away. On the
pages where it was moved or taken away, a recording's button is not put again ('skip' in its item).
"""
import hashlib
import json
import os
import re
import unicodedata

KINDS = {'.mp3': 'audio', '.m4a': 'audio', '.wav': 'audio', '.ogg': 'audio', '.mp4': 'video', '.webm': 'video'}
ICON = '0OoQ©®⊙'  # (the ⊙ before a track's number, as OCR reads it)
NAME = re.compile(r'(\d{1,2})[._-](\d{1,3})\.\w+$')  # the number at the end of a file's name: _1.26.mp3, 1-26.mp3
MARK = re.compile(rf'^([{ICON}])?(\d{{1,2}})\.(\d{{1,2}})$')  # in a page: 1.26, 01.26 (⊙1.26), 1.2

DASHED = re.compile(r'^(\d{1,2})-(\d{1,2})$')  # a track's number printed small beside its loudspeaker, as in the Chinese books: 15-4 (= 15.04)
# The same read again bigger (library.scan_labels: ocr.small_print), as OCR may read its 0 and 1 (O2-1, 02-l), in brackets or not.
# (the loudspeaker before it may be read with it, as signs: "»)02-1")
SMALL = re.compile(r'^[^0-9A-Za-z]{0,3}([0-9OoIl|]{1,2})[-–—_~]([0-9OoIl|]{1,2})[)\]]?$')
DIGITS = str.maketrans('OoIl|', '00111')


def label_of(text):
    """The track's number of a word read again bigger: (2, 1) for "02-1" (or "O2-1", "02-l"), or None. Two real digits at least."""
    word = str(text or '').strip('.,;:\'"')
    m = SMALL.match(word)
    if not m or sum(ch.isdigit() for ch in word) < 2:
        return None
    return tuple(int(g.translate(DIGITS)) for g in m.groups())


def track_of(name):
    """The track's number in a file's name: (1, 26) for "…_1.26.mp3" (1.02 and 1.2 the same), or None."""
    m = NAME.search(name)
    return (int(m.group(1)), int(m.group(2))) if m else None


ENTRY = re.compile(r'^(\d{1,4})\s*[.、:_)-]?\s*(.+?)\s*\.\w+$')  # a word list's recording: "121. 等到.mp3"
NUMBER = re.compile(r'^([0-9OoIl|]{1,4})[.、:)]?(.*)$')  # in a page: "121", "121.", "121等到" (OCR glued them), "l21"


def plain(text):
    """A word as it is compared: its letters and digits only (no spaces, dots, brackets), small letters."""
    return ''.join(ch for ch in unicodedata.normalize('NFKC', str(text or '')).lower() if ch.isalnum())


def entry_of(name):
    """The number and word of a word list's recording: (121, '等到') for "121. 等到.mp3"; None for a
    track's number (track_of), or a name with no word after its number."""
    if track_of(name):
        return None
    m = ENTRY.match(os.path.basename(str(name or '')))
    word = plain(m.group(2)) if m else ''
    return (int(m.group(1)), word) if word and not word.isdigit() else None


def _same_word(word, texts):
    """Is the word printed in these words (the ones after its number, in its line)? Read as one word or
    several (OCR reads a Chinese word's characters one by one), or with more after it ("地铁dìtiě");
    one character of two or more read wrongly by OCR still counts (half of them right)."""
    joined = ''
    for t in texts:
        joined += t
        if len(joined) >= len(word):
            break
    joined = joined[:len(word)]
    if joined == word:
        return True
    return len(word) >= 2 and len(joined) == len(word) and sum(a == b for a, b in zip(word, joined)) * 2 >= len(word)


def entries(doc):
    """The numbers of a word list printed on a page: {number: [(word number, the words after it in its
    line (plain), its place: first in its line and printed alone (2), first in its line (1), or else (0))]}."""
    words, lines, out = doc['words'], {}, {}
    for k, w in enumerate(words):
        lines.setdefault(w[5], []).append(k)
    for line in lines.values():
        for i, k in enumerate(line):
            m = NUMBER.match(str(words[k][4]).strip())
            if not m or not any(ch.isdigit() for ch in m.group(1)):  # (one real digit at least: OCR reads 1 as l, I)
                continue
            texts = [plain(m.group(2))] + [plain(words[j][4]) for j in line[i + 1:i + 9]]
            place = (2 if words[k][4].strip().isdigit() else 1) if i == 0 else 0
            out.setdefault(int(m.group(1).translate(DIGITS)), []).append((k, texts, place))
    return out


def marks(doc):
    """The tracks' numbers printed on a page (its text document): [((cd, track), word number, with
    its ⊙ in the word)]. A number with the ⊙ before it (in the word, or a word of its own), or two
    digits after the dot (1.26), counts anywhere; one digit after the dot (1.2: a decimal, perhaps)
    only as the first or second word of its line ("b 1.2 Listen…")."""
    words, lines, out = doc['words'], {}, []
    for k, w in enumerate(words):
        lines.setdefault(w[5], []).append(k)
    for k, w in enumerate(words):
        word = w[4].strip('.,;:!?()')
        d = DASHED.match(word)
        if d:  # (alone on its line, or last on it and smaller than the words before it: a label, not a range such as 3-4 pages)
            others = [words[j] for j in lines[w[5]] if j != k]
            if not others or (lines[w[5]][-1] == k and w[3] < 0.8 * max(o[3] for o in others)) or len(others) == 1 and len(others[0][4]) <= 2:
                out.append(((int(d.group(1)), int(d.group(2))), k, False))
            continue
        m = MARK.match(word)
        if not m:
            continue
        icon = m.group(1) is not None
        before = k > 0 and words[k - 1][5] == w[5] and len(words[k - 1][4]) == 1 and words[k - 1][4] in ICON
        if icon or before or len(m.group(3)) == 2 or lines[w[5]].index(k) < 2:
            out.append(((int(m.group(2)), int(m.group(3))), k, icon))
    return out


def stored(folder, name, data):
    """The recording kept in the book's folder (migration-media/<sha256><ext>): its address there, its kind."""
    ext = os.path.splitext(name)[1].lower()
    file = hashlib.sha256(data).hexdigest() + ext
    path = os.path.join(folder, 'migration-media', file)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    if not os.path.isfile(path):
        tmp = path + '.tmp'
        with open(tmp, 'wb') as f:
            f.write(data)
        os.replace(tmp, path)
    return file, KINDS[ext]


def load(folder):
    try:
        with open(os.path.join(folder, 'tracks.json'), encoding='utf-8') as f:
            return json.load(f)
    except (OSError, ValueError):
        return []


def save(folder, items):
    path = os.path.join(folder, 'tracks.json')
    with open(path + '.tmp', 'w', encoding='utf-8') as f:
        json.dump(items, f, ensure_ascii=False)
    os.replace(path + '.tmp', path)


def buttons(items, docs, address, small=None):
    """The play buttons of the recordings (items) on the pages (docs: {page number: its text
    document}): {page number: [button]}, and the recordings on no page. address(file): its address.
    small: {page number: [[text, x, y, w, h]]}, the small print of the pages read again bigger
    (library.scan_labels): a recording whose number is not in the pages' text is looked for there —
    smaller than most words of its page (a label beside a loudspeaker, not a number in the text)."""
    by_track, by_entry = {}, {}
    for it in items:
        if it.get('track'):
            by_track.setdefault(tuple(it['track']), it)  # (two with one number: the first)
        elif e := entry_of(it.get('name')):
            by_entry.setdefault(e, it)
    out, placed, in_text = {}, set(), set()

    def put(n, it, x, y):
        placed.add(it['file'])
        out.setdefault(n, []).append({'t': it['kind'], 'x': round(max(0, x)), 'y': round(y), 'title': title(it),
                                      'src': address(it['file']), 'script': None, 'added': True})

    for n, doc in docs.items():
        seen = set()
        for t, k, icon in marks(doc):
            it = by_track.get(t)
            if not it or t in seen or str(n) in (it.get('skip') or ()):  # (moved or taken away there by hand)
                continue
            seen.add(t)
            in_text.add(t)
            x, y, w, h = doc['words'][k][:4]
            put(n, it, x + 0.45 * h if icon else x - 0.7 * h, y + h / 2)
        if by_entry:  # (a word list's: beside its number, the best place on the page, the last of those)
            printed = entries(doc)
            for (number, word), it in by_entry.items():
                found = [(place, k) for k, texts, place in printed.get(number, ()) if _same_word(word, texts)]
                if not found or str(n) in (it.get('skip') or ()):
                    continue
                x, y, w, h = doc['words'][max(found)[1]][:4]
                put(n, it, x - 0.7 * h, y + h / 2)
    for n, words in (small or {}).items():
        heights = sorted(w[3] for w in (docs.get(n) or {}).get('words', []) if w[3] > 0)
        usual = heights[len(heights) // 2] if heights else 0
        seen = set()
        for text, x, y, w, h in words:
            t = label_of(text)
            it = by_track.get(t)
            if not it or t in in_text or t in seen or str(n) in (it.get('skip') or ()) or (usual and h > 0.8 * usual):
                continue
            seen.add(t)
            put(n, it, x - 0.7 * h, y + h / 2)
    return out, [it for it in items if it['file'] not in placed]


def title(it):
    """What a recording's button says: "Track 1.26", "Video 2.03", or its file's name."""
    t = it.get('track')
    if t:
        return f"{'Video' if it['kind'] == 'video' else 'Track'} {t[0]}.{t[1]:02d}"
    return os.path.splitext(it['name'])[0]


def button(it, x, y, address):
    """A button put by hand (kept when the buttons are placed again)."""
    return {'t': it['kind'], 'x': round(x), 'y': round(y), 'title': title(it), 'src': address(it['file']),
            'script': None, 'manual': True}
