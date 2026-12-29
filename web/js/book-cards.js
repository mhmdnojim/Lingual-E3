import { el } from './util.js';
import { contentsOf } from './contents.js';
import { closeDialog } from './media.js';
import { cardPage, groupLessons, extractLesson, cardSpeech } from './lesson-cards.js';

const button = (label, onclick, kind = '') => el('button', { class: 'btn small ' + kind, type: 'button', onclick }, label);
const option = (value, label) => el('option', { value }, label);
const hint = text => el('p', { class: 'hint' }, text);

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
    progress(pages.length);
  }
  return pages;
}

const sets = [
  ['numbered', 'Numbered vocabulary by index', l => l.numbered],
  ['vocabulary', 'Lesson vocabulary', l => [...l.listed, ...l.extra]],
  ['focus', 'New sentences or dialogue', l => l.focus],
  ['targets', 'Listed vocabulary only', l => l.listed],
  ['words', 'Every word, including repeats', l => [...l.targets, ...l.words]],
  ['sentences', 'Every sentence', l => l.sentences],
  ['all', 'All words and sentences', l => [...l.targets, ...l.words, ...l.sentences]],
];

function report(lesson, go) {
  const { title, unit, targets, sentences, words, extra, checks, focus, origin } = lesson;
  const { entries, sentences: lines, tokens } = lesson.inventory;
  const inventory = entries + tokens + lines + lesson.unresolved;
  const ready = targets.length + sentences.length + words.length;
  const held = words.length + targets.length - lesson.listed.length - extra.length, other = sentences.length - focus.length;
  return el('details', { class: 'bc-report' },
    el('summary', {}, [unit !== title && unit, title].filter(Boolean).join(' · '),
      el('small', {}, ready + ' / ' + inventory + ' ready' + (checks.length ? ' · ' + checks.length + ' [CHECK]' : ''))),
    hint('Step 1 found ' + entries + ' listed entries, ' + tokens + ' word occurrences in the text and '
      + lines + ' sentences, plus ' + lesson.unresolved + ' missing or unreadable items. Pages without text have an unknown count.'),
    hint('Step 2 built ' + ready + ' cards. ' + (ready === inventory ? 'Counts match the detected text.' :
      (inventory - ready) + ' items need review before a card can be made. Follow the [CHECK] links below.')),
    lesson.recovered ? hint(lesson.recovered + ' entries were recovered from the printed vocabulary index.') : null,
    lesson.numbered.length ? hint('The numbered set has ' + lesson.numbered.length + ' cards, one per number. The other ' +
      (entries - lesson.numbered.length) + ' unnumbered, repeated or conflicting entries remain in Every word.') : null,
    hint('Lesson vocabulary adds ' + extra.length + ' distinct words from the text to the listed vocabulary. '
      + held + ' repeated or already listed words remain in Every word. ' + origin + ' supplies ' + focus.length
      + ' sentence cards. ' + other + ' other sentences remain in Every sentence.'),
    checks.map(c => button('[CHECK] p.' + c.page + ' · ' + c.reason, () => go(c.page), 'bc-check')));
}

// Use the existing contextual translation and pinyin services only for missing fields.
// Printed notes are displayed as supplied and never sent to speech.
async function fillBacks(batch, app, book, lang) {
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

export async function bookCards(owner, book, body, back, signal, printed = false) {
  const app = owner.app;
  const status = el('p', { role: 'status' }, 'Checking the contents…');
  const bar = el('progress', { max: book.pages.length, value: 0 });
  const cancel = button('Back to collected cards', back);
  body.replaceChildren(cancel, status, bar);
  const current = () => !signal.aborted && app.book === book;
  try {
    const contents = await contentsOf(book);
    if (!current()) return;
    const pages = await readBook(book, signal, n => {
      status.textContent = 'Reading saved text · ' + n + ' of ' + book.pages.length + ' pages';
      bar.value = n;
    }, printed);
    if (!current()) return;
    const lessons = groupLessons(pages, printed && !contents.saved ? null : contents);
    if (!lessons.length) throw new Error('No pages found in this book.');
    const data = [];
    for (const lesson of lessons) {
      status.textContent = 'Building cards · ' + lesson.title;
      if (lesson.id % 5 === 0) await new Promise(resolve => setTimeout(resolve, 0));
      if (!current()) return;
      data.push(extractLesson(lesson, book.language || 'en'));
    }
    show(data);
  } catch (e) {
    if (current()) { bar.remove(); status.textContent = e.message; }
  }

  function show(data) {
    const tr = app.translator, here = book.pages[app.idx]?.n;
    const scopes = [{ title: 'Whole book', list: data }];
    const units = [...new Set(data.map(l => l.unit).filter(Boolean))];
    for (const u of units) scopes.push({ title: u, list: data.filter(l => l.unit === u) });
    const firstLesson = scopes.length;
    for (const l of data) scopes.push({ title: [l.unit !== l.title && l.unit, l.title].filter(Boolean).join(' · ') + ' · p.' + l.pages[0].n, list: [l] });
    const choose = label => el('select', { class: 'select', 'aria-label': label });
    const scope = choose('Unit or lesson'), kind = choose('Card set'), language = choose('Missing translations');
    scope.append(option(0, 'Whole book'));
    if (units.length) scope.append(el('optgroup', { label: 'Units' }, ...units.map((u, i) => option(i + 1, u))));
    scope.append(el('optgroup', { label: 'Lessons' }, ...data.map(l => option(firstLesson + l.id, scopes[firstLesson + l.id].title))));
    const at = data.find(l => l.pages.some(p => p.n === here));
    scope.value = String(at ? firstLesson + at.id : 0);
    const from = ({ 'zh-Hans': 'zh-CN', 'zh-Hant': 'zh-TW' })[book.language] || book.language || 'en';
    const languages = tr.langs.length ? tr.langs : [{ code: 'ar', name: 'Arabic' }, { code: 'en', name: 'English' }];
    for (const l of languages) if (l.code !== from) language.append(option(l.code, l.name));
    const preferred = tr.lang || (from === 'en' ? 'ar' : 'en');
    if (Array.from(language.options).some(o => o.value === preferred)) language.value = preferred;
    const go = page => { closeDialog(); app.go(book.id, page); };
    const audit = el('details', { class: 'bc-audit' });
    const list = el('ol', { class: 'cards-list bc-list' });
    const more = button('Show more', () => append());
    const footer = el('div', { class: 'bc-nav' });
    const summary = el('div', { class: 'bc-summary' });
    const start = button('', () => {
      const lang = language.value;
      const session = {
        title: scopes[Number(scope.value)].title,
        backOf: async item => {
          await fillBacks([item], app, book, lang).catch(() => {});
          return { meaning: item.meaning || item.answers?.get(lang), pronunciation: item.pronunciation || item.reading };
        },
        label: item => data[item.lesson].title,
        spoken: text => cardSpeech(text, book.language),
      };
      owner.practice(cards, { back: () => { owner.cardKeys = null; document.querySelector('#md-body').replaceChildren(body); }, book, session });
    }, 'primary');
    const field = (name, control) => el('label', { class: 'field' }, name, control);
    const all = button('Whole book', () => { scope.value = '0'; refresh(); });
    const switchSource = book.library && book.canEdit && book.kind === 'pdf' ?
      button(printed ? 'Use saved page text' : 'Try original PDF text', () => bookCards(owner, book, body, back, signal, !printed)) : null;
    const feedback = el('div', { class: 'hint', role: 'status' });
    let preparing = false, stop = false;
    const prepare = button('Prepare answers', async () => {
      if (preparing) { stop = true; return; }
      preparing = true; stop = false;
      prepare.textContent = 'Stop preparing';
      const controls = [scope, kind, language, all, start, switchSource].filter(Boolean);
      controls.forEach(c => { c.disabled = true; });
      const lang = language.value, missing = new Set();
      let i = 0;
      try {
        while (current() && !stop && i < cards.length) {
          feedback.textContent = 'Preparing ' + (i + 1) + ' of ' + cards.length + '…';
          const batch = [];
          let chars = 0;
          for (const c of cards.slice(i, i + 24)) {
            if (batch.length && (c.path !== cards[i].path || chars + c.text.length > 4500)) break;
            batch.push(c);
            chars += c.text.length;
          }
          await fillBacks(batch, app, book, lang);
          for (const c of batch) if (!c.meaning && !c.answers?.get(lang)) missing.add(c.page);
          i += batch.length;
        }
        feedback.replaceChildren((stop ? 'Stopped. ' : '') + i + ' of ' + cards.length + ' processed. ',
          ...[...missing].map(n => button('[CHECK] p.' + n + ' · Missing translation', () => go(n))));
      } catch (e) {
        feedback.textContent = i + ' processed. ' + e.message;
      } finally {
        preparing = false;
        controls.forEach(c => { c.disabled = false; });
        prepare.textContent = 'Prepare answers';
      }
    });
    body.replaceChildren(el('div', { class: 'bc-nav' }, cancel, all),
      el('h3', {}, 'Cards from the book'),
      hint(printed ? 'Using original PDF lines, with saved text for scans. This view ignores corrections on pages with PDF text.' :
        'Built from saved page text. Correct flagged pages, then rebuild. Adjust lesson starts in Contents.'),
      switchSource,
      field('Unit or lesson', scope), summary, audit, field('Card set', kind),
      field('Missing translations', language),
      hint('An * marks generated help. Keep printed answers and fill gaps with the translation service as you study or prepare the selected set now. Audio plays on demand.'),
      prepare, feedback,
      owner.setting('cards.say', 'Read the front aloud'), el('div', { class: 'rec-buttons cards-start' }, start), list, footer);
    let cards, shown;
    function append() {
      for (const item of cards.slice(shown, shown + 60)) {
        list.append(el('li', {}, item.number ? el('small', {}, item.number) : null,
          el('span', { class: 'cards-text ' + item.mode, dir: 'auto' }, item.text), item.section === 'index' ? el('small', {}, 'Index') : null,
          button('p.' + item.page, () => go(item.page))));
      }
      shown += 60;
      footer.replaceChildren(...(shown < cards.length ? [more] : []));
    }
    function refresh() {
      const chosen = scopes[Number(scope.value)].list;
      const count = fn => chosen.reduce((n, l) => n + fn(l), 0);
      summary.replaceChildren(...[['Vocabulary', l => l.listed.length + l.extra.length], ['Sentences', l => l.focus.length],
        ['[CHECK]', l => l.checks.length]].map(([label, fn]) => el('div', {}, el('strong', {}, count(fn).toLocaleString()), label)));
      audit.replaceChildren(el('summary', {}, 'Lesson counts and checks'), ...chosen.map(l => report(l, go)));
      const was = kind.value;
      const available = sets.filter(([id]) => id !== 'numbered' || chosen.some(l => l.numbered.length));
      kind.replaceChildren(...available.map(([id, label, pick]) => option(id, label + ' (' + count(l => pick(l).length).toLocaleString() + ')')));
      if (available.some(([id]) => id === was)) kind.value = was;
      update();
    }
    function update() {
      cards = scopes[Number(scope.value)].list.flatMap(sets.find(([id]) => id === kind.value)[2]);
      shown = 0;
      start.textContent = 'Practice ' + cards.length.toLocaleString() + ' cards';
      start.disabled = !cards.length;
      prepare.disabled = !cards.length;
      feedback.replaceChildren();
      list.replaceChildren(); list.scrollTop = 0; append();
    }
    scope.onchange = refresh;
    kind.onchange = update;
    language.onchange = () => feedback.replaceChildren();
    refresh();
  }
}
