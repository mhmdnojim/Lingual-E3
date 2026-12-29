import assert from 'node:assert/strict';
process.env.PORT ||= '18767';
const { startServer, stopServer, openBrowser, gotoPage } = await import('./harness.mjs');
const server = await startServer();
let browser;
try {
  const opened = await openBrowser({ width: 1280, height: 850 });
  browser = opened.browser;
  const page = opened.page;
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await gotoPage(page, '#/1705/10');
  const build = '[data-role=build-cards]';
  const scope = '.cards-setup [aria-label="Unit or lesson"]';
  const kind = '.cards-setup [aria-label="Card set"]';
  await page.click('#btn-cards');
  await page.click(build);
  await page.waitForSelector(scope, { timeout: 40000 });
  assert.ok((await page.$$eval(scope + ' optgroup option', list => list.length)) > 2);
  assert.ok((await page.$$eval('.bc-list li', list => list.length)) > 0);
  await page.click('#md-close');
  await page.setViewport({width:390,height:844,isMobile:true});
  await gotoPage(page, '#/1705/10');

  const doc = (...texts) => ({
    words: texts.map((s, i) => [1, 1, 10, 10, s, i, 0]),
    blocks: texts.map((_, i) => [i, i+1]), clause: [], sent: texts.map((_, i) => [i, i+1]),
  });
  const sources = { p1: doc('Unit 1', 'Lesson 1', 'Target words', '1. 不同 bù tóng different', '3. 爱情', 'Dialogue', '你好！'),
    p2: doc('Lesson 2', 'New sentences', '你好吗？', 'Dialogue', '我很好。') };
  await page.setRequestInterception(true);
  page.on('request', r => {
    const path = new URL(r.url()).pathname;
    const data = path.endsWith('/texts') ? sources : path.endsWith('/contents') ? { items: [], saved: false }
      : path.endsWith('/translate') ? { translations: [['mock meaning']] }
      : path.endsWith('/pinyin') ? { pinyin: [['ài', 'qíng']] } : null;
    if (data) r.respond({ contentType: 'application/json', body: JSON.stringify(data) }).catch(()=>{});
    else r.continue().catch(()=>{});
  });
  await page.evaluate(() => {
    localStorage.setItem('aef3.cards.say','false');
    const app = window.aef;
    app.idx = 0;
    app.book = { id: 'L1234567890', slug: 'L1234567890', language: 'zh-Hans', library: true, pages: [1,2].map(n=>({n,path:'p'+n})) };
    app.translator.setBook(app.book);
    app.words.openCards();
  });
  await page.click(build);
  await page.waitForSelector(scope, { timeout: 5000 }).catch(async e => {
    console.error(errors, await page.evaluate(() => [window.aef.book?.id, document.querySelector('#md-body').innerText.slice(0, 200)]));
    throw e;
  });
  await page.select(kind, 'targets');
  assert.deepEqual(await page.$$eval('.bc-list .cards-text', li => li.map(i => i.textContent)), ['不同', '爱情']);
  assert.match(await page.$eval('.bc-check', b => b.textContent), /\[CHECK\] p.1.*2/);
  await page.evaluate(() => [...document.querySelectorAll('.cards-setup button')].find(b => b.textContent === 'Prepare answers').click());
  await page.waitForFunction(() => document.querySelector('.cards-setup [role=status]')?.textContent.includes('2 of 2 processed'), { timeout: 5000 });
  await page.click('.cards-setup .cards-start button');
  await page.click('.fc-card');
  await page.waitForFunction(() => document.querySelector('.fc-back')?.textContent.includes('bù tóng'));
  assert.equal(await page.$eval('.fc-tr', t => t.textContent), 'different');
  await page.click('[data-role=cards-knew]');
  await page.waitForFunction(() => document.querySelector('.fc-tr')?.textContent === 'mock meaning *');
  assert.match(await page.$eval('.fc-back', b => b.textContent), /ài qíng \*/);
  await page.click('[data-role=cards-end]');
  await page.select(scope, '0');
  await page.select(kind, 'focus');
  assert.deepEqual(await page.$$eval('.bc-list .cards-text', li => li.map(i => i.textContent)), ['你好！', '你好吗？']);
  await page.waitForSelector('.bc-list');
  assert.ok(await page.$eval('.cards-setup', e => e.scrollWidth <= e.clientWidth + 1));
  await page.click('.bc-nav button');
  await page.waitForSelector(build);
  assert.equal(await page.evaluate(() => window.aef.words.items.length), 0);
  assert.deepEqual(errors, []);
  console.log('PASS book cards, actual disc text, uploaded book fixture, counts, targets, practice, translations, mobile, collected cards intact');
} finally {
  await browser?.close();
  await stopServer(server);
}
