// Flashcards (the cards button at the top, or C): they open on the card itself. Above it: the units
// and lessons of the book (its flashcards, built once by its owner or an admin and kept on the
// server with their pinyin: js/book-cards.js, cards.py), and the words the person collected. Beside
// them: Words and Sentences (Words: the new words, the pinyin under each; Words and Sentences: each
// word with its sentence under it, and the sentences of a lesson with no new words; Sentences: only
// the sentences), Pinyin (Chinese: shown on the front or not), the
// size of the letters (four sizes: bigger, then smaller again), Repeat (the front read 1, 2, 3 times,
// or again and again) and ⚙, the other settings (read aloud, which side first, building the cards).
// A click on the card turns it over: the translation is on the back. ◀ ▶ (← →) go to the card
// before or after; Again (1) shows it again a few cards later, I knew it (2) goes on. Everything
// chosen is remembered, and the card each lesson was at.
import { $, el, icon, store, toast } from './util.js';
import { openDialog, closeDialog } from './media.js';
import { speech } from './speech.js';
import { buildBook, fillBacks, cardSpeech, pinyinOf, addPinyin, translateCards, untranslated, exampleText } from './book-cards.js';

const HAN = /\p{Script=Han}/u;
const REPEATS = [1, 2, 3, 0]; // (0: again and again, until the card changes)
const SIZES = 4;
const MINE = 'My collected words';
const built = new Map(); // book slug -> Promise of its flashcards (fetched once; again after building)

function fetchCards(book, again = false) {
  if (again || !built.has(book.slug)) {
    const p = fetch(`/api/cards/${encodeURIComponent(book.slug)}`, { cache: 'no-store' }).then(async (r) => {
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error || 'Could not get the flashcards.');
      return r.json();
    });
    p.catch(() => built.delete(book.slug)); // (offline: asked again next time)
    built.set(book.slug, p);
  }
  return built.get(book.slug);
}

const lessonKey = (l) => `${l.pages?.[0] ?? ''}:${l.unit}:${l.title}`;

/** The decks to choose from: [{id, group, label, lessons} | {id, group, label, mine}]. */
function decksOf(data, words, book) {
  const out = [], lessons = data?.lessons || [];
  const count = (list) => {
    const w = list.reduce((n, l) => n + (l.words.length || l.more.length), 0), s = list.reduce((n, l) => n + l.sentences.length, 0);
    return ` (${w} word${w === 1 ? '' : 's'}, ${s} sentence${s === 1 ? '' : 's'})`;
  };
  const groups = [...new Set(lessons.map((l) => l.unit || ''))];
  for (const unit of groups) {
    const list = lessons.filter((l) => (l.unit || '') === unit);
    const group = unit || 'Lessons';
    if (unit && list.length > 1) out.push({ id: `U:${unit}`, group, label: `The whole ${unit}${count(list)}`, lessons: list });
    for (const l of list) {
      out.push({ id: `L:${lessonKey(l)}`, group, label: `${l.title}${l.pages?.length ? ` · p.${l.pages[0]}` : ''}${count([l])}`, lessons: [l] });
    }
  }
  const mine = words.items.filter((i) => i.book === book.slug);
  if (mine.length) {
    out.push({ id: 'M:all', group: MINE, label: `All my words (${mine.length})`, mine });
    for (const c of words.categories) {
      const list = mine.filter((i) => i.category === c.id);
      if (list.length) out.push({ id: `M:${c.id}`, group: MINE, label: `${c.name} (${list.length})`, mine: list });
    }
  }
  return out;
}

/**
 * Open the flashcards of the book shown. words: the collected words (js/words.js); deckId: a deck to
 * open on (else the one used last, or the lesson of the page shown).
 */
export function openFlashcards(words, book, { deckId = null } = {}) {
  const app = words.app, tr = app.translator, slug = book.slug;
  const mayBuild = book.canEdit !== false && !(app.me?.mode === 'public' && !app.me?.user);
  const chinese = String(book.language || '').startsWith('zh');
  const body = el('div', { class: 'flashcards' });
  const cache = new Map(); // card key -> the card (its translation and pinyin, once fetched)
  let data = null, decks = [], deck = null, list = [], at = 0, flipped = false, shown = null, sayToken = 0;
  let missed = new Set(), building = null;
  const knownKey = `fc.known.${slug}`;
  const known = new Set(store.get(knownKey, []));

  // ---------- The bar above the card: the lesson, then the icons ----------
  const deckSel = el('select', { class: 'select fc-deck', 'aria-label': 'Unit or lesson', title: 'The unit or lesson to practise', dataset: { role: 'fc-deck' } });
  deckSel.addEventListener('change', () => choose(deckSel.value));
  const tool = (role, title, html, onclick) => {
    const b = el('button', { type: 'button', class: 'tbtn fc-tool', title, 'aria-label': title, dataset: { role }, html });
    b.addEventListener('click', onclick);
    return b;
  };
  let showWords = store.get('fc.words', true), showSentences = store.get('fc.sentences', true);
  const wordsBtn = tool('fc-words', 'Words: the new words of the lesson (with Sentences: each word with its sentence)', `${icon('cards')}Words`, () => setShow(!showWords, showSentences, 'words'));
  const sentencesBtn = tool('fc-sentences', 'Sentences: with Words, the sentence of each word under it; alone, the sentences of the lesson', `${icon('pilcrow')}Sentences`, () => setShow(showWords, !showSentences, 'sentences'));
  let pinyin = store.get('fc.pinyin', true);
  const pinyinBtn = tool('fc-pinyin', 'Pinyin on the front of the cards', '拼 Pinyin', () => {
    pinyin = !pinyin; store.set('fc.pinyin', pinyin); paintTools(); draw();
  });
  let size = Math.min(SIZES, Math.max(1, Number(store.get('fc.size', 2)) || 2)), sizeUp = store.get('fc.sizeUp', true);
  const sizeBtn = tool('fc-size', 'Size of the letters', '', () => {
    let next = size + (sizeUp ? 1 : -1);
    if (next > SIZES || next < 1) { sizeUp = !sizeUp; next = size + (sizeUp ? 1 : -1); }
    size = next; store.set('fc.size', size); store.set('fc.sizeUp', sizeUp); paintTools(); fit();
  });
  let repeat = REPEATS.includes(store.get('fc.repeat', 1)) ? store.get('fc.repeat', 1) : 1;
  const repeatBtn = tool('fc-repeat', 'Repeat: how many times the front is read aloud', '', () => {
    repeat = REPEATS[(REPEATS.indexOf(repeat) + 1) % REPEATS.length]; store.set('fc.repeat', repeat); paintTools();
    if (shown) sayFront(true);
  });
  let moreOpen = store.get('fc.more', false);
  const moreBtn = tool('fc-more', 'More settings: reading aloud, which side first, building the cards', icon('sliders'), () => {
    moreOpen = !moreOpen; store.set('fc.more', moreOpen); paintTools();
  });
  const more = el('div', { class: 'fc-settings', dataset: { role: 'fc-settings' } });
  const tools = el('div', { class: 'fc-tools', role: 'toolbar', 'aria-label': 'How the cards are shown' }, wordsBtn, sentencesBtn, pinyinBtn, sizeBtn, repeatBtn, moreBtn);
  const stage = el('div', { class: 'fc-main' });

  function paintTools() {
    wordsBtn.setAttribute('aria-pressed', String(showWords));
    sentencesBtn.setAttribute('aria-pressed', String(showSentences));
    pinyinBtn.hidden = !(chinese || list.some((c) => HAN.test(c.text)));
    pinyinBtn.setAttribute('aria-pressed', String(pinyin));
    pinyinBtn.title = `${pinyin ? 'Hide' : 'Show'} the pinyin on the front of the cards`;
    sizeBtn.innerHTML = `<span class="fc-aa">Aa</span><span class="fc-dots">${'●'.repeat(size)}${'○'.repeat(SIZES - size)}</span>`;
    sizeBtn.title = `Size of the letters: ${size} of ${SIZES} (a click: ${(sizeUp ? size < SIZES : size === 1) ? 'bigger' : 'smaller'})`;
    sizeBtn.setAttribute('aria-label', sizeBtn.title);
    repeatBtn.innerHTML = `${icon('repeat')}${repeat ? `×${repeat}` : '∞'}`;
    repeatBtn.title = repeat ? `Read the front ${repeat === 1 ? 'once' : `${repeat} times`} (a click: ${repeat === 3 ? 'again and again' : `${repeat + 1} times`})` : 'Read the front again and again (a click: once)';
    repeatBtn.setAttribute('aria-label', repeatBtn.title);
    moreBtn.setAttribute('aria-expanded', String(moreOpen));
    more.hidden = !moreOpen;
    for (let n = 1; n <= SIZES; n++) body.classList.toggle(`fc-size-${n}`, n === size);
  }

  function setShow(w, s, changed) {
    if (!w && !s) { // (one of them stays on: the other is shown instead)
      w = changed === 'sentences'; s = changed === 'words';
    }
    showWords = w; showSentences = s;
    store.set('fc.words', w); store.set('fc.sentences', s);
    fill(false);
  }

  // ---------- The cards of the deck chosen ----------
  const card = (key, fields) => {
    if (!cache.has(key)) cache.set(key, { key, ...fields });
    return cache.get(key);
  };
  function cardsOf(d) {
    if (!d) return [];
    if (d.mine) { // (the words first, each with its sentence; then the sentences collected)
      return d.mine.filter((i) => (i.mode === 'sentence' ? showSentences : showWords))
        .sort((a, b) => (a.mode === 'sentence') - (b.mode === 'sentence') || Number(a.page) - Number(b.page) || a.a - b.a)
        .map((i) => card(`m${i.id}`, { kind: i.mode === 'sentence' ? 'sentence' : 'word', text: i.text, context: i.context,
          contextOffset: i.contextOffset, page: i.page, path: i.path, item: i, from: words.categoryOf(i.category).name }));
    }
    // Lesson by lesson: its new words (Words; with Sentences, each with its sentence under it), or its
    // sentences (Sentences alone; or Words and Sentences, for a lesson with no new words).
    const out = [];
    for (const l of d.lessons) {
      const list = l.words.length ? l.words : l.more;
      if (showWords && list.length) list.forEach((c, k) => out.push(card(`${lessonKey(l)}|w${k}`, { ...c, kind: 'word', from: l.title })));
      else if (showSentences) l.sentences.forEach((c, k) => out.push(card(`${lessonKey(l)}|s${k}`, { ...c, kind: 'sentence', from: l.title })));
    }
    return out;
  }

  function fillDecks() {
    decks = decksOf(data, words, book);
    const groups = [...new Set(decks.map((d) => d.group))];
    deckSel.replaceChildren(...groups.map((g) => el('optgroup', { label: g },
      ...decks.filter((d) => d.group === g).map((d) => el('option', { value: d.id }, d.label)))));
    const here = String(book.pages[app.idx]?.n ?? '');
    const at = (n) => book.pages.findIndex((p) => String(p.n) === String(n)); // (pages: numbers, or the disc's labels)
    const wanted = deckId || store.get(`fc.deck.${slug}`, '');
    const single = decks.filter((d) => d.lessons?.length === 1);
    const before = single.filter((d) => { const i = at(d.lessons[0].pages?.[0]); return i >= 0 && i <= app.idx; }).pop(); // (else the lesson before the page)
    deck = decks.find((d) => d.id === wanted)
      || single.find((d) => d.lessons[0].pages?.some((n) => String(n) === here)) || before
      || decks.find((d) => d.lessons) || decks[0] || null;
    if (deck) deckSel.value = deck.id;
    deckSel.hidden = !decks.length;
  }

  function choose(id) {
    deck = decks.find((d) => d.id === id) || deck;
    store.set(`fc.deck.${slug}`, deck?.id || '');
    fill(true);
  }

  /** The cards of the deck (again); keepPlace: at the card where this deck was last time. */
  function fill(keepPlace) {
    const before = shown?.item?.key;
    list = cardsOf(deck);
    missed = new Set();
    const was = store.get(`fc.at.${slug}.${deck?.id}`, 0);
    at = keepPlace ? Math.min(Math.max(0, Number(was) || 0), Math.max(0, list.length - 1))
      : Math.max(0, list.findIndex((c) => c.key === before));
    paintTools();
    draw();
  }

  // ---------- Reading aloud ----------
  const spoken = (text) => cardSpeech(text, book.language);
  const readOnce = (text, onEnd) => {
    const t = spoken(text);
    if (!t) return false;
    if (/\p{Script=Arabic}/u.test(t) && !HAN.test(t)) return speech.speakTranslation(t, 'ar', { onEnd });
    return speech.speak(t, { onEnd });
  };
  /** Read the front of the card shown, as many times as Repeat says; byHand: also when reading aloud is off. */
  function sayFront(byHand = false) {
    if (!shown || (!byHand && !store.get('cards.say', true))) return;
    const token = ++sayToken, text = shown.item.text;
    let left = repeat || Infinity;
    const once = () => {
      if (token !== sayToken || !body.isConnected) return;
      left--;
      readOnce(text, () => { if (left > 0 && token === sayToken) setTimeout(once, 700); });
    };
    speech.stop();
    once();
  }
  const stopSaying = () => { sayToken++; speech.stop(); };

  // ---------- The card ----------
  const lang = () => tr.lang || (String(book.language || 'en').startsWith('en') ? 'ar' : 'en');
  const langName = (code) => tr.langs.find((l) => l.code === code)?.name || code;
  const translating = () => app.me?.features?.translation !== false;
  /** The language the cards are translated into and kept in: the one chosen (a Chinese book: English), else none. */
  const keepLang = () => (translating() ? tr.lang : '');
  const reverse = () => store.get('cards.front', 'en') === 'tr';
  /** A word's sentence: the one printed after it in the book, or the sentence it was taken from. */
  const exampleOf = (c) => (c.kind !== 'word' ? '' : exampleText(c));
  /** The sentence, the word in it marked. */
  function marked(s, w, from = 0) {
    const low = s.toLocaleLowerCase(), word = w.toLocaleLowerCase();
    let k = low.indexOf(word, Math.max(0, (from || 0) - 1));
    if (k < 0) k = low.indexOf(word);
    return k < 0 || !w ? s : [s.slice(0, k), el('mark', {}, s.slice(k, k + w.length)), s.slice(k + w.length)];
  }
  /** The translation of a word's sentence (kept by the server, like every translation). */
  function exampleBack(c, ex) {
    if (app.me?.features?.translation === false) return Promise.resolve('');
    if (c.item) return words.translation(c.item, 'context').catch(() => '');
    const code = lang();
    if (c.exampleTr?.[code]) return Promise.resolve(c.exampleTr[code]); // (kept with the card)
    c.exampleAnswers ??= new Map();
    if (!c.exampleAnswers.has(code)) {
      const p = tr.request(book.slug, c.examplePath || c.path, [[ex]], { lang: code }).then((d) => d.translations?.[0]?.[0] || '');
      p.catch(() => c.exampleAnswers.delete(code));
      c.exampleAnswers.set(code, p);
    }
    return c.exampleAnswers.get(code).catch(() => '');
  }
  const hear = (text, code = null) => {
    const b = el('button', { class: 'icon-btn small', type: 'button', title: 'Listen', 'aria-label': 'Listen', html: icon('volume') });
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      if (code) speech.speakTranslation(text, code); else if (text === shown?.item.text) sayFront(true); else readOnce(text);
    });
    return b;
  };

  async function draw() {
    stopSaying();
    flipped = false;
    if (building) return;
    if (!deck) { empty(); return; }
    if (!list.length) {
      shown = null;
      const what = showWords && showSentences ? 'words or sentences' : showWords ? 'new words' : 'new sentences';
      stage.replaceChildren(el('p', { class: 'hint fc-none' }, `No ${what} in this part of the book.`,
        showWords && showSentences ? '' : ` Press ${showWords ? 'Sentences' : 'Words'} above to see the ${showWords ? 'sentences' : 'words'}.`));
      return;
    }
    if (at >= list.length) { finish(); return; }
    store.set(`fc.at.${slug}.${deck.id}`, at);
    const c = list[at];
    const han = HAN.test(c.text);
    const reading = () => c.pronunciation || c.reading || '';
    // The front: the word, its pinyin under it; with Sentences, its sentence (and that one's pinyin) under them.
    const text = el('div', { class: 'fc-text', dir: 'auto' }, c.text, hear(c.text));
    const pinyinFront = el('div', { class: 'fc-pinyin', dir: 'auto', hidden: !(pinyin && han) }, reading());
    const ex = showSentences ? exampleOf(c) : '', exHan = HAN.test(ex);
    const exPinyin = ex ? el('div', { class: 'fc-pinyin fc-example-pinyin', dir: 'auto', hidden: !(pinyin && exHan) }, c.exampleReading || '') : null;
    const exFront = ex ? el('div', { class: 'fc-example', dataset: { role: 'fc-example' } },
      el('div', { class: 'fc-example-text', dir: 'auto' }, el('span', {}, marked(ex, c.text, c.example ? 0 : c.contextOffset)), hear(ex)), exPinyin) : null;
    const meta = el('div', { class: 'fc-meta' }, `${c.from} · ${c.kind}${c.page ? ` · p.${c.page}` : ''}${known.has(c.key) ? ' · ✓' : ''}`);
    // The back: the meaning or translation, the pinyin, and the translation of the sentence.
    const meaning = el('div', { class: 'fc-tr', dir: 'auto' }, c.item && !tr.lang ? 'Choose a language in Settings → Translation' : '…');
    const pinyinBack = el('div', { class: 'fc-pinyin', dir: 'auto', hidden: !han }, reading());
    const exBack = ex ? el('div', { class: 'fc-example-tr', dir: 'auto', dataset: { role: 'fc-example-tr' } }, '…') : null;
    const front = el('div', { class: 'fc-face fc-front' }, ...(reverse() ? [meaning, exBack, meta] : [text, pinyinFront, exFront, meta]),
      el('div', { class: 'fc-hint' }, 'Click to turn over'));
    const back = el('div', { class: 'fc-face fc-back' }, ...(reverse() ? [text, pinyinBack, exFront] : [meaning, pinyinBack, exBack]));
    const face = el('div', { class: `fc-card ${c.kind}`, role: 'button', tabindex: '0', 'aria-pressed': 'false', title: 'Turn the card over (Space)', dataset: { role: 'fc-card' } },
      el('div', { class: 'fc-inner' }, front, back));
    face.addEventListener('click', flip);
    shown = { item: c, face };
    const prev = el('button', { class: 'fc-nav', type: 'button', title: 'The card before (←)', 'aria-label': 'The card before', disabled: at === 0, html: icon('left') });
    const next = el('button', { class: 'fc-nav', type: 'button', title: 'The card after (→)', 'aria-label': 'The card after', html: icon('right') });
    prev.addEventListener('click', () => go(at - 1));
    next.addEventListener('click', () => go(at + 1));
    const again = el('button', { class: 'btn', type: 'button', dataset: { role: 'cards-again' } }, '✗ Again (1)');
    const knew = el('button', { class: 'btn primary', type: 'button', dataset: { role: 'cards-knew' } }, '✓ I knew it (2)');
    again.addEventListener('click', () => answer(false));
    knew.addEventListener('click', () => answer(true));
    const done = list.filter((x) => known.has(x.key)).length;
    stage.replaceChildren(...[buildHint(),
      el('div', { class: 'fc-top' },
        el('progress', { class: 'fc-bar', max: list.length, value: at + 1, 'aria-label': 'How far you are in this part', dataset: { role: 'fc-bar' } }),
        el('span', { class: 'fc-progress', dataset: { role: 'fc-progress' } }, `Card ${at + 1} of ${list.length} · ${done} known`)),
      el('div', { class: 'fc-stage' }, prev, face, next),
      el('div', { class: 'rec-buttons fc-buttons' }, again, knew)].filter(Boolean));
    fit();
    face.focus({ preventScroll: true });
    if (!reverse()) sayFront();
    if (ex) {
      exampleBack(c, ex).then((t) => { if (exBack.isConnected) exBack.textContent = t || ''; });
      if (exHan && !c.exampleReading) { // (cards built before their pinyin was kept, or words collected)
        pinyinOf([ex]).then((m) => { c.exampleReading = m.get(ex) || ''; if (exPinyin.isConnected) exPinyin.textContent = c.exampleReading; }).catch(() => {});
      }
    }
    // The back: the book's meaning, or the translation kept with the card (else asked for now). If the
    // translator fails, the card says why, with Try again.
    const fillBack = async () => {
      let result = '', failed = null;
      if (c.item) {
        if (tr.lang) result = await words.translation(c.item).catch(() => '');
      } else {
        await fillBacks([c], app, book, lang()).catch((e) => { failed = e; });
        result = c.meaning || c.answers?.get(lang()) || '';
      }
      if (shown?.item !== c || !face.isConnected) return false;
      if (!(c.item && !tr.lang)) {
        meaning.textContent = result || (tr.offlineOnly ? 'Not saved offline yet' : 'No translation yet.');
        if (!result && !tr.offlineOnly && (failed || !translating())) { // (why, in small letters: it is not a translation)
          meaning.replaceChildren(el('span', { class: 'fc-tr-fail' }, failed ? `Not translated: ${failed.message}` : 'Translations are not part of your plan.'));
          if (failed) {
            const again = el('button', { class: 'link-btn', type: 'button', dataset: { role: 'fc-tr-again' } }, 'Try again');
            again.addEventListener('click', (e) => { e.stopPropagation(); meaning.textContent = '…'; fillBack(); });
            meaning.append(again);
          }
        }
      }
      if (result && !c.meaning && !c.item) meaning.append(el('small', { class: 'fc-made', title: 'Translated by the app, not printed in the book' }, ' *'));
      pinyinFront.textContent = pinyinBack.textContent = reading();
      return true;
    };
    if (!(await fillBack())) return;
    if (reverse()) setTimeout(() => sayFront(), 0);
  }

  /** A word too long for the card at this size: smaller letters (a word is never broken in two). */
  function fit() {
    for (const t of shown?.face.querySelectorAll('.fc-card.word .fc-text') || []) {
      t.style.fontSize = '';
      let px = parseFloat(getComputedStyle(t).fontSize);
      while (t.scrollWidth > t.clientWidth + 1 && px > 14) { px -= 2; t.style.fontSize = `${px}px`; }
    }
  }

  function flip() {
    if (!shown) return;
    flipped = !flipped;
    shown.face.classList.toggle('flipped', flipped);
    shown.face.setAttribute('aria-pressed', String(flipped));
    if (flipped && reverse()) sayFront();
  }
  function go(to) {
    if (!list.length || to < 0) return;
    at = to;
    draw();
  }
  function answer(ok) {
    const c = list[at];
    if (!c || !shown) return;
    if (ok) known.add(c.key); else { known.delete(c.key); missed.add(c.key); list.splice(Math.min(at + 4, list.length), 0, c); }
    store.set(knownKey, [...known].slice(-5000));
    if (c.item) {
      fetch(`/api/words/${c.item.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ known: ok }) })
        .then((r) => (r.ok ? r.json() : null)).then((saved) => saved && Object.assign(c.item, saved)).catch(() => {});
    }
    go(at + 1);
  }
  function finish() {
    stopSaying();
    shown = null;
    store.set(`fc.at.${slug}.${deck.id}`, 0); // (next time: from the start)
    const again = el('button', { class: 'btn', type: 'button' }, 'From the start');
    again.addEventListener('click', () => { at = 0; fill(false); });
    const wrong = [...new Set(list.filter((c) => missed.has(c.key)))];
    const practise = el('button', { class: 'btn primary', type: 'button', disabled: !wrong.length }, `Practise the ${wrong.length} I missed`);
    practise.addEventListener('click', () => { list = wrong; missed = new Set(); at = 0; draw(); });
    const back = el('button', { class: 'btn', type: 'button', title: 'Back to the last card (←)', dataset: { role: 'cards-back' }, html: `${icon('left')}The last card` });
    back.addEventListener('click', () => go(list.length - 1));
    stage.replaceChildren(el('div', { class: 'fc-done' }, el('h3', {}, 'All done!'),
      el('p', {}, `${list.filter((c) => known.has(c.key)).length} of ${list.length} known.`),
      el('div', { class: 'rec-buttons' }, back, again, wrong.length ? practise : null)));
    (wrong.length ? practise : again).focus();
  }

  // ---------- No cards yet; building them ----------
  /** Above the collected words of a book whose own flashcards are not built yet: Build (its owner). */
  function buildHint() {
    if (!mayBuild) return null;
    const old = data?.lessons?.length && (data.version || 1) < 2;
    if (data?.lessons?.length && !old) { // (built: the cards not translated into this language yet)
      const code = keepLang();
      if (!code || data.translated?.includes(code)) return null;
      const left = untranslated(data.lessons, code).length;
      if (!left) return null;
      const t = el('button', { class: 'link-btn', type: 'button', dataset: { role: 'translate-cards' } }, 'Translate them now');
      t.addEventListener('click', () => complete());
      return el('p', { class: 'hint fc-build-hint', dataset: { role: 'fc-tr-hint' } }, `${left} cards are not translated into ${langName(code)} yet. `, t);
    }
    const b = el('button', { class: 'link-btn', type: 'button', dataset: { role: old ? 'rebuild-cards' : 'build-cards' } }, old ? 'Build them again' : 'Build them from the book');
    b.addEventListener('click', () => build());
    return el('p', { class: 'hint fc-build-hint' }, old
      ? 'These flashcards were built before their pinyin, their translations and the sentence of each word were kept with them. ' : 'The book’s own flashcards are not built yet. ', b);
  }
  function empty() {
    shown = null;
    const lines = [el('p', { class: 'fc-none-title' }, 'No flashcards for this book yet.')];
    if (mayBuild) {
      const b = el('button', { class: 'btn primary', type: 'button', dataset: { role: 'build-cards' }, html: `${icon('cards')}Build the flashcards from the book` });
      b.addEventListener('click', () => build());
      lines.push(el('p', { class: 'hint' }, 'The app reads every page once and makes the new words and new sentences of each unit and lesson. They are kept on the server, for everyone who reads this book.'), b);
    } else {
      lines.push(el('p', { class: 'hint' }, 'The owner of the book makes them. Meanwhile you can collect words: the bookmark button at the top (N), then click words or sentences on the page.'));
    }
    stage.replaceChildren(el('div', { class: 'fc-none' }, ...lines));
  }

  /** The screen while building or translating, with Stop: {progress(text, fraction)}. */
  function working(title, first) {
    const status = el('p', { role: 'status', class: 'fc-building', dataset: { role: 'fc-working' } }, first);
    const bar = el('progress', { max: 1, value: 0 });
    const stop = el('button', { class: 'btn small', type: 'button' }, 'Stop');
    stop.addEventListener('click', () => building?.abort());
    stage.replaceChildren(el('div', { class: 'fc-none' }, el('p', { class: 'fc-none-title' }, title), status, bar, stop));
    return { progress: (text, f) => { status.textContent = text; bar.value = f; } };
  }

  /** Keep the flashcards on the server (replacing those kept before): what was kept. */
  async function save(cards) {
    const r = await fetch(`/api/cards/${encodeURIComponent(slug)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cards) });
    const saved = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(saved.error || 'The flashcards could not be saved.');
    built.set(slug, Promise.resolve(saved));
    data = saved;
    cache.clear();
    return saved;
  }

  /**
   * Translate the cards not translated into the reader's language yet, and make the pinyin missing; then keep
   * them on the server with the cards (for everyone, not asked for again). Stopped or failed: what was done is
   * kept. A sentence saying how it went.
   */
  async function translateAll(w) {
    const code = keepLang(), name = langName(code);
    if (!code) return '';
    let result = null;
    try {
      if (chinese) { w.progress('Making the pinyin…', 0); await addPinyin(data.lessons, building.signal); }
      result = await translateCards(data.lessons, { tr, slug, lang: code, signal: building.signal, progress: w.progress });
    } catch (e) {
      if (e.name !== 'AbortError') throw e;
    }
    if (result && !result.error) data.translated = [...new Set([...(data.translated || []), code])];
    w.progress('Saving the translations on the server…', 1);
    await save(data);
    const left = untranslated(data.lessons, code).length;
    if (!result) return `Stopped: ${left} cards are not translated into ${name} yet. Press “Translate them now” to go on.`;
    if (result.error) return `${left} cards are not translated into ${name} yet: ${result.error.message}`;
    return left ? `Translated into ${name}. The translator gave nothing for ${left} cards.` : `Every card is translated into ${name}.`;
  }

  async function build() {
    if (building) return;
    if (data?.lessons?.length && !confirm('Build the flashcards again from the book? The cards built before are replaced.')) return;
    stopSaying();
    building = new AbortController();
    const w = working('Building the flashcards…', 'Checking the contents…');
    let said = '';
    try {
      const made = await buildBook(book, { signal: building.signal, printed: store.get(`fc.printed.${slug}`, false), progress: w.progress });
      w.progress('Saving them on the server…', 1);
      const saved = await save(made);
      const wc = saved.lessons.reduce((n, l) => n + l.words.length + l.more.length, 0), s = saved.lessons.reduce((n, l) => n + l.sentences.length, 0);
      said = `Flashcards built: ${saved.lessons.length} lessons, ${wc} words, ${s} sentences.`;
      said += ` ${await translateAll(w)}`;
    } catch (e) {
      if (e.name !== 'AbortError') said = `${said} ${e.message}`;
    } finally {
      building = null;
    }
    if (said.trim()) toast(said.trim());
    fillDecks();
    paintSettings();
    fill(true);
  }

  /** The cards built: their translations into the reader's language (and pinyin) finished, and kept. */
  async function complete() {
    if (building || !data?.lessons?.length) return;
    stopSaying();
    building = new AbortController();
    const w = working(`Translating the flashcards into ${langName(keepLang())}…`, 'Starting…');
    let said = '';
    try {
      said = await translateAll(w);
    } catch (e) {
      if (e.name !== 'AbortError') said = e.message;
    } finally {
      building = null;
    }
    if (said) toast(said);
    fillDecks();
    paintSettings();
    fill(true);
  }

  // ---------- More settings (⚙) ----------
  function paintSettings() {
    const say = el('input', { type: 'checkbox', checked: store.get('cards.say', true) });
    say.addEventListener('change', () => { store.set('cards.say', say.checked); if (!say.checked) stopSaying(); });
    const side = (value, label) => {
      const b = el('button', { type: 'button', role: 'radio', 'aria-checked': String(store.get('cards.front', 'en') === value) }, label);
      b.addEventListener('click', () => { store.set('cards.front', value); paintSettings(); draw(); });
      return b;
    };
    const parts = [
      el('label', { class: 'check' }, say, 'Read the front aloud when a card is shown'),
      el('div', { class: 'fc-setting' }, el('span', {}, 'Show first'),
        el('div', { class: 'seg small', role: 'radiogroup', 'aria-label': 'Show first' }, side('en', 'The book’s text'), side('tr', 'The translation'))),
      el('p', { class: 'hint' }, tr.lang ? `The back: the meaning printed in the book, or a translation into ${tr.name || tr.lang} (* translated by the app).`
        : 'The back: the meaning printed in the book. For a translation into your language choose it in Settings → Translation.'),
    ];
    if (mayBuild) {
      const lessons = data?.lessons || [];
      const when = data?.built ? new Date(data.built * 1000).toLocaleDateString() : '';
      const b = el('button', { class: 'btn small', type: 'button', dataset: { role: 'rebuild-cards' }, html: `${icon('cards')}${lessons.length ? 'Build again from the book' : 'Build from the book'}` });
      b.addEventListener('click', () => build());
      const checks = lessons.flatMap((l) => l.checks.map((c) => ({ ...c, title: l.title })));
      const printed = book.library && book.kind === 'pdf' ? (() => {
        const box = el('input', { type: 'checkbox', checked: store.get(`fc.printed.${slug}`, false) });
        box.addEventListener('change', () => store.set(`fc.printed.${slug}`, box.checked));
        return el('label', { class: 'check' }, box, 'Build from the original PDF text (not the corrected page text)');
      })() : null;
      const code = keepLang(), left = lessons.length && code ? untranslated(lessons, code).length : 0;
      const t = lessons.length && code ? el('button', { class: 'btn small', type: 'button', dataset: { role: 'translate-cards' }, disabled: !left,
        title: 'Translate every card into this language once; the translations are kept with the cards, for everyone',
        html: `${icon('languages')}Translate the cards into ${langName(code)}` }) : null;
      t?.addEventListener('click', () => complete());
      parts.push(el('div', { class: 'fc-build' },
        el('strong', {}, 'The book’s flashcards'),
        el('p', { class: 'hint' }, lessons.length ? `Built ${when}: ${lessons.length} lessons. They are kept on the server for everyone who reads this book. After correcting pages or the Contents, build them again.`
          : 'Not built yet.'),
        printed, b,
        t ? el('p', { class: 'hint', dataset: { role: 'fc-tr-left' } }, left ? `${left} cards are not translated into ${langName(code)} yet. Building translates them too; another language: choose it in Settings → Translation, then press this.`
          : `Every card is translated into ${langName(code)}.`) : null, t,
        checks.length ? el('details', { class: 'fc-checks' }, el('summary', {}, `Pages to check (${checks.length})`),
          ...checks.slice(0, 200).map((c) => {
            const go = el('button', { class: 'link-btn', type: 'button' }, `p.${c.page} · ${c.title}: ${c.reason}`);
            go.addEventListener('click', () => { closeDialog(); app.go(book.id, c.page); });
            return go;
          })) : null));
    }
    more.replaceChildren(...parts.filter(Boolean));
  }

  // ---------- Keys: Space turns over, ← →, 1 Again, 2 I knew it ----------
  const dialog = $('#media-dialog');
  const keys = (e) => {
    if (!body.isConnected || e.target.closest?.('input, select, textarea')) return;
    if (!shown) { // (the end: ← goes back to the last card)
      if (e.key === 'ArrowLeft' && list.length && stage.querySelector('.fc-done')) { e.preventDefault(); go(list.length - 1); }
      return;
    }
    const act = { ' ': flip, Enter: flip, ArrowLeft: () => go(at - 1), ArrowRight: () => go(at + 1), 1: () => answer(false), 2: () => answer(true) }[e.key];
    if (!act || ((e.key === 'Enter' || e.key === ' ') && e.target.closest?.('button, summary'))) return; // (a button's own key)
    e.preventDefault();
    act();
  };
  dialog.addEventListener('keydown', keys);
  body.append(el('div', { class: 'fc-head' }, deckSel, tools), more, stage);
  paintTools();
  paintSettings();
  stage.replaceChildren(el('p', { class: 'hint fc-none' }, 'Loading the flashcards…'));
  openDialog('Flashcards', body, () => { building?.abort(); stopSaying(); dialog.removeEventListener('keydown', keys); });
  fetchCards(book).catch(() => ({ lessons: [], built: null })).then((d) => {
    if (!body.isConnected) return;
    data = d;
    fillDecks();
    paintSettings();
    fill(true);
  });
}
