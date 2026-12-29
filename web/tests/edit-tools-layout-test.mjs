// Correction mode's tools (the Text tab's pencil): shown whole above the sentences, never squeezed
// into a strip of a few pixels by the list below them; the tabs in one row (six in a narrow panel:
// two rows of three); on a phone a tab's buttons are one row that slides sideways, so the short
// sheet keeps room for the sentences.
// Run: node web/tests/edit-tools-layout-test.mjs
import assert from 'node:assert/strict';

process.env.PORT ||= '8831';
const { startServer, stopServer, openBrowser, BASE, sleep } = await import('./harness.mjs');
const { KnownDevices } = await import('puppeteer-core');

const server = await startServer();
const { browser } = await openBrowser({ width: 1366, height: 657 });
const errors = [];

const open = async (device, panelW) => {
  const page = await browser.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  if (device.userAgent) await page.emulate(device); else await page.setViewport(device.viewport);
  await page.goto(BASE + '#/1705/10', { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => document.querySelector('.page-img')?.complete, { timeout: 15000 });
  if (panelW) await page.evaluate((w) => document.documentElement.style.setProperty('--panel-w', `${w}px`), panelW);
  await page.evaluate(() => { document.body.classList.remove('panel-closed'); document.querySelector('.panel [role=tab][data-tab="text"]').click(); });
  await sleep(200);
  await page.evaluate(() => document.querySelector('#edit-text').click());
  await page.waitForSelector('#edit-actions:not([hidden])');
  await sleep(300);
  return page;
};
const tab = async (page, key) => { await page.evaluate((k) => document.querySelector(`#edit-tab-${k}`).click(), key); await sleep(200); };
// The six tabs of a library book (Audio and Pictures too).
const six = async (page) => { await page.evaluate(() => { document.querySelector('#edit-bulk [data-op="picture"]').hidden = false; window.aef.editor.showTools(); }); await sleep(150); };
const measure = (page) => page.evaluate(() => {
  const box = document.querySelector('#edit-actions'), b = box.getBoundingClientRect();
  const panel = document.querySelector('.panel').getBoundingClientRect();
  const shown = (q) => [...document.querySelectorAll(q)].filter((n) => n.offsetParent && !n.hidden);
  const rows = (nodes) => new Set(nodes.map((n) => Math.round(n.getBoundingClientRect().top))).size;
  const tabs = shown('#edit-tabs [role=tab]');
  const buttons = shown('#edit-panel .tbtn');
  const strip = document.querySelector('#edit-strip');
  return {
    height: Math.round(b.height), whole: box.scrollHeight <= box.clientHeight + 1,
    tabRows: rows(tabs), tabs: tabs.length, perRow: tabs.filter((t) => Math.round(t.getBoundingClientRect().top) === Math.round(tabs[0].getBoundingClientRect().top)).length,
    tabsInside: tabs.every((t) => { const r = t.getBoundingClientRect(); return r.top >= b.top - 1 && r.bottom <= b.bottom + 1 && r.left >= b.left - 1 && r.right <= b.right + 1; }),
    buttonRows: rows(buttons),
    slides: strip.scrollWidth > strip.clientWidth + 1,
    roomForSentences: Math.round(panel.bottom - b.bottom),
    wide: document.documentElement.scrollWidth > innerWidth + 1,
  };
});

try {
  // A laptop (1366 × 657): the tools whole, every tab, then the sentences.
  let page = await open({ viewport: { width: 1366, height: 657 } });
  for (const key of ['read', 'order', 'merge', 'text']) {
    await tab(page, key);
    const m = await measure(page);
    assert.ok(m.whole && m.height > 120, `laptop, ${key}: the tools shown whole (${JSON.stringify(m)})`);
    assert.ok(m.tabsInside && m.tabRows === 1 && m.tabs === 4, `laptop, ${key}: four tabs in one row (${JSON.stringify(m)})`);
    assert.ok(m.roomForSentences > 200, `laptop, ${key}: room for the sentences below (${JSON.stringify(m)})`);
    assert.ok(!m.wide, 'laptop: nothing wider than the screen');
  }
  await six(page);
  let m = await measure(page);
  assert.ok(m.whole && m.tabRows === 1 && m.tabs === 6 && m.tabsInside, `laptop: six tabs in one row (${JSON.stringify(m)})`);
  await page.close();

  // The narrowest panel (300 px): six tabs in two rows of three, the tools still whole.
  page = await open({ viewport: { width: 1366, height: 657 } }, 300);
  await six(page);
  m = await measure(page);
  assert.ok(m.whole && m.tabRows === 2 && m.perRow === 3 && m.tabsInside, `narrow panel: two rows of three tabs (${JSON.stringify(m)})`);
  await tab(page, 'merge');
  m = await measure(page);
  assert.ok(m.whole && m.roomForSentences > 150, `narrow panel, Merge & split: whole, sentences below (${JSON.stringify(m)})`);
  await page.close();

  // A phone: one row of buttons that slides sideways; the tools whole, the sentences below.
  page = await open(KnownDevices['iPhone 13']);
  for (const key of ['read', 'merge', 'text']) {
    await tab(page, key);
    m = await measure(page);
    assert.ok(m.whole && m.height > 100, `phone, ${key}: the tools shown whole (${JSON.stringify(m)})`);
    assert.equal(m.buttonRows, 1, `phone, ${key}: the buttons in one row`);
    assert.ok(m.roomForSentences > 150, `phone, ${key}: room for the sentences below (${JSON.stringify(m)})`);
    assert.ok(!m.wide, 'phone: nothing wider than the screen');
  }
  assert.ok(m.slides, 'phone: the row of buttons slides sideways (more than fit)');
  await six(page);
  m = await measure(page);
  assert.ok(m.whole && m.tabRows === 1 && m.tabsInside, `phone: six tabs in one row (${JSON.stringify(m)})`);
  // A button at the end of the row is reached by sliding it, and works.
  await tab(page, 'text');
  const del = await page.evaluate(() => {
    const b = document.querySelector('#edit-tools [data-op="delete"]');
    b.scrollIntoView({ inline: 'end', block: 'nearest' });
    const r = b.getBoundingClientRect();
    return r.right <= innerWidth + 1 && r.left >= 0;
  });
  assert.ok(del, 'phone: the last button (Delete) slides into view');
  await page.close();

  assert.deepEqual(errors, []);
  console.log('PASS: correction tools shown whole above the sentences (laptop, narrow panel, phone); tabs in one row, six in a narrow panel in two rows of three; on a phone one row of buttons that slides sideways');
} finally {
  await browser.close();
  await stopServer(server);
}
