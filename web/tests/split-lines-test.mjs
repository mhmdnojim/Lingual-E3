// OPS.splitLines (web/js/editor.js): a sentence of several lines becomes one sentence for each line.
// Run: node web/tests/split-lines-test.mjs
import assert from 'node:assert/strict';

process.env.PORT ||= '18975';
const { startServer, stopServer, openBrowser, BASE } = await import('./harness.mjs');
let server, browser;
try {
  server = await startServer();
  const opened = await openBrowser({ width: 1200, height: 800 });
  browser = opened.browser;
  const { page } = opened;
  await page.goto(BASE);
  const out = await page.evaluate(async () => {
    const { OPS } = await import('/web/js/editor.js');
    const w = (t, line) => ({ t, line, box: [0, line * 20, 10, 10], sp: 1 });
    const model = [[[w('a', 0), w('b', 0), w('c', 1), w('d', 1), w('e', 2)], [w('x', 5)]], [[w('y', 0), w('z', 1)]]];
    OPS.splitLines(model, 0, 0, null);
    const one = model.map((b) => b.map((s) => s.map((x) => x.t).join('')));
    OPS.splitLines(model, 0, 0, [{ bi: 0, si: 0 }, { bi: 1, si: 0 }]);
    const { sentenceText } = await import('/web/js/editor.js');
    const merged = [[[w('穿着', 0), w('西', 0)], [w('服', 1), w('ok', 1)]]];
    merged[0][0][1].sp = 1; merged[0][1][0].sp = 1;
    OPS.mergeNext(merged, 0, 0);
    const spaced = [[[{ t: '西', box: [0, 0, 10, 10], line: 0, sp: 1 }, { t: '服', box: [10, 0, 10, 10], line: 1, sp: 1 }]]];
    OPS.text(spaced, 0, 0, '西服');
    const { PageText } = await import('/web/js/pagetext.js').catch(() => ({}));
    return { fixed: spaced[0][0].map((x) => x.sp), glued: sentenceText(merged[0][0]), one, all: model.map((b) => b.map((s) => s.map((x) => x.t).join(''))) };
  });
  assert.deepEqual(out.fixed, [0, 1]);
  assert.equal(out.glued, '穿着西服 ok');
  assert.deepEqual(out.one, [['ab', 'cd', 'e', 'x'], ['yz']]);
  assert.deepEqual(out.all, [['ab', 'cd', 'e', 'x'], ['y', 'z']]);
  console.log('PASS: one click cuts a sentence at each new line (selected, or all chosen)');
} finally {
  await browser?.close();
  await stopServer(server);
}
