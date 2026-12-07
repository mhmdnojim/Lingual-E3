// Sharing a book (3-dot menu of a book in web/js/library.js; server /api/books/<id>/share-link, /api/share/<code>):
//  - an admin sees: Share link…, Make this book public, Give a private copy to accounts…;
//  - anyone else sees, for their own book only: Share this book link (one time)…;
//  - the link is shown to copy, and opening it shows what it gives; a wrong one says so.
// Run: node web/tests/share-link-test.mjs
import assert from 'node:assert/strict';

process.env.PORT ||= '18974';
const { startServer, stopServer, openBrowser, sleep, BASE } = await import('./harness.mjs');

function fixturePdf() {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const kids = [];
  for (let i = 1; i <= 2; i++) {
    const lines = [[50, 740, 24, 'Our reading page'],
      [50, 690, 14, 'First paragraph has one sentence. It also has a second sentence.'],
      [50, 660, 14, 'Third sentence is here. And a fourth one follows.'],
      [50, 560, 14, 'Second paragraph starts here. It has two sentences.'],
      [50, 460, 14, 'A lonely third paragraph. With another sentence.'],
      [50, 300, 14, 'Fourth paragraph at the bottom. The last sentence.']];
    const content = lines.map(([x, y, size, text]) => `BT /F1 ${size} Tf ${x} ${y} Td (${text}) Tj ET`).join('\n');
    objs.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${objs.length} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`);
    kids.push(`${objs.length} 0 R`);
  }
  objs[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count 2 >>`;
  let pdf = '%PDF-1.4\n';
  const offsets = objs.map((o, i) => { const n = pdf.length; pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; return n; });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}`;
  return Buffer.from(pdf + `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`, 'latin1');
}



let server, browser;
try {
  server = await startServer();
  const opened = await openBrowser({ width: 1500, height: 1000 });
  browser = opened.browser;
  const { page } = opened;
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  const api = (method, url, body) => page.evaluate(async (m, u, b) => {
    const r = await fetch(u, { method: m, headers: b ? { 'Content-Type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined });
    const data = await r.json(); if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`); return data;
  }, method, url, body);
  await page.goto(BASE);
  const book = await api('POST', '/api/books', { kind: 'pdf', title: 'Share fixture', importOptions: { language: 'en' } });
  await page.evaluate(async (id, bytes) => { await fetch(`/api/books/${id}/source/pdf`, { method: 'PUT', body: new Uint8Array(bytes) }); }, book.id, [...fixturePdf()]);
  await api('POST', `/api/books/${book.id}/layouts`, { options: { language: 'en' } });
  for (let i = 0; i < 150; i++) { if ((await api('GET', `/api/books/${book.id}/preview`)).state === 'ready') break; await sleep(200); }
  await api('POST', `/api/books/${book.id}/make`, { language: 'en' });
  for (let i = 0; i < 300; i++) { if ((await api('GET', `/api/books/${book.id}/job`)).status === 'ready') break; await sleep(200); }
  await page.reload({ waitUntil: 'networkidle0' });
  await page.waitForFunction(() => !!window.aef);
  await page.evaluate(() => window.aef.goHome());
  await page.waitForFunction(() => document.body.classList.contains('lib-open'));
  await page.click('#library [role="tab"][data-scope="mine"]');
  await page.waitForSelector(`.book-card[data-id="${book.id}"] .bc-more`);

  // ---- An admin's menu.
  const menu = async () => {
    await page.click(`.book-card[data-id="${book.id}"] .bc-more`);
    await page.waitForSelector('[role="menu"] [role="menuitem"]');
    return page.$$eval('[role="menu"] [role="menuitem"]', (items) => items.map((i) => i.textContent.trim()));
  };
  const closeMenu = () => page.keyboard.press('Escape');
  const adminMenu = await menu();
  for (const want of ['Share link…', 'Make this book public', 'Give a private copy to accounts…']) {
    assert.ok(adminMenu.some((t) => t.includes(want)), `${want} (${adminMenu})`);
  }
  console.log('PASS: an admin’s menu has the link, public and private copy');

  // ---- The link.
  await page.evaluate(() => [...document.querySelectorAll('[role="menu"] [role="menuitem"]')].find((i) => /Share link/.test(i.textContent)).click());
  await page.waitForFunction(() => /\/web\/#\/join\/[0-9a-f]{32}$/.test(document.querySelector('#md-body input[readonly]')?.value || ''), { timeout: 10000 });
  const url = await page.$eval('#md-body input[readonly]', (i) => i.value);
  const token = url.split('/').pop();
  assert.match(await page.$eval('#md-body .hint[role="status"]', (n) => n.textContent), /one time only/);
  await page.click('.dialog [aria-label="Close"], #md-close').catch(() => {});

  // ---- Opening it: what it gives; the owner cannot take their own book; a wrong link says so.
  await page.evaluate((t) => { location.hash = `#/join/${t}`; }, token);
  await page.waitForFunction(() => /shared with you/.test(document.querySelector('#md-title')?.textContent || ''));
  assert.match(await page.$eval('#md-body', (n) => n.textContent), /Share fixture/);
  await page.evaluate(() => [...document.querySelectorAll('#md-body .btn.primary')].find((b) => /Add it to my books|Log in/.test(b.textContent)).click());
  await page.waitForFunction(() => /your own book/.test(document.querySelector('#md-body .form-msg')?.textContent || ''), { timeout: 10000 });
  await page.evaluate(() => { location.hash = `#/join/${'0'.repeat(32)}`; });
  await page.waitForFunction(() => /does not work any more/.test(document.querySelector('#md-body .form-msg')?.textContent || ''), { timeout: 10000 });
  console.log('PASS: the link shows what it gives; wrong links and your own book are refused');

  // ---- Anyone else: one line, only for their own book.
  const rows = await page.evaluate(() => {
    const lib = window.aef.library, real = lib.me.user;
    lib.me.user = { id: 7, admin: 0, name: 'Ann' };
    try {
      const mine = { id: 'Labc', status: 'ready', canEdit: true, mine: true }, theirs = { ...mine, mine: false }, draft = { ...mine, status: 'working' };
      return { mine: lib.shareRows(mine, mine).map((r) => r[0]), theirs: lib.shareRows(theirs, theirs).length, draft: lib.shareRows(draft, draft).length,
        disc: lib.shareRows(mine, { ...mine, disc: true }).length };
    } finally { lib.me.user = real; }
  });
  assert.deepEqual(rows, { mine: ['Share this book link (one time)…'], theirs: 0, draft: 0, disc: 0 });
  assert.deepEqual(errors, [], errors.join(' ; '));
  console.log('PASS: anyone else sees only the one-time link, for their own ready book');
} finally {
  await browser?.close();
  await stopServer(server);
}
