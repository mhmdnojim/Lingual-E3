// Correcting with a mouse: reading by area is on by itself (web/js/editor.js quickDraw/quickRead): a box dragged is read
// and goes to its place; nothing read by OCR: the AI; a click selects. The Script tab lists the book's recordings
// (web/js/media.js), and a file given to "Transcribe a file" is added to the page (web/js/transcription.js).
// Run: node web/tests/quick-read-test.mjs
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.PORT ||= '18976';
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
  const book = await api('POST', '/api/books', { kind: 'pdf', title: 'Quick fixture', importOptions: { language: 'en' } });
  await page.evaluate(async (id, bytes) => { await fetch(`/api/books/${id}/source/pdf`, { method: 'PUT', body: new Uint8Array(bytes) }); }, book.id, [...fixturePdf()]);
  await api('POST', `/api/books/${book.id}/layouts`, { options: { language: 'en' } });
  for (let i = 0; i < 150; i++) { if ((await api('GET', `/api/books/${book.id}/preview`)).state === 'ready') break; await sleep(200); }
  await api('POST', `/api/books/${book.id}/make`, { language: 'en' });
  for (let i = 0; i < 300; i++) { if ((await api('GET', `/api/books/${book.id}/job`)).status === 'ready') break; await sleep(200); }
  await page.reload({ waitUntil: 'networkidle0' });
  await page.waitForFunction(() => !!window.aef);
  await page.evaluate((id) => window.aef.go(id, '1'), book.id);
  await page.waitForFunction(() => window.aef.views[0]?.doc?.sent.length > 3);
  // (OCR and the AI answer as told: no engine is needed)
  await page.evaluate(() => {
    const real = window.fetch.bind(window);
    window.ocr = 'text';
    const json = (d) => new Response(JSON.stringify(d), { headers: { 'Content-Type': 'application/json' } });
    window.fetch = async (url, options) => {
      const u = String(url);
      if (u.includes('/api/ocr-region/')) {
        const r = JSON.parse(options.body);
        if (window.ocr !== 'text') return json({ words: [], sent: [], clause: [], blocks: [] });
        return json({ words: [[Math.round(r.x + 5), Math.round(r.y + 5), 60, 20, 'Found.', 0, 1]], sent: [[0, 1]], clause: [[0, 1]], blocks: [[0, 1]] });
      }
      if (u.endsWith('/api/layout-ai')) return json({ ready: true, can: true });
      if (u.includes('/api/ai-read/')) return json({ lines: ['讲台'] });
      return real(url, options);
    };
  });
  await page.evaluate(() => window.aef.editor.start());
  await page.waitForSelector('.mark-layer.quick');
  const texts = () => page.evaluate(() => window.aef.views[0].doc.sent.map(([a, b]) => window.aef.views[0].text.text(a, b)));
  const before = await texts();
  const drag = async (fx, fy) => {
    const r = await page.$eval('.mark-layer.quick', (n) => { const b = n.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; });
    await page.mouse.move(r.x + r.w * fx, r.y + r.h * fy);
    await page.mouse.down();
    await page.mouse.move(r.x + r.w * fx + 90, r.y + r.h * fy + 30, { steps: 5 });
    await page.mouse.up();
  };
  await drag(0.4, 0.22); // (the blank between two paragraphs)
  await page.waitForFunction((n) => window.aef.views[0].doc.sent.length === n, { timeout: 10000 }, before.length + 1);
  const after = await texts();
  const at = after.indexOf('Found.');
  assert.ok(at > 0 && at < after.length - 1, `in its place, not at an end: ${after}`);
  await page.waitForSelector('.mark-layer.quick');
  console.log('PASS: correcting, a box dragged is read at once and goes to its place');

  await page.evaluate(() => { window.ocr = 'none'; });
  await drag(0.4, 0.4);
  await page.waitForFunction((n) => window.aef.views[0].doc.sent.length === n, { timeout: 10000 }, before.length + 2);
  assert.ok((await texts()).includes('讲台'));
  console.log('PASS: nothing read by OCR: the AI reads the box');

  const word = await page.evaluate(() => { const v = window.aef.views[0], w = v.doc.words[0], b = v.el.getBoundingClientRect(); return { x: b.x + ((w[0] + w[2] / 2) / v.W) * b.width, y: b.y + ((w[1] + w[3] / 2) / v.H) * b.height }; });
  await page.mouse.click(word.x, word.y);
  await page.waitForFunction(() => /sentence 1$/.test(document.querySelector('#edit-sel').textContent), { timeout: 5000 });
  console.log('PASS: a click without dragging selects the sentence');
  await page.evaluate(() => window.aef.editor.stop());
  assert.equal(await page.$('.mark-layer'), null);

  // ---- A file given to "Transcribe a file": on this page, and in the list of the Script tab.
  const dir = mkdtempSync(join(tmpdir(), 'lingua-quick-'));
  const mp3 = join(dir, 'HJC3-2B-15-3.mp3');
  writeFileSync(mp3, Buffer.alloc(2048, 1));
  await page.evaluate(() => window.aef.showTab('listen'));
  await page.evaluate(() => [...document.querySelectorAll('#cue-head button')].find((b) => /Transcribe a file/.test(b.textContent)).click());
  await page.waitForSelector('.speech-keep');
  await (await page.$('.speech-file input[type=file]')).uploadFile(mp3);
  await page.evaluate(() => [...document.querySelectorAll('.speech-file .btn.primary')][0].click());
  await page.waitForFunction(() => window.aef.book.pages[0].a?.some((a) => a.t === 'audio'), { timeout: 20000 });
  await page.waitForFunction(() => /All audio and video of this book \(1\)/.test(document.querySelector('#cue-head')?.textContent || ''), { timeout: 10000 });
  console.log('PASS: the file is added to the page and listed in the Script tab');
  assert.deepEqual(errors, [], errors.join(' ; '));
} finally {
  await browser?.close();
  await stopServer(server);
}
