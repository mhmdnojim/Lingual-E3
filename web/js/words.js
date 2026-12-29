// New words: collect words, clauses and sentences from the pages in categories, and practice them as
// flashcards.
//
// Collecting (the bookmark button at the top, or N): the bar at the bottom says which category the
// new words go to (New words, Definitions, Common sentences, or one the person adds there). While
// it is on, a click on the page or in the Text list adds the word, clause or sentence under the
// pointer — which of them, "Click to hear" says (Word, Clause, Sentence) — to that category; a
// click on one already there takes it out again, on one of another category moves it here. They
// are marked on the page meanwhile, in the colour of their category. The button again (or Done)
// stops; later it adds more.
// Flashcards (the cards button, or C): js/flashcards.js. The book's own (built once from its pages
// by its owner) and these collected words, each category a choice above the card. "I knew it" puts a
// collected word a box higher, "Again" back to box 0. Saved by the server (words.py): the computer
// and the phones share them.
import { $, el, icon, store, toast } from './util.js';
import { openFlashcards } from './flashcards.js';

const NAMES = { word: ['word', 'words', 'Words'], clause: ['clause', 'clauses', 'Clauses'], sentence: ['sentence', 'sentences', 'Sentences'] };

/** Ask the server; the answer's JSON, or throws its error. */
async function call(url, method = 'GET', body = undefined) {
  const r = await fetch(url, { method, cache: 'no-store', headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body && JSON.stringify(body) }).catch(() => null);
  const d = r ? await r.json().catch(() => ({})) : null;
  if (!r) throw new Error('The app’s server is not running. Start it with Start Lingua Books.bat.');
  if (r.status === 404 && !d?.error) throw new Error('The app’s server is an older version. Close its black window and start the app again.');
  if (!r.ok) throw new Error(d.error || 'That did not work.');
  return d;
}

export class Words {
  constructor(app) {
    this.app = app;
    this.categories = [];
    this.items = [];
    this.category = store.get('words.category', 'new'); // where new words go
    this.collecting = false;
    this.translations = new Map(); // language + item -> Promise of its translation (while the page is open)
    $('#btn-collect').addEventListener('click', () => this.setCollecting(!this.collecting));
    $('#collect-done').addEventListener('click', () => this.setCollecting(false));
    $('#btn-cards').addEventListener('click', () => this.openCards());
    $('#collect-cards').addEventListener('click', () => { this.setCollecting(false); this.openCards({ mine: true }); });
    $('#collect-cat').addEventListener('click', () => this.showCategories($('#collect-cats').hidden));
    $('#collect-new-add').addEventListener('click', () => this.addCategory());
    $('#collect-new-name').addEventListener('keydown', (e) => {
      e.stopPropagation(); // (typing a name: no shortcuts)
      if (e.key === 'Enter') this.addCategory();
      if (e.key === 'Escape') this.showCategories(false);
    });
    // A click somewhere else closes the panel of categories.
    document.addEventListener('pointerdown', (e) => {
      if (!$('#collect-cats').hidden && !e.target.closest?.('#collect-cats, #collect-cat')) this.showCategories(false);
    });
    this.load();
  }

  async load() {
    const d = await call('/api/words').catch(() => null);
    this.categories = d?.categories || [];
    this.items = d?.items || [];
    this.renderCategories();
    this.renderMarks();
  }

  /** The new words of a page. */
  of(view) { return this.items.filter((i) => i.book === view.book.slug && i.path === view.page.path); }

  categoryOf(id) { return this.categories.find((c) => c.id === id) || { id, name: 'New words', color: '#16a34a' }; }

  // ---------------------------------------------------------------- Categories (in the bar)
  // The button in the bar shows where new words go; it opens a panel upwards from the bar (the bar
  // and the page stay where they are): the categories (each with how many new words it has) to
  // choose one, a bin to delete one (not New words), and a box to add a new one.

  /** The button of the bar, and the categories in its panel. */
  renderCategories() {
    if (!this.categories.some((c) => c.id === this.category)) this.category = 'new';
    const chosen = this.categoryOf(this.category);
    $('#collect-dot').style.background = chosen.color;
    $('#collect-cat-name').textContent = chosen.name;
    $('#collect-cat-list').replaceChildren(...this.categories.map((c) => {
      const pick = el('button', { type: 'button', class: 'pick', role: 'radio', 'aria-checked': String(c.id === chosen.id), dataset: { id: c.id } },
        el('span', { class: 'cat-dot', style: `background:${c.color}` }), el('span', { class: 'name' }, c.name),
        el('span', { class: 'count', title: 'New words in it' }, String(this.items.filter((i) => i.category === c.id).length)));
      pick.addEventListener('click', () => this.chooseCategory(c.id));
      const del = c.id === 'new' ? null : el('button', { type: 'button', class: 'icon-btn small', title: `Delete “${c.name}”`, 'aria-label': `Delete the category ${c.name}`, html: icon('trash') });
      del?.addEventListener('click', () => this.deleteCategory(c));
      return el('div', { class: 'collect-cat-row' }, pick, del);
    }));
  }

  /** Open (or close) the panel of categories. */
  showCategories(open) {
    $('#collect-cats').hidden = !open;
    $('#collect-cat').setAttribute('aria-expanded', String(open));
    if (open) {
      this.renderCategories();
      $('#collect-cat-list [aria-checked="true"]')?.focus({ preventScroll: true });
    }
  }

  /** Esc: close the panel of categories, if it is open. True if it was. */
  closeCategories() {
    if ($('#collect-cats').hidden) return false;
    this.showCategories(false);
    return true;
  }

  chooseCategory(id) {
    this.category = id;
    store.set('words.category', id);
    this.showCategories(false);
    this.renderCategories();
    this.renderMarks();
  }

  async deleteCategory(c) {
    const n = this.items.filter((i) => i.category === c.id).length;
    if (!confirm(`Delete the category “${c.name}”?${n ? `\n\nIts ${n} new word${n === 1 ? '' : 's'} go${n === 1 ? 'es' : ''} back to New words.` : ''}`)) return;
    try {
      await call(`/api/words/categories/${c.id}`, 'DELETE');
      if (this.category === c.id) { this.category = 'new'; store.set('words.category', 'new'); }
      await this.load(); // (its words are New words now)
    } catch (err) { toast(err.message); }
  }

  async addCategory() {
    const input = $('#collect-new-name'), name = input.value.trim();
    if (!name) { input.focus(); return; }
    try {
      const c = await call('/api/words/categories', 'POST', { name });
      this.categories.push(c);
      input.value = '';
      this.chooseCategory(c.id);
      toast(`New words now go to “${c.name}”.`, 1800);
    } catch (err) { toast(err.message); }
  }

  // ---------------------------------------------------------------- Collecting

  setCollecting(on) {
    if (on && this.app.me?.mode === 'public' && !this.app.me.user) { // on a website they belong to an account
      this.app.library.accountDialog('signup', 'Create a free account (or log in) to keep your new words.');
      return;
    }
    this.collecting = on;
    if (on) {
      this.app.reader.stop();
      if (this.app.recordings.picking) this.app.recordings.stopPicking();
      if (this.app.editor.active) this.app.editor.stop();
      if (this.app.mode === 'off') this.app.setMode('word'); // (a click has to choose something)
      this.renderCategories();
    }
    document.body.classList.toggle('collecting', on);
    $('#btn-collect').setAttribute('aria-pressed', String(on));
    $('#collect-bar').hidden = !on;
    if (!on) this.showCategories(false);
    this.renderMarks();
  }

  /**
   * Collecting: add the word, clause or sentence clicked to the chosen category; one there already
   * is taken out again, one of another category is moved to this one.
   */
  async toggle(view, unit) {
    const t = view.text;
    if (!t || !unit) return;
    const had = this.of(view).find((i) => i.mode === unit.mode && i.a === unit.a && i.b === unit.b);
    if (had?.category === this.category) {
      if (await this.remove(had)) toast(`Taken out: ${had.text}`, 1200);
      return;
    }
    const [sa, sb] = t.sent[t.w2s[unit.a]];
    let text = t.text(unit.a, unit.b), offset = 0;
    if (unit.mode === 'word') ({ word: text, contextOffset: offset } = this.app.translator.wordQuery(t, unit));
    else for (let i = sa; i < unit.a; i++) offset += t.words[i][4].length + (t.words[i][6] && i < sb - 1 ? 1 : 0);
    if (!text) return; // (only a symbol)
    const item = { book: view.book.slug, bookId: view.book.id, page: view.page.n, path: view.page.path, mode: unit.mode,
      a: unit.a, b: unit.b, text, context: t.text(sa, sb), contextOffset: offset, category: this.category };
    let d;
    try { d = await call('/api/words', 'POST', { items: [item] }); } catch (err) { toast(err.message); return; }
    for (const saved of d.items) {
      const i = this.items.findIndex((x) => x.id === saved.id);
      if (i >= 0) this.items[i] = saved;
      else this.items.push(saved);
    }
    if (had) toast(`Moved to “${this.categoryOf(this.category).name}”: ${had.text}`, 1500);
    view.flash(unit);
    this.renderMarks();
  }

  async remove(item) {
    try { await call(`/api/words/${item.id}`, 'DELETE'); } catch (err) { if (!/not found/.test(err.message)) { toast(err.message); return false; } }
    this.items = this.items.filter((i) => i.id !== item.id);
    this.renderMarks();
    return true;
  }

  /** Mark the new words on the pages shown (seen while collecting), and count them in the bar. */
  renderMarks() {
    const mine = this.app.views.flatMap((v) => {
      const list = this.of(v);
      v.showCollected(list.map((i) => ({ ...i, color: this.categoryOf(i.category).color })));
      return list;
    });
    const here = this.categories.map((c) => [c, mine.filter((i) => i.category === c.id).length]).filter(([, n]) => n);
    $('#collect-label').textContent = here.length
      ? `${this.app.views.length > 1 ? 'These pages' : 'This page'}: ${here.map(([c, n]) => `${n} in ${c.name}`).join(', ')}`
      : `Click ${NAMES[this.app.mode]?.[1] || 'words'} to add them`;
  }

  pageShown() { this.renderMarks(); }

  // ---------------------------------------------------------------- Flashcards

  /** The flashcards (js/flashcards.js): on the card itself; mine: on the collected words of the category of the bar. */
  openCards({ mine = false } = {}) {
    const book = this.app.book;
    if (!book) return;
    if (this.collecting) this.setCollecting(false);
    this.app.reader.stop();
    const deckId = mine && this.items.some((i) => i.book === book.slug && i.category === this.category) ? `M:${this.category}` : null;
    openFlashcards(this, book, { deckId });
  }

  /** The translation of a card ({mode, text, context …}), or of its sentence (part 'context'). */
  translation(item, part = 'text') {
    const t = this.app.translator;
    if (!t.lang) return Promise.resolve('');
    const key = `${t.lang}|${item.id}|${part}`;
    if (!this.translations.has(key)) {
      const p = part === 'text' && item.mode === 'word' ? t.word(item.text, item.context, item.contextOffset)
        : t.request(item.book, item.path, [[part === 'context' ? item.context : item.text]]).then((d) => d.translations?.[0]?.[0] || '');
      p.catch(() => this.translations.delete(key));
      this.translations.set(key, p);
    }
    return this.translations.get(key);
  }

}
