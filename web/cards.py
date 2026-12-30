"""A book's flashcards: built once from its pages by its owner or an admin (js/book-cards.js), then kept
for good on the server, the same for everyone who may read the book (js/flashcards.js).

What is kept: the book's lessons (and their units), each with its new words (printed meaning and
pinyin when the book has them; the example sentence printed after the word) and its new sentences,
the pinyin of the Chinese ones (made once, while building), their translations (made once, while
building or with "Translate the cards": by language), and the doubts found while building them
(a page to check and why). A library book keeps them in its folder (library/books/<id>/cards.json),
a book of the disc in web/edits/<slug>/cards.json. Building again replaces them.
"""
import json
import os
import re
import threading
import time

MAX_LESSONS = 2000
MAX_CARDS = 60000          # words and sentences of the whole book
MAX_CHECKS = 300           # doubts of a lesson
_lock = threading.Lock()


def _line(v, n):
    """One line of text: spaces made single, at most n characters ('' if none)."""
    return ' '.join(str(v or '').split())[:n] if isinstance(v, (str, int, float)) and not isinstance(v, bool) else ''


def _int(v, top=10 ** 6):
    return v if isinstance(v, int) and not isinstance(v, bool) and 0 <= v < top else None


PAGE_LABEL = re.compile(r'^[\w.-]{1,12}$')
LANG = re.compile(r'^[a-z]{2,3}(?:-[A-Za-z]{2,4})?$')  # a language translated into: 'en', 'ar', 'zh-CN'
MAX_LANGS = 20


def _page(v):
    """A page's number: a number (a book uploaded), or its label (the disc's pages: '12', 'ii')."""
    if isinstance(v, str):
        return v if PAGE_LABEL.match(v) else None
    return _int(v)


def _translations(v):
    """A card's translations, by language: {'en': 'different', 'ar': '…'} (None if none)."""
    if not isinstance(v, dict):
        return None
    out = {}
    for code, text in list(v.items())[:MAX_LANGS]:
        text = _line(text, 1500)
        if isinstance(code, str) and LANG.match(code) and text:
            out[code] = text
    return out or None


def _card(c):
    """A word or sentence card, cleaned: {text, meaning?, pronunciation?, reading?, context?, example?, exampleReading?,
    examplePath?, contextOffset?, number?, page?, path?, tr?, exampleTr?} (reading: the pinyin made by the app; example:
    a sentence with the word; tr, exampleTr: the translations of the card and of its sentence, by language)."""
    if not isinstance(c, dict):
        return None
    text = _line(c.get('text'), 600)
    if not text:
        return None
    out = {'text': text}
    meaning = c.get('meaning')
    if isinstance(meaning, str) and meaning.strip():
        out['meaning'] = meaning.strip()[:1500]  # (several senses: on lines of their own)
    for key, size in (('pronunciation', 300), ('reading', 3000), ('context', 1500), ('example', 1500),
                      ('exampleReading', 3000), ('path', 40), ('examplePath', 40)):
        v = _line(c.get(key), size)
        if v:
            out[key] = v
    for key in ('number', 'page', 'contextOffset'):
        v = (_page if key == 'page' else _int)(c.get(key))
        if v is not None:
            out[key] = v
    for key in ('tr', 'exampleTr'):
        v = _translations(c.get(key))
        if v:
            out[key] = v
    return out


def clean(raw):
    """The flashcards sent by the builder, checked: {'lessons': [...], 'language'} (ValueError if unusable)."""
    if not isinstance(raw, dict) or not isinstance(raw.get('lessons'), list):
        raise ValueError('No lessons were sent.')
    if len(raw['lessons']) > MAX_LESSONS:
        raise ValueError(f'At most {MAX_LESSONS} lessons.')
    lessons, total = [], 0
    for l in raw['lessons']:
        if not isinstance(l, dict):
            continue
        words = [c for c in map(_card, l.get('words') or []) if c]
        sentences = [c for c in map(_card, l.get('sentences') or []) if c]
        more = [c for c in map(_card, l.get('more') or []) if c]  # (the other words of its text, for a lesson with no list)
        total += len(words) + len(sentences) + len(more)
        if total > MAX_CARDS:
            raise ValueError(f'At most {MAX_CARDS} cards in a book.')
        checks = []
        for c in (l.get('checks') or [])[:MAX_CHECKS]:
            if isinstance(c, dict) and _page(c.get('page')) is not None and _line(c.get('reason'), 300):
                checks.append({'page': c['page'], 'reason': _line(c['reason'], 300)})
        pages = [p for p in (_page(p) for p in (l.get('pages') or [])[:600]) if p is not None]
        lessons.append({'unit': _line(l.get('unit'), 160), 'title': _line(l.get('title'), 200) or 'Lesson',
                        'pages': pages, 'words': words, 'sentences': sentences, 'more': more, 'checks': checks})
    if not any(l['words'] or l['sentences'] or l['more'] for l in lessons):
        raise ValueError('No words or sentences were found in the book.')
    version = _int(raw.get('version'), 100)
    # (the languages every card was translated into: the owner is not asked to translate them again)
    translated = [code for code in (raw.get('translated') or [])[:MAX_LANGS] if isinstance(code, str) and LANG.match(code)]
    return {'lessons': lessons, 'language': _line(raw.get('language'), 20), 'version': version or 1,
            'translated': sorted(set(translated))}


def load(path):
    """The book's flashcards ({'lessons', 'built', 'language'}), or none built yet ({'lessons': [], 'built': None})."""
    try:
        with open(path, encoding='utf-8') as f:
            data = json.load(f)
        if isinstance(data, dict) and isinstance(data.get('lessons'), list):
            return data
    except (OSError, ValueError):
        pass
    return {'lessons': [], 'built': None}


def save(path, raw):
    """Keep the flashcards (replacing those built before); what is kept."""
    data = clean(raw)
    data['built'] = int(time.time())
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with _lock:
        tmp = path + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(data, f, ensure_ascii=False, separators=(',', ':'))
        os.replace(tmp, path)
    return data
