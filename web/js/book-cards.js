// Flashcards from a book: built once by its owner or an admin, then kept on the server for good
// (cards.py), the same for everyone who may read the book. Building reads the saved text of every
// page, groups the pages into units and lessons (the book's Contents, or its headings), and takes
// from each lesson its new words (a printed word list, with its meanings and pinyin) and its new
// sentences (new sentences, else its dialogues or texts, else the page text) (js/lesson-cards.js).
// js/flashcards.js shows them.
import { contentsOf } from './contents.js';
import { cardPage, groupLessons, extractLesson, cardSpeech } from './lesson-cards.js';

export { cardSpeech };

async function get(url, signal) {
  const r = await fetch(url, { cache: 'no-store', signal });
  if (!r.ok) throw new Error((await r.json().catch(() => null))?.error || 'Could not read the book.');
  return r.json();
}

// Compress each batch to text immediately. Do not hold hundreds of page images or OCR boxes.
async function readBook(book, signal, progress, printed) {
  const pages = [], batch = book.library ? 20 : 4;
  for (let i = 0; i < book.pages.length; i += batch) {
    const group = book.pages.slice(i, i + batch);
    const url = '/api/books/' + book.id + '/texts?from=' + i + '&count=' + batch;
    const lines = printed ? await get(url + '&source=printed', signal) : {};
    const needText = group.some(p => !Array.isArray(lines[p.path]));
    const docs = book.library
      ? (needText ? await get(url, signal) : {})
      : Object.fromEntries(await Promise.all(group.map(async p => {
        const r = await fetch('/api/text/' + book.slug + '/' + p.path, { cache: 'no-store', signal });
        if (r.status === 404) return [p.path, null];
        if (!r.ok) throw new Error('Could not read page ' + p.n + '. Try again.');
        return [p.path, await r.json()];
      })));
    for (const p of group) {
      if (Array.isArray(lines[p.path])) {
        pages.push({ n: p.n, path: p.path, rows: lines[p.path].map(text => ({ text, printed: true })) });
      } else pages.push(cardPage(p, docs[p.path]));
    }
    progress('Reading page ' + Math.min(i + batch, book.pages.length) + ' of ' + book.pages.length + '…', pages.length / book.pages.length);
  }
  return pages;
}

const HAN = /\p{Script=Han}/u;
const wordKey = s => String(s).normalize('NFKC').toLocaleLowerCase().replace(/[’']/g, "'").trim();
// (a lone letter is a heading's mark, like the G, V, P of a lesson's title; a Chinese character is a word)
const junk = s => [...String(s).trim()].length < 2 && !HAN.test(s);

const keep = c => {
  const out = { text: c.text };
  for (const k of ['meaning', 'pronunciation', 'context', 'path']) if (c[k]) out[k] = c[k];
  for (const k of ['number', 'page', 'contextOffset']) if (Number.isInteger(c[k])) out[k] = c[k];
  return out;
};

/**
 * Read every page and make the cards of each lesson: {lessons: [{unit, title, pages, words, sentences, more, checks}], language}.
 * progress(text, fraction). printed: the original PDF's lines (a library PDF), with the saved text for scanned pages.
 */
export async function buildBook(book, { signal, progress = () => {}, printed = false } = {}) {
  progress('Checking the contents…', 0);
  const contents = await contentsOf(book);
  const pages = await readBook(book, signal, progress, printed);
  const lessons = groupLessons(pages, printed && !contents.saved ? null : contents);
  if (!lessons.length) throw new Error('No pages found in this book.');
  const out = [], before = new Set(); // (the words of the lessons before: a word is new only once)
  for (const lesson of lessons) {
    progress('Making the cards of ' + lesson.title + '…', 1);
    if (lesson.id % 5 === 0) await new Promise(resolve => setTimeout(resolve, 0));
    if (signal?.aborted) throw new DOMException('Stopped', 'AbortError');
    const l = extractLesson(lesson, book.language || 'en');
    const listed = l.numbered.length ? l.numbered : l.listed;
    // A lesson with no word list: the words of its text that no lesson before had.
    const more = listed.length ? [] : l.extra.filter(w => {
      const k = wordKey(w.text);
      if (!k || junk(w.text) || before.has(k)) return false;
      before.add(k);
      return true;
    });
    for (const w of listed) before.add(wordKey(w.text));
    out.push({
      unit: l.unit || '', title: l.title || 'Lesson',
      pages: [...new Set(l.pages.map(p => p.n))],
      words: listed.map(keep),
      sentences: l.focus.map(keep),
      more: more.map(keep),
      checks: l.checks.slice(0, 300),
    });
  }
  return { lessons: out, language: book.language || 'en' };
}

// Use the existing contextual translation and pinyin services only for missing fields.
// Printed notes are displayed as supplied and never sent to speech.
export async function fillBacks(batch, app, book, lang) {
  const tr = app.translator;
  const missing = batch.filter(c => !c.meaning && !c.answers?.get(lang));
  const save = (card, meaning) => {
    if (meaning) (card.answers ??= new Map()).set(lang, meaning);
  };
  const pronounce = batch.filter(c => !c.pronunciation && !c.reading && /\p{Script=Han}/u.test(c.text));
  if (pronounce.length && app.me?.features?.breakdown !== false) {
    const r = await fetch('/api/pinyin', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ texts: pronounce.map(c => c.text) }) }).catch(() => null);
    if (r?.ok) (await r.json()).pinyin.forEach((row, i) => { pronounce[i].reading = row.filter(Boolean).join(' '); });
  }
  if (!missing.length || !lang || app.me?.features?.translation === false) return;
  const words = missing.filter(c => c.context), other = missing.filter(c => !c.context);
  if (words.length) {
    const d = await tr.requestWords(words.map(c => ({ word: c.text, context: c.context, contextOffset: c.contextOffset })), { lang });
    d.translations.forEach((t, i) => save(words[i], t));
  }
  if (other.length) {
    const d = await tr.request(book.slug, other[0].path, other.map(c => [c.text]), { lang });
    d.translations.forEach((row, i) => save(other[i], row[0]));
  }
}
