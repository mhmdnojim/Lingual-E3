// Flashcards from a book: built once by its owner or an admin, then kept on the server for good
// (cards.py), the same for everyone who may read the book. Building reads the saved text of every
// page, groups the pages into units and lessons (the book's Contents, or its headings), and takes
// from each lesson its new words (a printed word list, with its meanings and pinyin) and its new
// sentences (new sentences, else its dialogues or texts, else the page text) (js/lesson-cards.js).
// The pinyin and the translations into the builder's language are made then too, and kept with the
// cards (translateCards: also later, for cards built before or another language). js/flashcards.js shows them.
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

// (a page's number: a number, or its label: a book uploaded has '71', the disc 'ii')
const pageOk = v => Number.isInteger(v) || (typeof v === 'string' && /^[\w.-]{1,12}$/.test(v));
const keep = c => {
  const out = { text: c.text };
  for (const k of ['meaning', 'pronunciation', 'context', 'path', 'example', 'examplePath']) if (c[k]) out[k] = c[k];
  for (const k of ['number', 'contextOffset']) if (Number.isInteger(c[k])) out[k] = c[k];
  if (pageOk(c.page)) out.page = c.page;
  return out;
};

/** The cards of these lessons: [{card, word}] (word: a new word, else a sentence). */
const cardsOf = lessons => lessons.flatMap(l => [...l.words.map(card => ({ card, word: true })),
  ...l.more.map(card => ({ card, word: true })), ...l.sentences.map(card => ({ card, word: false }))]);
/** The sentence shown under a word: the one printed after it, else the sentence it was taken from. */
export const exampleText = c => c.example || (c.context && c.context !== c.text ? c.context : '');

/** The pinyin of Chinese texts (made by the server, a few thousand characters at a time): Map text -> 'bù cuò'. */
export async function pinyinOf(texts, signal) {
  const out = new Map(), todo = [...new Set(texts.filter(t => t && HAN.test(t)))];
  for (let i = 0; i < todo.length;) {
    const batch = [];
    for (let n = 0; i < todo.length && (!batch.length || n + todo[i].length <= 4000); i++) { batch.push(todo[i]); n += todo[i].length; }
    const r = await fetch('/api/pinyin', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ texts: batch.map(t => t.slice(0, 4000)) }), signal }).catch(e => { if (e.name === 'AbortError') throw e; return null; });
    if (!r?.ok) break; // (no pinyin on this server: the cards are kept without it)
    (await r.json()).pinyin.forEach((row, k) => { const p = row.filter(Boolean).join(' '); if (p) out.set(batch[k], p); });
  }
  return out;
}

/** Where a card's text is on the lesson's pages, in reading order (to find the sentence printed after a word). */
function placer(pages) {
  const rows = pages.map(p => p.rows.map(r => r.text));
  const index = new Map(pages.map((p, k) => [p.n, k]));
  return c => {
    const k = index.get(c.page), probe = String(c.source || c.text).trim();
    if (k === undefined || !probe) return Infinity;
    const i = rows[k].findIndex(t => t.includes(probe));
    return i < 0 ? Infinity : k * 100000 + i;
  };
}

/** Does the sentence have the word in it (a whole word, for a language with spaces)? */
function hasWord(sentence, word, lang) {
  if (!word || sentence === word) return false;
  if (HAN.test(word) || /^(zh|ja|th)/.test(lang)) return sentence.includes(word);
  const esc = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\p{L}])${esc}($|[^\\p{L}])`, 'iu').test(sentence);
}

/** A word's example: the first sentence with the word printed after it (else before it), on its pages. */
function examples(listed, sentences, pages, lang) {
  const at = placer(pages);
  const placed = sentences.map(s => ({ s, at: at(s) }));
  for (const w of listed) {
    const here = at(w);
    const fit = placed.filter(x => hasWord(x.s.text, w.text, lang));
    const pick = fit.find(x => x.at > here) || fit[0];
    if (!pick) continue;
    w.example = pick.s.text;
    if (pick.s.path && pick.s.path !== w.path) w.examplePath = pick.s.path;
  }
}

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
  const made = [];
  for (const lesson of lessons) {
    progress('Making the cards of ' + lesson.title + '…', 1);
    if (lesson.id % 5 === 0) await new Promise(resolve => setTimeout(resolve, 0));
    if (signal?.aborted) throw new DOMException('Stopped', 'AbortError');
    made.push(extractLesson(lesson, book.language || 'en'));
  }
  // A book with no printed word lists: each lesson's new words are the words of its text that no lesson
  // before had. (A book with word lists: a lesson without one has only its sentences.)
  const lists = made.some(l => l.numbered.length || l.listed.length);
  const out = [], before = new Set(); // (the words of the lessons before: a word is new only once)
  for (const l of made) {
    const listed = l.numbered.length ? l.numbered : l.listed;
    const more = listed.length || lists ? [] : l.extra.filter(w => {
      const k = wordKey(w.text);
      if (!k || junk(w.text) || before.has(k)) return false;
      before.add(k);
      return true;
    });
    for (const w of listed) before.add(wordKey(w.text));
    examples(listed, l.sentences, l.pages, book.language || 'en');
    out.push({
      unit: l.unit || '', title: l.title || 'Lesson',
      pages: [...new Set(l.pages.map(p => p.n))],
      words: listed.map(keep),
      sentences: l.focus.map(keep),
      more: more.map(keep),
      checks: l.checks.slice(0, 300),
    });
  }
  // The pinyin, made once now and kept with the cards (not asked for again each time a card is shown).
  if (String(book.language || '').startsWith('zh')) {
    progress('Making the pinyin…', 1);
    await addPinyin(out, signal);
  }
  return { lessons: out, language: book.language || 'en', version: 2 };
}

/** The pinyin of the cards (and of each word's sentence) that have none yet: made once and kept. */
export async function addPinyin(lessons, signal) {
  const all = cardsOf(lessons);
  const ex = ({ card, word }) => (word ? exampleText(card) : '');
  const readings = await pinyinOf(all.flatMap(x => [x.card.pronunciation || x.card.reading ? '' : x.card.text,
    x.card.exampleReading ? '' : ex(x)]), signal);
  for (const x of all) {
    const c = x.card;
    if (!c.pronunciation && !c.reading && readings.has(c.text)) c.reading = readings.get(c.text);
    if (!c.exampleReading && readings.has(ex(x))) c.exampleReading = readings.get(ex(x));
  }
}

/** The pieces of these lessons not translated into lang yet: [{card, field: 'tr'|'exampleTr', text, word}]
 * (a card with its meaning printed in the book needs none; a word's sentence needs its own). */
export function untranslated(lessons, lang) {
  const out = [];
  for (const { card: c, word } of cardsOf(lessons)) {
    if (!c.meaning && !c.tr?.[lang]) out.push({ card: c, field: 'tr', text: c.text, word: word && !!c.context });
    const ex = word ? exampleText(c) : '';
    if (ex && !c.exampleTr?.[lang]) out.push({ card: c, field: 'exampleTr', text: ex, path: c.examplePath });
  }
  return out;
}

const pause = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); reject(new DOMException('Stopped', 'AbortError')); }, { once: true });
});

/**
 * Translate the cards of these lessons into lang, once, and keep each translation on its card (card.tr[lang],
 * card.exampleTr[lang]): the words with their sentence (one meaning, the right one for the sentence), the
 * sentences page by page (the server keeps them too, for reading the page). When the translator is busy it
 * waits and goes on; anything else stops it, keeping what was translated. {done, left, error}.
 */
export async function translateCards(lessons, { tr, slug, lang, signal, progress = () => {} }) {
  const todo = untranslated(lessons, lang);
  const total = todo.length;
  const anyPath = cardsOf(lessons).find(x => x.card.path)?.card.path;
  const jobs = [];
  const words = todo.filter(t => t.word);
  for (let i = 0; i < words.length; i += 150) jobs.push({ words: words.slice(i, i + 150) });
  const byPath = new Map();
  for (const t of todo.filter(t => !t.word)) {
    const path = t.path || t.card.path || anyPath;
    if (!path) continue;
    if (!byPath.has(path)) byPath.set(path, []);
    byPath.get(path).push(t);
  }
  for (const [path, list] of byPath) for (let i = 0; i < list.length; i += 150) jobs.push({ path, list: list.slice(i, i + 150) });
  let done = 0, error = null;
  const put = (t, text) => { if (text) { t.card[t.field] = { ...t.card[t.field], [lang]: text }; done++; } };
  for (const job of jobs) {
    for (let tries = 0; ; tries++) {
      if (signal?.aborted) throw new DOMException('Stopped', 'AbortError');
      progress(`Translating the cards: ${done} of ${total}…`, total ? done / total : 1);
      try {
        if (job.words) {
          const d = await tr.requestWords(job.words.map(t => ({ word: t.text, context: t.card.context, contextOffset: t.card.contextOffset })), { lang });
          d.translations.forEach((text, i) => put(job.words[i], text));
        } else {
          const texts = [...new Set(job.list.map(t => t.text))];
          const d = await tr.request(slug, job.path, texts.map(t => [t]), { lang });
          const got = new Map(texts.map((t, i) => [t, d.translations?.[i]?.[0] || '']));
          for (const t of job.list) put(t, got.get(t.text));
        }
        break;
      } catch (e) {
        if (e.name === 'AbortError') throw e;
        if (!e.busy || tries >= 5) { error = e; break; }
        const wait = Math.min(600, Math.max(20, e.wait || 60));
        progress(`The translator is busy: trying again in ${wait} seconds (${done} of ${total} translated)…`, total ? done / total : 1);
        await pause(wait * 1000, signal);
      }
    }
    if (error) break;
  }
  return { done, left: untranslated(lessons, lang).length, error };
}

// Use the existing contextual translation and pinyin services only for missing fields.
// Printed notes are displayed as supplied and never sent to speech.
export async function fillBacks(batch, app, book, lang) {
  const tr = app.translator;
  for (const c of batch) if (c.tr?.[lang] && !c.answers?.get(lang)) (c.answers ??= new Map()).set(lang, c.tr[lang]); // (kept with the card)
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
