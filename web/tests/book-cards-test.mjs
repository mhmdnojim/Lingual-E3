// Flashcards (js/flashcards.js, js/book-cards.js, cards.py): the owner builds them once from the book and they
// are kept on the server; the window opens on the card, with the unit or lesson above it and the icons beside
// it: Words, Sentences, Pinyin, the four sizes, Repeat, and ⚙ (the other settings, folded). Words and
// Sentences: each word with its sentence under it (a lesson with no new words: its sentences); Sentences
// alone: the sentences. The pinyin is made once and kept; it is under the word. The translation is on the
// back. A bar shows how far; from the end, back to the last card. What was chosen is remembered.
import assert from 'node:assert/strict';
process.env.PORT ||= '18767';
const { startServer, stopServer, openBrowser, gotoPage, sleep } = await import('./harness.mjs');
const server = await startServer();
let browser;
try {
  const opened = await openBrowser({ width: 1280, height: 850 });
  browser = opened.browser;
  const page = opened.page;
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const deck = '[data-role=fc-deck]';
  const build = '[data-role=build-cards]';
  const front = () => page.$eval('.fc-front .fc-text', e => e.firstChild.textContent);
  const pressed = role => page.$eval(`[data-role=${role}]`, b => b.getAttribute('aria-pressed'));

  // 1. The original disc: none built yet; Build reads every page; the cards are kept on the server.
  await gotoPage(page, '#/1705/10');
  await page.click('#btn-cards');
  await page.waitForSelector(build, { timeout: 10000 });
  await page.click(build);
  await page.waitForSelector('.fc-card', { timeout: 60000 });
  assert.ok((await page.$$eval(deck + ' optgroup option', list => list.length)) > 2, 'the units and lessons are listed above the card');
  const kept = await page.evaluate(() => fetch('/api/cards/BO-ff57d1a56e6bf').then(r => r.json()));
  assert.ok(kept.lessons.length > 2 && kept.built > 0, 'kept on the server');
  assert.ok(kept.lessons.some(l => l.words.length || l.more.length) && kept.lessons.some(l => l.sentences.length));
  assert.equal(kept.version, 2);
  assert.equal(await page.$eval('[data-role=fc-settings]', e => e.hidden), true, 'the other settings are folded');
  await page.click('#md-close');

  // 2. An uploaded book (made up), on a phone.
  await page.setViewport({ width: 390, height: 844, isMobile: true });
  await gotoPage(page, '#/1705/10');
  const doc = (...texts) => ({
    words: texts.map((s, i) => [1, 1, 10, 10, s, i, 0]),
    blocks: texts.map((_, i) => [i, i + 1]), clause: [], sent: texts.map((_, i) => [i, i + 1]),
  });
  const sources = { p1: doc('Unit 1', 'Lesson 1', 'Target words', '1. 不同 bù tóng different', '3. 爱情', 'Dialogue', '我们不同。', '你好！'),
    p2: doc('Lesson 2', 'New sentences', '你好吗？', 'Dialogue', '我很好。') };
  let stored = null, puts = 0, gets = 0, pinyinAsked = 0, translateAsked = 0, refuse = false;
  const syllable = { 不: 'bù', 同: 'tóng', 爱: 'ài', 情: 'qíng', 我: 'wǒ', 们: 'men', 你: 'nǐ', 好: 'hǎo', 吗: 'ma', 很: 'hěn' };
  await page.setRequestInterception(true);
  page.on('request', r => {
    const path = new URL(r.url()).pathname;
    if (path === '/api/cards/L1234567890') {
      if (r.method() === 'PUT') { puts++; stored = { ...JSON.parse(r.postData()), built: 1767000000 }; } else gets++;
      return r.respond({ contentType: 'application/json', body: JSON.stringify(stored || { lessons: [], built: null }) }).catch(() => {});
    }
    if (path.endsWith('/pinyin')) pinyinAsked++;
    if (path.endsWith('/translate') || path.endsWith('/translate-word')) {
      translateAsked++;
      if (refuse) return r.respond({ status: 502, contentType: 'application/json', body: JSON.stringify({ error: 'The translator refused.' }) }).catch(() => {});
    }
    const data = path.endsWith('/texts') ? sources : path.endsWith('/contents') ? { items: [], saved: false }
      : path.endsWith('/translate') ? { translations: JSON.parse(r.postData()).paragraphs.map(p => p.map(() => 'mock meaning')) }
      : path.endsWith('/translate-word') ? { translations: JSON.parse(r.postData()).items.map(() => 'mock word'), wordContext: true }
      : path.endsWith('/pinyin') ? { pinyin: JSON.parse(r.postData()).texts.map(t => [...t].map(ch => syllable[ch] || '')) } : null;
    if (data) r.respond({ contentType: 'application/json', body: JSON.stringify(data) }).catch(() => {});
    else r.continue().catch(() => {});
  });
  const open = () => page.evaluate(() => {
    localStorage.setItem('aef3.cards.say', 'false');
    const app = window.aef;
    app.idx = 0;
    app.book = { id: 'L1234567890', slug: 'L1234567890', language: 'zh-Hans', library: true, canEdit: true, pages: [1, 2].map(n => ({ n: String(n), path: 'p' + n })) }; // (a book uploaded: its pages' numbers are labels)
    app.translator.setBook(app.book);
    app.words.openCards();
  });
  await open();
  await page.waitForSelector(build, { timeout: 5000 });
  await page.click(build);
  await page.waitForSelector('.fc-card', { timeout: 10000 }).catch(async e => {
    console.error(errors, await page.evaluate(() => document.querySelector('#md-body').innerText.slice(0, 300)));
    throw e;
  });
  assert.equal(puts, 2, 'kept when built, then again with their translations');
  assert.deepEqual(stored.lessons.map(l => [l.unit, l.title, l.words.map(w => w.text), l.sentences.map(s => s.text)]),
    [['Unit 1', 'Lesson 1', ['不同', '爱情'], ['我们不同。', '你好！']], ['Unit 1', 'Lesson 2', [], ['你好吗？']]]);
  // Kept with the cards: the sentence of each word and the pinyin (made once, not asked for again).
  assert.equal(stored.version, 2);
  const [w1, w2] = stored.lessons[0].words;
  assert.deepEqual([w1.pronunciation, w1.reading, w1.example, w1.exampleReading], ['bù tóng', undefined, '我们不同。', 'wǒ men bù tóng']);
  assert.deepEqual([w2.reading, w2.example], ['ài qíng', undefined]);
  assert.equal(stored.lessons[1].sentences[0].reading, 'nǐ hǎo ma');
  // Kept too: the translations into the reader's language, made once while building (a meaning printed in the
  // book needs none), and the page of each card (a label: '1').
  assert.equal(w1.tr, undefined);
  assert.deepEqual([w1.exampleTr?.en, w2.tr?.en, stored.lessons[0].sentences[1].tr?.en, stored.lessons[1].sentences[0].tr?.en], Array(4).fill('mock meaning'));
  assert.deepEqual(stored.translated, ['en']);
  assert.deepEqual([w1.page, stored.lessons[1].sentences[0].page], ['1', '2']);
  assert.equal(await page.$('[data-role=fc-tr-hint]'), null, 'all translated: nothing to ask');
  const asked = pinyinAsked, translated = translateAsked;
  // The lesson of the page shown; Words and Sentences: each word with its sentence under it.
  assert.match(await page.$eval(deck, s => s.selectedOptions[0].textContent), /^Lesson 1 · p\.1 \(2 words, 2 sentences\)/);
  assert.deepEqual(await page.$$eval(deck + ' option', o => o.map(x => x.value)), ['U:Unit 1', 'L:1:Unit 1:Lesson 1', 'L:2:Unit 1:Lesson 2']);
  assert.equal(await front(), '不同');
  assert.match(await page.$eval('[data-role=fc-progress]', e => e.textContent), /Card 1 of 2/);
  assert.deepEqual(await page.$eval('[data-role=fc-bar]', b => [b.value, b.max]), [1, 2]);
  // Under the word: its pinyin, then its sentence (the word marked) and the sentence's pinyin.
  assert.deepEqual(await page.$$eval('.fc-front > *', l => l.map(e => e.className.split(' ').pop())), ['fc-text', 'fc-pinyin', 'fc-example', 'fc-meta', 'fc-hint']);
  assert.equal(await page.$eval('.fc-front .fc-text + .fc-pinyin', e => e.hidden ? '' : e.textContent), 'bù tóng');
  assert.equal(await page.$eval('.fc-front [data-role=fc-example] .fc-example-text', e => e.textContent), '我们不同。');
  assert.equal(await page.$eval('.fc-front [data-role=fc-example] mark', e => e.textContent), '不同');
  assert.equal(await page.$eval('.fc-front .fc-example-pinyin', e => e.textContent), 'wǒ men bù tóng');
  assert.match(await page.$eval('.fc-front .fc-meta', e => e.textContent), / · p\.1/, 'its page');
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/cards-front.png' });
  // The back: the meaning printed in the book, its pinyin, and the sentence's translation.
  await page.click('.fc-card');
  await page.waitForFunction(() => document.querySelector('.fc-card.flipped'));
  assert.equal(await page.$eval('.fc-back .fc-tr', t => t.textContent), 'different');
  await page.waitForFunction(() => document.querySelector('.fc-back [data-role=fc-example-tr]')?.textContent === 'mock meaning');
  if (process.env.SHOTS) { await sleep(600); await page.screenshot({ path: process.env.SHOTS + '/cards-back.png' }); }
  await page.click('[data-role=cards-knew]');
  assert.equal(await front(), '爱情');
  assert.equal(await page.$('.fc-front [data-role=fc-example]'), null, 'no sentence with this word');
  assert.equal(await page.$eval('.fc-front .fc-pinyin', e => e.textContent), 'ài qíng', 'the pinyin kept with the card');
  await page.waitForFunction(() => document.querySelector('.fc-back .fc-tr')?.textContent === 'mock meaning *');
  assert.equal(pinyinAsked, asked, 'the pinyin is not asked for again');
  assert.equal(translateAsked, translated, 'nor the translations');

  // Pinyin: hidden on the front, and shown again.
  assert.equal(await page.$eval('[data-role=fc-pinyin]', b => b.hidden), false);
  await page.click('[data-role=fc-pinyin]');
  assert.equal(await page.$eval('.fc-front .fc-pinyin', e => e.hidden), true);
  assert.equal(await pressed('fc-pinyin'), 'false');
  // The size of the letters: 2 → 3 → 4 → 3 (bigger, then smaller again).
  const fontSize = () => page.$eval('.fc-front .fc-text', e => parseFloat(getComputedStyle(e).fontSize));
  const size2 = await fontSize();
  const sizes = [];
  for (let i = 0; i < 3; i++) {
    await page.click('[data-role=fc-size]');
    sizes.push(await page.$eval('.flashcards', e => [...e.classList].find(c => c.startsWith('fc-size-'))));
  }
  assert.deepEqual(sizes, ['fc-size-3', 'fc-size-4', 'fc-size-3']);
  assert.ok(await fontSize() > size2, 'bigger letters');
  // Repeat: once, twice, three times, again and again.
  const repeats = [];
  for (let i = 0; i < 4; i++) {
    await page.click('[data-role=fc-repeat]');
    repeats.push(await page.$eval('[data-role=fc-repeat]', b => b.textContent));
  }
  assert.deepEqual(repeats, ['×2', '×3', '∞', '×1']);
  // ⚙: the other settings unfold; the owner can build again and sees the pages to check.
  await page.click('[data-role=fc-more]');
  assert.equal(await page.$eval('[data-role=fc-settings]', e => e.hidden), false);
  assert.ok(await page.$('[data-role=fc-settings] [data-role=rebuild-cards]'));
  assert.equal(await page.$eval('[data-role=fc-tr-left]', e => e.textContent), 'Every card is translated into English.');
  assert.equal(await page.$eval('[data-role=fc-settings] [data-role=translate-cards]', b => b.disabled), true);
  assert.match(await page.$eval('.fc-checks summary', e => e.textContent), /Pages to check \(\d+\)/);
  await page.click('[data-role=fc-more]');

  // Sentences alone (Words off): the sentences. Words alone: no sentence under the word. One always stays on.
  await page.click('[data-role=fc-words]');
  assert.deepEqual([await pressed('fc-words'), await pressed('fc-sentences')], ['false', 'true']);
  assert.equal(await front(), '我们不同。');
  assert.match(await page.$eval('[data-role=fc-progress]', e => e.textContent), /Card 1 of 2/);
  await page.click('[data-role=fc-sentences]'); // (both off: Words comes back)
  assert.deepEqual([await pressed('fc-words'), await pressed('fc-sentences')], ['true', 'false']);
  assert.equal(await front(), '不同');
  assert.equal(await page.$('.fc-card [data-role=fc-example]'), null, 'Sentences off: no sentence');
  await page.click('[data-role=fc-sentences]');
  await page.click('[data-role=fc-words]');
  // The whole unit, sentences alone: the sentences of both lessons.
  await page.select(deck, 'U:Unit 1');
  assert.match(await page.$eval('[data-role=fc-progress]', e => e.textContent), /Card 1 of 3/);
  assert.equal(await front(), '我们不同。');
  await page.click('.fc-stage .fc-nav:last-child');
  await page.click('.fc-stage .fc-nav:last-child');
  assert.equal(await front(), '你好吗？');
  // Words and Sentences on the whole unit: the words of Lesson 1, then the sentences of Lesson 2 (no new words).
  await page.click('[data-role=fc-words]');
  assert.match(await page.$eval('[data-role=fc-progress]', e => e.textContent), /Card 3 of 3/);
  assert.equal(await front(), '你好吗？');
  assert.deepEqual(await page.$eval('[data-role=fc-bar]', b => [b.value, b.max]), [3, 3]);
  // From the end, back to the last card: the button, and ←.
  await page.click('.fc-stage .fc-nav:last-child');
  await page.waitForSelector('.fc-done');
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/cards-end.png' });
  await page.click('[data-role=cards-back]');
  assert.equal(await front(), '你好吗？');
  await page.click('.fc-stage .fc-nav:last-child');
  await page.waitForSelector('.fc-done');
  await page.keyboard.press('ArrowLeft');
  assert.equal(await front(), '你好吗？');
  await page.click('.fc-stage .fc-nav:first-child');
  assert.equal(await front(), '爱情');
  await page.click('.fc-stage .fc-nav:last-child');
  assert.ok(await page.$eval('.flashcards', e => e.scrollWidth <= e.clientWidth + 1), 'nothing sticks out on a phone');

  // Opened again: the same unit, the same card, the same icons; nothing built again, nothing fetched again.
  await page.click('#md-close');
  const before = gets;
  await open();
  await page.waitForSelector('.fc-card');
  assert.equal(await page.$eval(deck, s => s.value), 'U:Unit 1');
  assert.equal(await front(), '你好吗？');
  assert.deepEqual([await pressed('fc-words'), await pressed('fc-sentences'), await pressed('fc-pinyin')], ['true', 'true', 'false']);
  assert.ok(await page.$eval('.flashcards', e => e.classList.contains('fc-size-3')));
  assert.equal(gets, before, 'fetched once per book');
  assert.equal(puts, 2);
  await sleep(100);
  assert.equal(await page.evaluate(() => window.aef.words.items.length), 0, 'the collected words are not touched');

  // Cards kept before their translations, and a translator that refuses: the card says why, with Try again.
  await page.click('#md-close');
  for (const l of stored.lessons) for (const c of [...l.words, ...l.more, ...l.sentences]) { delete c.tr; delete c.exampleTr; }
  delete stored.translated;
  stored.lessons[1].sentences[0].text = '他好吗？'; // (not translated on this device before)
  refuse = true;
  await page.reload({ waitUntil: 'networkidle0' }); // (a new visit: the cards are fetched again)
  await gotoPage(page, '#/1705/10');
  await open();
  await page.waitForSelector('.fc-card');
  assert.equal(await front(), '他好吗？');
  await page.waitForFunction(() => document.querySelector('.fc-back .fc-tr')?.textContent.startsWith('Not translated: The translator refused.'));
  assert.ok(!(await page.$eval('.fc-back .fc-tr', e => e.textContent)).includes('undefined'));
  refuse = false;
  await page.click('.fc-card');
  if (process.env.SHOTS) { await sleep(600); await page.screenshot({ path: process.env.SHOTS + '/cards-refused.png' }); }
  await page.$eval('.fc-back [data-role=fc-tr-again]', b => b.click());
  await page.waitForFunction(() => document.querySelector('.fc-back .fc-tr')?.textContent === 'mock meaning *');
  // The owner: “5 cards are not translated into English yet. Translate them now”: once, kept for everyone.
  assert.match(await page.$eval('[data-role=fc-tr-hint]', e => e.textContent), /^5 cards are not translated into English yet\. Translate them now$/);
  const putsBefore = puts;
  await page.click('[data-role=fc-tr-hint] [data-role=translate-cards]');
  await page.waitForFunction(n => document.querySelector('.fc-card') && !document.querySelector('[data-role=fc-tr-hint]'), {}, putsBefore);
  assert.equal(puts, putsBefore + 1);
  assert.deepEqual(stored.translated, ['en']);
  assert.equal(stored.lessons[1].sentences[0].tr.en, 'mock meaning');
  assert.equal(stored.lessons[0].words[0].exampleTr.en, 'mock meaning');
  assert.equal(await front(), '他好吗？', 'back on the same card');
  assert.deepEqual(errors, []);
  console.log('PASS flashcards: built from the disc and kept on the server with the pinyin and the translations; a refused translation says why (Try again); Translate them now; lessons above the card; each word with its sentence, words alone, sentences alone; pinyin under the word; 4 sizes, repeat, folded settings; back; progress bar; back from the end; remembered; phone');
} finally {
  await browser?.close();
  await stopServer(server);
}
