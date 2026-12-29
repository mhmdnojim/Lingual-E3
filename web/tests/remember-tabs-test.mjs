// The tab used last opens again: correction mode's tabs (Read, Order, Merge & split, … Text), when
// it is opened again and after a reload; the side panel's tab (Text, Script, Search, My audio) and the
// page list's (Pages, Contents, Resources) after a reload. (The page layout window's: page-layout-test.)
// Run: node web/tests/remember-tabs-test.mjs
import assert from 'node:assert/strict';

process.env.PORT ||= '8833';
const { startServer, stopServer, openBrowser, gotoPage, sleep } = await import('./harness.mjs');

const server = await startServer();
const { browser, page } = await openBrowser();
const errors = [];
const selected = (q) => page.$eval(`${q}[aria-selected="true"]`, (e) => e.id || e.dataset.tab || e.dataset.dtab).catch(() => null);
const openCorrection = async () => {
  await page.evaluate(() => document.querySelector('#edit-text').click());
  await page.waitForSelector('#edit-actions:not([hidden])');
  await sleep(250);
};
const done = async () => { await page.click('#edit-done'); await page.waitForSelector('#edit-actions', { hidden: true }); };

try {
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  await gotoPage(page, '#/1705/10');
  await page.click('.panel [role=tab][data-tab="text"]');

  // Correction mode: Text the first time; then the tab used last.
  await openCorrection();
  assert.equal(await selected('#edit-tabs [role=tab]'), 'edit-tab-text', 'the first time: Text');
  await page.click('#edit-tab-merge');
  await sleep(150);
  await done();
  await openCorrection();
  assert.equal(await selected('#edit-tabs [role=tab]'), 'edit-tab-merge', 'opened again: Merge & split, the tab used last');
  assert.equal(await page.$eval('#edit-panel', (e) => e.getAttribute('aria-labelledby')), 'edit-tab-merge', '(its buttons shown)');
  assert.ok(await page.$eval('#edit-tools [data-op="split"]', (b) => !b.classList.contains('other-group')), '(Split at words among them)');
  await page.click('#edit-tab-order');
  await sleep(150);
  await done();

  // The side panel on Script and the page list on Contents, then a reload: all three tabs as they were.
  await page.click('.panel [role=tab][data-tab="listen"]');
  await page.click('#btn-pages');
  await page.waitForSelector('#drawer:not([hidden])');
  await page.click('#drawer [role=tab][data-dtab="contents"]');
  await sleep(300);
  await gotoPage(page, '#/1705/10');
  await page.reload({ waitUntil: 'networkidle0' });
  await page.waitForFunction(() => document.querySelector('.page-img')?.complete, { timeout: 15000 });
  await sleep(500);
  assert.equal(await selected('.panel [role=tab][data-tab]'), 'listen', 'after a reload: the side panel on Script');
  assert.equal(await page.$eval('.tab-body[data-tab="listen"]', (b) => b.hidden), false, '(Script shown)');
  assert.equal(await selected('#drawer [role=tab]'), 'contents', 'after a reload: the page list on Contents');
  assert.equal(await page.$eval('#drawer .drawer-body[data-dtab="contents"]', (b) => b.hidden), false, '(Contents shown)');
  await openCorrection();
  assert.equal(await selected('#edit-tabs [role=tab]'), 'edit-tab-order', 'after a reload: correction mode on Order');
  assert.equal(await selected('.panel [role=tab][data-tab]'), 'text', '(correction mode is on the Text tab of the panel)');
  await done();

  // A tab this book does not have (Audio: a library book's): Text instead, no error.
  await page.evaluate(() => localStorage.setItem('aef3.editToolGroup', JSON.stringify('audio')));
  await openCorrection();
  assert.equal(await selected('#edit-tabs [role=tab]'), 'edit-tab-text', 'a tab the book does not have: Text');
  await done();

  assert.deepEqual(errors, []);
  console.log('PASS: the tab used last opens again: correction mode (again, and after a reload), the side panel (Script) and the page list (Contents) after a reload; a tab the book does not have: Text');
} finally {
  await browser.close();
  await stopServer(server);
}
