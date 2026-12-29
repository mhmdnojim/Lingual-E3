// Flashcards (js/flashcards.js, js/book-cards.js, cards.py): the owner builds them once from the book and they
// are kept on the server; the window opens on the card, with the unit or lesson above it and the icons beside
// it: Words, Sentences, Pinyin, the four sizes, Repeat, and ⚙ (the other settings, folded). The translation
// is on the back. What was chosen is remembered.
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
  assert.equal(await page.$eval('[data-role=fc-settings]', e => e.hidden), true, 'the other settings are folded');
  await page.click('#md-close');

  // 2. An uploaded book (made up), on a phone.
  await page.setViewport({ width: 390, height: 844, isMobile: true });
  await gotoPage(page, '#/1705/10');
  const doc = (...texts) => ({
    words: texts.map((s, i) => [1, 1, 10, 10, s, i, 0]),
    blocks: texts.map((_, i) => [i, i + 1]), clause: [], sent: texts.map((_, i) => [i, i + 1]),
  });
  const sources = { p1: doc('Unit 1', 'Lesson 1', 'Target words', '1. 不同 bù tóng different', '3. 爱情', 'Dialogue', '你好！'),
    p2: doc('Lesson 2', 'New sentences', '你好吗？', 'Dialogue', '我很好。') };
  let stored = null, puts = 0, gets = 0;
  await page.setRequestInterception(true);
  page.on('request', r => {
    const path = new URL(r.url()).pathname;
    if (path === '/api/cards/L1234567890') {
      if (r.method() === 'PUT') { puts++; stored = { ...JSON.parse(r.postData()), built: 1767000000 }; } else gets++;
      return r.respond({ contentType: 'application/json', body: JSON.stringify(stored || { lessons: [], built: null }) }).catch(() => {});
    }
    const data = path.endsWith('/texts') ? sources : path.endsWith('/contents') ? { items: [], saved: false }
      : path.endsWith('/translate') ? { translations: [['mock meaning']] }
      : path.endsWith('/pinyin') ? { pinyin: [['ài', 'qíng']] } : null;
    if (data) r.respond({ contentType: 'application/json', body: JSON.stringify(data) }).catch(() => {});
    else r.continue().catch(() => {});
  });
  const open = () => page.evaluate(() => {
    localStorage.setItem('aef3.cards.say', 'false');
    const app = window.aef;
    app.idx = 0;
    app.book = { id: 'L1234567890', slug: 'L1234567890', language: 'zh-Hans', library: true, canEdit: true, pages: [1, 2].map(n => ({ n, path: 'p' + n })) };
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
  assert.equal(puts, 1);
  assert.deepEqual(stored.lessons.map(l => [l.unit, l.title, l.words.map(w => w.text), l.sentences.map(s => s.text)]),
    [['Unit 1', 'Lesson 1', ['不同', '爱情'], ['你好！']], ['Unit 1', 'Lesson 2', [], ['你好吗？']]]);
  // The lesson of the page shown; the words first, then the sentences.
  assert.match(await page.$eval(deck, s => s.selectedOptions[0].textContent), /^Lesson 1 · p\.1 \(2 words, 1 sentence\)/);
  assert.deepEqual(await page.$$eval(deck + ' option', o => o.map(x => x.value)), ['U:Unit 1', 'L:1:Unit 1:Lesson 1', 'L:2:Unit 1:Lesson 2']);
  assert.equal(await front(), '不同');
  assert.match(await page.$eval('[data-role=fc-progress]', e => e.textContent), /Card 1 of 3/);
  assert.equal(await page.$eval('.fc-front .fc-pinyin', e => e.hidden ? '' : e.textContent), 'bù tóng');
  // The back: the meaning printed in the book, and its pinyin.
  await page.click('.fc-card');
  await page.waitForFunction(() => document.querySelector('.fc-card.flipped'));
  assert.equal(await page.$eval('.fc-back .fc-tr', t => t.textContent), 'different');
  await page.click('[data-role=cards-knew]');
  assert.equal(await front(), '爱情');
  await page.waitForFunction(() => document.querySelector('.fc-back .fc-tr')?.textContent === 'mock meaning *');
  assert.equal(await page.$eval('.fc-back .fc-pinyin', e => e.textContent), 'ài qíng');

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
  assert.match(await page.$eval('.fc-checks summary', e => e.textContent), /Pages to check \(\d+\)/);
  await page.click('[data-role=fc-more]');

  // Sentences only (Words off), then the whole unit; one of the two always stays on.
  await page.click('[data-role=fc-words]');
  assert.deepEqual([await pressed('fc-words'), await pressed('fc-sentences')], ['false', 'true']);
  assert.equal(await front(), '你好！');
  await page.click('[data-role=fc-sentences]'); // (both off: Words comes back)
  assert.deepEqual([await pressed('fc-words'), await pressed('fc-sentences')], ['true', 'false']);
  await page.click('[data-role=fc-sentences]');
  await page.click('[data-role=fc-words]');
  await page.select(deck, 'U:Unit 1');
  assert.match(await page.$eval('[data-role=fc-progress]', e => e.textContent), /Card 1 of 2/);
  assert.equal(await front(), '你好！');
  await page.click('.fc-stage .fc-nav:last-child');
  assert.equal(await front(), '你好吗？');
  assert.ok(await page.$eval('.flashcards', e => e.scrollWidth <= e.clientWidth + 1), 'nothing sticks out on a phone');

  // Opened again: the same unit, the same card, the same icons; nothing built again, nothing fetched again.
  await page.click('#md-close');
  const before = gets;
  await open();
  await page.waitForSelector('.fc-card');
  assert.equal(await page.$eval(deck, s => s.value), 'U:Unit 1');
  assert.equal(await front(), '你好吗？');
  assert.deepEqual([await pressed('fc-words'), await pressed('fc-sentences'), await pressed('fc-pinyin')], ['false', 'true', 'false']);
  assert.ok(await page.$eval('.flashcards', e => e.classList.contains('fc-size-3')));
  assert.equal(gets, before, 'fetched once per book');
  assert.equal(puts, 1);
  await sleep(100);
  assert.equal(await page.evaluate(() => window.aef.words.items.length), 0, 'the collected words are not touched');
  assert.deepEqual(errors, []);
  console.log('PASS flashcards: built from the disc and kept on the server; lessons above the card; words, sentences, pinyin, 4 sizes, repeat, folded settings; back; remembered; phone');
} finally {
  await browser?.close();
  await stopServer(server);
}
