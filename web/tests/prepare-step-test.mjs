// An admin gets a whole book ready for every reader (web/prepare.py), from the steps of the book:
//  - the page layouts of a finished book, opened from the reader by an admin, show the steps of the book
//    above them, with "Translations & voices"; an owner who is not an admin sees the page layouts alone;
//  - "Translations & voices" shows the book's sentences and words, every language to translate into,
//    up to three voices (Voice 1: Aria at first), what it is about to take, and Start;
//  - Start sends what was chosen; the parts are shown with their progress, and Stop;
//  - Finish goes back to the book being read; on a phone the page fits the screen.
// The server's job is not started (Google and Microsoft are not asked): /api/…/prepare is answered here.
// Run: node web/tests/prepare-step-test.mjs   (SHOTS=folder: pictures to look at)
import assert from 'node:assert/strict';

process.env.PORT ||= '18961';
const { startServer, stopServer, openBrowser, sleep, BASE } = await import('./harness.mjs');

function fixturePdf() {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const kids = [];
  for (let i = 1; i <= 2; i++) {
    const lines = [[50, 740, 24, 'Our reading page'], [50, 690, 14, 'First paragraph has one sentence. It also has a second sentence.'],
      [50, 560, 14, 'Second paragraph starts here. It has two sentences.']];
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
  const opened = await openBrowser({ width: 1400, height: 900 });
  browser = opened.browser;
  const { page } = opened;
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const shot = (name) => (process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }) : null);
  // (the voices Microsoft has, without asking it; the server's job answered here: what was sent is kept)
  await page.evaluateOnNewDocument(() => {
    const real = window.fetch.bind(window);
    window.sentPrepare = [];
    const queued = { id: 'L1234567890', title: 'Waiting book', lane: 'voice', state: 'waiting', position: 2,
      done: 20, total: 80, seconds: 180 };
    window.queueActions = [];
    window.fetch = async (url, options = {}) => {
      const u = String(url), method = (options.method || 'GET').toUpperCase();
      const json = (d) => new Response(JSON.stringify(d), { headers: { 'Content-Type': 'application/json' } });
      if (u === '/api/books/prepare-queue') return json([queued]);
      if (u.startsWith('/api/books/L1234567890/prepare/')) {
        const action = u.split('/').pop();
        window.queueActions.push([method, action]);
        queued.state = action === 'stop' ? 'paused' : 'waiting';
        queued.position = action === 'stop' ? 0 : 1;
        return json({});
      }
      if (/\/api\/voices\?lang=en$/.test(u)) return json([{ id: 'en-US-AriaNeural', name: 'Aria', locale: 'en-US', gender: 'Female' },
        { id: 'en-GB-SoniaNeural', name: 'Sonia', locale: 'en-GB', gender: 'Female' }, { id: 'en-US-GuyNeural', name: 'Guy', locale: 'en-US', gender: 'Male' },
        { id: 'windows:Zira', name: 'Zira', locale: 'en-US', provider: 'windows' }]);
      if (/\/api\/books\/\w+\/prepare(\/stop)?$/.test(u) && method !== 'GET') {
        const real0 = await (await real(u.replace(/\/stop$/, ''))).json();
        if (/\/stop$/.test(u)) return json({ ...real0, state: 'stopped', stage: 'Stopped. Press Start to go on where it stopped.' });
        const choice = JSON.parse(options.body);
        window.sentPrepare.push(choice);
        return json({ ...real0, state: 'working', stage: 'Translation into French: sentences of page 1 (1 of 2)', choice,
          steps: [{ key: 'tr:fr', name: 'Translation into French', total: 40, done: 10, failed: 0 },
            { key: 'voice:0', name: 'Voice 1: Aria', total: 30, done: 0, failed: 0 }] });
      }
      return real(url, options);
    };
  });
  await page.goto(BASE + '#/', { waitUntil: 'networkidle0' });
  const api = (method, url, body) => page.evaluate(async (m, u, b) => {
    const r = await fetch(u, { method: m, headers: b ? { 'Content-Type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined });
    const data = await r.json(); if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`); return data;
  }, method, url, body);
  const book = await api('POST', '/api/books', { kind: 'pdf', title: 'Prepare fixture', importOptions: { language: 'en' } });
  await page.evaluate(async (id, bytes) => { await fetch(`/api/books/${id}/source/pdf`, { method: 'PUT', body: new Uint8Array(bytes) }); }, book.id, [...fixturePdf()]);
  await api('POST', `/api/books/${book.id}/layouts`, { options: { language: 'en' } });
  for (let i = 0; i < 150; i++) { if ((await api('GET', `/api/books/${book.id}/preview`)).state === 'ready') break; await sleep(200); }
  await api('POST', `/api/books/${book.id}/make`, { language: 'en' });
  for (let i = 0; i < 300; i++) { if ((await api('GET', `/api/books/${book.id}/job`)).status === 'ready') break; await sleep(200); }

  // The book open in the reader; its page layouts opened from there, by an admin (on this computer: its owner).
  await page.goto(`${BASE}#/${book.id}/1`, { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => window.aef?.book?.canEdit && window.aef.library.user?.admin, { timeout: 15000 });
  await page.click('#btn-layout');
  await page.waitForSelector('.wizard .design-editor', { timeout: 20000 });
  const steps = await page.$$eval('.wizard-steps .wizard-step', (li) => li.map((x) => x.dataset.step));
  assert.deepEqual(steps, ['file', 'layout', 'build', 'media', 'voice', 'prepare', 'done'], 'the steps of the book, above its page layouts');
  assert.equal(await page.$eval('.wizard-step.now', (x) => x.dataset.step), 'layout');
  await shot('prepare-1-layouts-steps');
  console.log('PASS: an admin\'s page layouts of a finished book show the steps of the book, with "Translations & voices"');

  await page.$eval('.wizard-step[data-step="prepare"] button', (b) => b.click());
  await page.waitForSelector('.wizard-slide[data-step="prepare"]:not([inert]) .prep-langs', { timeout: 15000 });
  const prep = '.wizard-slide[data-step="prepare"]';
  const button = (key) => prep + ' [data-action="L1234567890-' + key + '"]';
  await page.waitForSelector(button('priority'));
  assert.match(await page.$eval(prep + ' .prep-job', (e) => e.textContent), /25%.*3 min/);
  for (const key of ['priority', 'stop', 'resume']) {
    await page.waitForSelector(button(key));
    await page.$eval(button(key), (b) => b.click());
    await page.waitForSelector(button(key), { hidden: true });
  }
  assert.deepEqual(await page.evaluate(() => window.queueActions), ['priority', 'stop', 'resume'].map((k) => ['POST', k]));
  console.log('PASS: queue progress, priority, pause and resume');
  await sleep(700); // (the page slides in)
  const text = await page.$eval(`${prep} .prep-book`, (e) => e.textContent);
  assert.match(text, /This book: 2 pages with text, \d+ sentences, \d+ different words\./, text);
  const langs = await page.$$eval(`${prep} [data-prep-lang]`, (x) => x.map((i) => i.value));
  assert.ok(langs.includes('fr') && langs.includes('ar') && !langs.includes('en'), 'every language but the book\'s own');
  const voice1 = await page.$eval(`${prep} [data-prep-voice="en0"]`, (s) => ({ value: s.value, n: s.options.length, windows: [...s.options].some((o) => o.value.startsWith('windows:')) }));
  assert.deepEqual(voice1, { value: 'en-US-AriaNeural', n: 3, windows: false }, 'Voice 1: Aria, of the online voices only');
  assert.equal(await page.$eval(`${prep} [data-prep-voice="en1"]`, (s) => s.value), '', 'voices 2 and 3: none at first');
  assert.equal(await page.$(`${prep} [data-prep-voice="zh0"]`), null, 'no Chinese voices for a book without Chinese');
  // Choose: French and Arabic (found by typing), a second voice.
  await page.$eval(`${prep} [data-prep-lang="fr"]`, (i) => i.click());
  await page.type(`${prep} .prep-find`, 'arab');
  const shown = await page.$$eval(`${prep} .prep-langs label`, (l) => l.filter((x) => !x.hidden).map((x) => x.textContent.trim()));
  assert.deepEqual(shown, ['Arabic'], 'a language found by typing');
  await page.$eval(`${prep} [data-prep-lang="ar"]`, (i) => i.click());
  await page.select(`${prep} [data-prep-voice="en1"]`, 'en-GB-SoniaNeural');
  const guess = await page.$eval(`${prep} .prep-guess`, (e) => e.textContent);
  assert.match(guess, /^2 languages to translate into; about \d+ sounds \(less than 1 MB on the server\), less than an hour\. Free space on the server: [\d,]+ GB\.$/, guess);
  assert.match(await page.$eval(`${prep} .prep-count`, (e) => e.textContent), /\(2 chosen\)/);
  await shot('prepare-2-choices');
  console.log('PASS: "Translations & voices" shows the book, every language (found by typing), up to three voices, and what it takes');

  await page.$eval(`${prep} [data-act="prepare-start"]`, (b) => b.click());
  await page.waitForSelector(`${prep} .prep-step[data-step="voice:0"]`);
  assert.deepEqual(await page.evaluate(() => window.sentPrepare), [{ langs: ['ar', 'fr'], voices: { en: ['en-US-AriaNeural', 'en-GB-SoniaNeural'] },
    sentences: true, words: true, readTranslations: false }], 'what was chosen is sent');
  const bars = await page.$$eval(`${prep} .prep-step`, (s) => s.map((x) => [x.querySelector('.prep-step-head span').textContent, x.querySelector('.rec-progress div').style.width]));
  assert.deepEqual(bars, [['Translation into French', '25%'], ['Voice 1: Aria', '0%']]);
  assert.equal(await page.$eval(`${prep} [data-act="prepare-stop"]`, (b) => b.hidden), false, 'Stop while it works');
  assert.equal(await page.$eval(`${prep} [data-act="prepare-start"]`, (b) => b.hidden), true);
  assert.match(await page.$eval(`${prep} .prep-say`, (e) => e.textContent), /Translation into French: sentences of page 1/);
  await shot('prepare-3-working');
  await page.$eval(`${prep} [data-act="prepare-stop"]`, (b) => b.click());
  await page.waitForFunction((p) => document.querySelector(`${p} [data-act="prepare-start"]`)?.textContent === 'Go on', {}, prep);
  console.log('PASS: Start sends what was chosen, shows each part with its progress and Stop; stopped: "Go on"');

  // Next: finish, then Finish: back to the book being read.
  await page.$eval(`${prep} [data-act="next"]`, (b) => b.click());
  await page.waitForSelector('.wizard-slide[data-step="done"]:not([inert])');
  await page.$eval('.wizard-slide[data-step="done"] [data-act="next"]', (b) => b.click());
  await page.waitForFunction(() => !document.querySelector('.wizard'));
  assert.equal(await page.evaluate(() => window.aef.book?.id), book.id, 'still in the book');
  console.log('PASS: Finish goes back to the book being read');

  // On a phone: the steps and the page fit the screen (nothing wider than it).
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await page.reload({ waitUntil: 'networkidle0' });
  await page.waitForFunction(() => window.aef?.book?.canEdit && window.aef.library.user?.admin, { timeout: 15000 });
  await page.evaluate(() => document.querySelector('#btn-layout').click());
  await page.waitForSelector('.wizard .design-editor', { timeout: 20000 });
  await page.$eval('.wizard-step[data-step="prepare"] button', (b) => b.click());
  await page.waitForSelector(`${prep}:not([inert]) .prep-langs`, { timeout: 15000 });
  await sleep(500);
  const wide = await page.evaluate((p) => [...document.querySelectorAll(`${p} *`)].filter((e) => e.getBoundingClientRect().right > innerWidth + 1 && e.getClientRects().length)
    .map((e) => `${e.tagName}.${e.className}`).slice(0, 5), prep);
  assert.deepEqual(wide, [], 'nothing wider than the phone');
  await shot('prepare-4-phone');
  console.log('PASS: on a phone the page of "Translations & voices" fits the screen');
  await page.evaluate(() => document.querySelector('#md-close, .dialog[open] [data-act="close"]')?.click());

  // An owner who is not an admin: the page layouts alone (as before), no "Translations & voices".
  await page.setViewport({ width: 1400, height: 900 });
  await page.reload({ waitUntil: 'networkidle0' });
  await page.waitForFunction(() => window.aef?.book?.canEdit && window.aef.library.user, { timeout: 15000 });
  await page.evaluate(() => { window.aef.library.me.user.admin = false; document.querySelector('#btn-layout').click(); });
  await page.waitForSelector('.design-editor', { timeout: 20000 });
  assert.equal(await page.$('.wizard-steps'), null, 'not an admin: the page layouts of a finished book alone');
  console.log('PASS: an owner who is not an admin gets the page layouts alone');

  assert.deepEqual(errors, [], 'no page errors');
  console.log('ALL PASS');
} finally {
  await browser?.close();
  await stopServer(server);
}
