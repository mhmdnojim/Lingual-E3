// What the reader's browser asks the server for, for some pages (by the app's own code), so that
// tests/test_prepare.py can check prepare.py makes the very same texts (and so the same keys).
//
//   node tests/prepare-parity.mjs pages.json   ->  JSON on stdout
//
// pages.json: [doc, …] (the words of pages, as /api/text gives them).
import { readFileSync } from 'node:fs';

// (the modules are made for a browser: what they look at when loaded)
const memory = new Map();
globalThis.window = globalThis;
globalThis.localStorage = { getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => memory.set(k, String(v)), removeItem: (k) => memory.delete(k) };
globalThis.document = { addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], createElement: () => ({ style: {}, dataset: {}, append() {}, setAttribute() {}, addEventListener() {} }), body: { append() {} } };
globalThis.addEventListener = () => {};

const { PageText } = await import('../js/pagetext.js');
const { speech } = await import('../js/speech.js');
const { Translator } = await import('../js/translation.js');

// The reader's sentence as said (js/main.js Reader.sayable): taken from its source, not written again here.
const mainSource = readFileSync(new URL('../js/main.js', import.meta.url), 'utf8');
const sayableBody = /\r?\n {2}sayable\(item, from = item\.unit\.a\) \{\r?\n([\s\S]*?)\r?\n {2}\}\r?\n/.exec(mainSource)[1];
const sayable = new Function('item', 'from = item.unit.a', sayableBody);

const docs = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const tr = Translator.prototype;
const out = docs.map((doc) => {
  const text = new PageText(doc);
  const view = { text };
  const all = new Set(text.sent.map((_, i) => i));
  const sentences = text.sent.map((_, i) => sayable({ view, unit: text.unit('sentence', i) }).text);
  const words = text.words.map((_, k) => sayable({ view, unit: { mode: 'word', i: k, a: k, b: k + 1 } }).text);
  return {
    paragraphs: tr.selectedParagraphs(text, all),
    clauses: tr.selectedClauses(text, all),
    words: tr.wordEntries(text, all),
    sentencesSaid: sentences,
    wordsSaid: words,
    pieces: [...sentences, ...words].filter(Boolean).map((t) => speech.parts(t)),
  };
});
process.stdout.write(JSON.stringify(out));
