/**
 * The steps of making a book, in ONE panel (a dialog): at the top the steps (each can be opened again),
 * below them one page per step. Going on (Next) slides the page out to the left and the next one in from
 * the right; going back (Previous) slides the other way. Every page stays in the panel, so a step can be
 * opened again (the page layouts too) without closing anything. A click outside the panel does not close it.
 *
 *   const w = new Wizard('Add a book');
 *   w.put(0, node);   // the page of step 0 (replaces what it had)
 *   w.show(0);        // slide to it
 */
import { el } from './util.js';
import { openDialog } from './media.js';

export const STEPS = [['file', 'Add the file'], ['layout', 'Check the pages'], ['build', 'Build the book'],
  ['media', 'Audio & video'], ['voice', 'Voice & sharing'], ['prepare', 'Translations & voices'], ['done', 'Finish']];
/** The number of each step (wizard.show(STEP.media) …). */
export const STEP = Object.fromEntries(STEPS.map(([key], i) => [key, i]));

export class Wizard {
  /** hidden: the keys of steps not shown (only an admin has "Translations & voices"). */
  constructor(title, { hidden = [] } = {}) {
    this.hidden = new Set(hidden.map((key) => STEP[key]));
    this.index = 0;
    this.done = new Set(); // steps shown as done (✓) whatever the one open
    this.visited = new Set([0]);
    this.ctx = null;       // what the owner of the wizard keeps here (the book, its options)
    this.canGo = (i) => this.filled(i);
    this.onGo = (i) => { if (this.filled(i)) this.show(i); };
    this.header = el('ol', { class: 'wizard-steps', 'aria-label': 'The steps of making a book' });
    this.slides = STEPS.map(([key]) => el('section', { class: 'wizard-slide', dataset: { step: key }, inert: true, 'aria-hidden': 'true' }));
    this.track = el('div', { class: 'wizard-track' }, ...this.slides);
    this.root = el('div', { class: 'wizard' }, this.header, el('div', { class: 'wizard-view' }, this.track));
    this.onClose = null; // (what its owner does when the panel is closed)
    this.draw();
    // A click outside the panel does not close it (a book being made, a layout being checked): only its ×, or Esc.
    openDialog(title, this.root, () => this.onClose?.(), { keep: true });
  }

  /** Still open (the dialog was not closed or used for something else). */
  get open() { return this.root.isConnected; }

  setTitle(text) { const t = document.querySelector('#md-title'); if (t && this.open) t.textContent = text; }

  /** Has this step a page? */
  filled(i) { return this.slides[i].childNodes.length > 0; }

  /** The page of step i (replacing what it had). */
  put(i, node) {
    this.slides[i].replaceChildren(node);
    this.draw();
  }

  /** Steps shown as done. */
  markDone(...indexes) {
    indexes.forEach((i) => this.done.add(i));
    this.draw();
  }

  /** The step after (or before: -1) step i that is shown. */
  near(i, by = 1) {
    let k = i + by;
    while (this.hidden.has(k)) k += by;
    return k;
  }

  /** Slide to step i: the page before goes out on the left (going on) or on the right (going back). */
  show(i) {
    if (i < 0 || i >= STEPS.length || this.hidden.has(i)) return;
    this.index = i;
    if (i > 0) this.visited.add(i); // (a step opened once shows as done when another is open)
    this.track.style.transform = `translateX(-${i * 100}%)`;
    this.slides.forEach((slide, k) => {
      slide.inert = k !== i;
      slide.setAttribute('aria-hidden', String(k !== i));
    });
    if (this.ctx?.book) this.setTitle(`${STEPS[i][1]}: ${this.ctx.book.title}`); // (the title says which step)
    this.draw();
    this.slides[i].scrollTop = 0;
  }

  /** The steps above the pages: the one now marked, the done ones with a tick, those that can be opened as buttons. */
  draw() {
    let shown = 0;
    this.header.replaceChildren(...STEPS.map(([key, label], i) => {
      if (this.hidden.has(i)) return null;
      shown++;
      const state = i === this.index ? 'now' : i < this.index || this.done.has(i) || this.visited.has(i) ? 'done' : 'next';
      const last = i === STEPS.length - 1;
      const inside = [el('span', { class: 'wizard-n' }, state === 'done' || (last && state === 'now') ? '✓' : String(shown)), el('span', { class: 'wizard-t' }, label)];
      return el('li', { class: `wizard-step ${state}`, dataset: { step: key }, ...(state === 'now' ? { 'aria-current': 'step' } : {}) },
        state !== 'now' && this.canGo(i)
          ? el('button', { type: 'button', class: 'wizard-link', title: `Go to: ${label}`, onclick: () => this.onGo(i) }, ...inside)
          : el('span', { class: 'wizard-label' }, ...inside));
    }).filter(Boolean));
  }
}

/** A step's page: a title, what it is for, its content, and Previous / Next (next: null on the last one). */
export function wizardPage({ title, text, content = [], back = null, next = null, nextLabel = 'Next' }) {
  return el('div', { class: 'lib-form wizard-page' },
    el('h3', { class: 'lib-progress-title' }, title), text ? el('p', { class: 'hint' }, text) : null, ...content,
    el('div', { class: 'form-buttons' },
      back ? el('button', { class: 'btn', type: 'button', dataset: { act: 'back' }, onclick: back }, 'Previous') : null, el('span', { class: 'push' }),
      next ? el('button', { class: 'btn primary', type: 'button', dataset: { act: 'next' }, onclick: next }, nextLabel) : null));
}
