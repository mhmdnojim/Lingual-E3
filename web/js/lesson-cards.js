import { PageText } from './pagetext.js';

// Keep sentence boundaries and source positions even for pages omitted from Contents.
export function cardPage(page, doc) {
  const rows = [];
  if (doc?.words?.length) {
    const text = new PageText(doc);
    const marked = new Set(Array.isArray(doc.vocabulary) ? doc.vocabulary : []);
    const blocks = new Map(doc.blocks.map(([a, b]) => [a, b]));
    for (const [i, [a, b]] of doc.sent.entries()) {
      rows.push({ text: text.text(a, b), grid: marked.has(i), blockSize: (blocks.get(i) || i) - i });
    }
    if (text.w2s.some(i => i < 0)) rows.push({ text: '[CHECK]' });
  }
  return { n: page.n, path: page.path, rows };
}

const UNIT = /^(?:(?:unit|file|module|chapter)\s*(?:\d+|[ivxl]+|[a-z])\b|第\s*[一二三四五六七八九十百零〇\d]+\s*(?:单\s*元|單\s*元|章)|(?:ال)?وحدة\s+\S+)/iu;
const LESSON = /^(?:lesson\s*\d+\b|\d{1,2}[a-d]\b|第\s*[一二三四五六七八九十百零〇\d]+\s*[课課]|(?:ال)?درس\s+\S+)/iu;
const END = /^(?:index of vocabulary|answer key|appendix\b|[一二三四五六七八九十]?级词汇检索表|语法术语缩略形式)/iu;
function unitKey(s) {
  const heading = s?.match(UNIT)?.[0];
  if (!heading) return '';
  return heading.match(/\d+/)?.[0] || heading.replace(/\s/g, '').toLowerCase();
}

// A printed vocabulary index has triples (number, term, printed page). Use the
// printed contents to map them to units; printed page numbers are not PDF offsets.
function printedIndex(pages) {
  const units = [], terms = new Map();
  for (const p of pages) {
    const text = p.rows.map(r => r.text).join(' ');
    const starts = [...text.matchAll(/(第\s*(\d+)\s*单\s*元)\s*[（(][^()（）]{1,40}[）)]\s*[-·.]?\s*(\d+)/gu)];
    if (starts.length >= 2) {
      for (const [, title, key, n] of starts) units.push({ title, key, start: Number(n), page: p.n, entries: [] });
    }
    if (!/序号\s*词语\s*页码|index of vocabulary|no\.\s+vocabulary page/iu.test(text.slice(0, 160))) continue;
    for (const m of text.matchAll(/(?:^|\s)(\d{1,5})\s+(\p{Script=Han}(?:\s*(?:\p{Script=Han}|[|¹²³]|\(\p{Script=Han}\))){0,11})(?:\s*[(（][^()（）]{1,35}[)）])?\s*(\d{1,4})(?=\s|$)/gu)) {
      const number = Number(m[1]);
      if (!terms.has(number)) terms.set(number, { number, text: m[2], printPage: Number(m[3]), page: p.n, path: p.path });
    }
  }
  if (!terms.size || units.length < 2 || units.some((u, i) => i && u.start <= units[i - 1].start)) return [];
  const sorted = [...terms.values()].sort((a, b) => a.number - b.number);
  const unitFor = t => t && units.findLast(u => u.start <= t.printPage);
  for (const [i, t] of sorted.entries()) {
    // A damaged page number can contradict both adjacent index rows.
    const left = unitFor(sorted[i - 1]), right = unitFor(sorted[i + 1]);
    const owner = left && left === right ? left : unitFor(t);
    if (owner && owner !== unitFor(t)) t.uncertain = true;
    owner?.entries.push(t);
  }
  return units;
}
const HEADING = [
  ['words', /^(?:target words?|new (?:words?|vocabulary)|vocabulary(?: list)?|word (?:list|bank)|key words?|glossary|生词|生詞|新词|新詞|目标词语|目標詞語|词汇|詞彙|单词|單詞|(?:ال)?(?:مفردات|كلمات)(?: (?:ال)?جديدة)?)$/iu],
  ['new', /^(?:(?:new|key|target|model) sentences?|sentence patterns?|新句子?|重点句子?|重點句子?|句型|(?:ال)?جمل (?:ال)?جديدة)$/iu],
  ['text', /^(?:dialogues?|dialogs?|texts?|conversations?|reading|passage|课文|課文|对话|對話|会话|會話|(?:ال)?(?:حوار|نص|قراءة))$/iu],
  ['other', /^(?:grammar|notes?|exercises?|practice|review|quick memory|listening|speaking|writing|语法|語法|练习|練習|注释|注釋|速记|速記|(?:ال)?(?:قواعد|تمارين))$/iu],
];
function section(s) {
  if (/^.{0,12}quick (?:memory|practice)$/iu.test(s)) return 'other';
  const title = s.replace(/^[Oo0。]\s*(?=[目速])/u, '').replace(/^(?:[一二三四五六七八九十\d]+[.、)]\s*)/u, '').replace(/[:：\s\d\-–]+$/u, '')
    .replace(/([\p{Script=Han}])\s+(?=\p{Script=Han})/gu, '$1').trim();
  const parts = title.split(/(?<=\p{Script=Han})\s*(?=[a-z])/iu);
  return HEADING.find(([, re]) => parts.every(p => re.test(p)))?.[0];
}

// Disc lessons can include non-contiguous pages. A saved Contents list overrides heading guesses.
export function groupLessons(pages, contents) {
  const result = [];
  const make = (unit, title) => {
    const lesson = { unit, title, pages: [], id: result.length };
    result.push(lesson);
    return lesson;
  };
  const mapped = new Set();
  if (contents?.saved && !contents.own) {
    for (const group of contents.groups) for (const item of group.items) {
      const numbers = new Set(item.pages.map(String));
      const matches = pages.filter(p => numbers.has(String(p.n)));
      if (!matches.length) continue;
      make(group.name, item.title).pages = matches;
      for (const p of matches) mapped.add(p);
    }
  }
  const starts = new Map(contents?.own ? contents.groups.flatMap(g => g.items.map(i => [String(i.page), i.title])) : []);
  let unit = '', current, lastLesson = '', lastUnit = '';
  const useSaved = contents?.own && contents.saved && starts.size;
  const indexUnits = !useSaved && !mapped.size ? printedIndex(pages) : [];
  const headings = new Set(pages.flatMap(p => p.rows.filter(r => UNIT.test(r.text) && !/[（(]/u.test(r.text)).map(r => unitKey(r.text))));
  const recovered = new Map();
  for (const u of indexUnits) {
    if (headings.has(u.key)) continue;
    const match = pages.find(p => p.rows.some(r => {
      const m = r.text.match(NUMBERED_GLOSS);
      return m && u.entries.some(t => t.number === Number(m[1]) && t.text.replace(/\s/g, '') === m[2].replace(/\s/g, ''));
    }));
    if (match) recovered.set(match, u);
  }
  let previous;
  for (const original of pages) {
    if (mapped.has(original)) { current = null; continue; }
    const rows = original.rows;
    const repeated = rows.length > 5 && previous?.length === rows.length && rows.every((r, i) => r.text === previous[i].text);
    previous = rows;
    if (repeated && current && !starts.has(String(original.n))) {
      current.pages.push({ ...original, repeated: true });
      continue;
    }
    // A two-page scan may contain the end of a lesson above the next unit.
    // A contents page with many unit titles is not a series of lesson starts.
    const heads = rows.map((r, i) => !r.grid && UNIT.test(r.text) ? i : -1).filter(i => i >= 0);
    const index = new Set(heads.map(i => unitKey(rows[i].text))).size > 2 ||
      (heads.length > 1 && heads.every(i => /[（(]/u.test(rows[i].text)));
    const cut = !useSaved && !index && heads[0] > 0 && rows.slice(0, heads[0]).some(r => /\p{L}/u.test(r.text)) ? heads[0] : 0;
    if (cut) (current || make(unit, 'Other pages')).pages.push({ ...original, rows: rows.slice(0, cut) });
    const page = cut ? { ...original, rows: rows.slice(cut) } : original;
    const saved = starts.get(String(page.n));
    const top = page.rows.slice(0, 6).filter(r => !r.grid).map(r => r.text.trim()).filter(t => t.length < 100);
    if (unit && top.some(t => END.test(t))) {
      unit = lastUnit = lastLesson = '';
      current = null;
    }
    const unitHead = !index && top.find(t => UNIT.test(t));
    const lessonHead = top.find(t => LESSON.test(t));
    const u = index ? '' : unitHead || recovered.get(original)?.title || (UNIT.test(saved || '') ? saved : '');
    const key = unitKey(u);
    if (key && key !== lastUnit) {
      unit = u;
      current = null;
      lastUnit = key;
      lastLesson = '';
    }
    const title = useSaved ? saved : lessonHead || (key || index ? '' : saved);
    const lessonKey = title?.match(LESSON)?.[0] || title;
    if (title && !UNIT.test(title) && (useSaved || lessonKey !== lastLesson)) {
      current = make(unit, title);
      lastLesson = lessonKey;
    }
    if (!current) {
      current = make(unit, unit || 'Other pages');
      if (recovered.has(original)) current.recovered = recovered.get(original).page;
    }
    // Two lessons can share a sheet. Keep the original page link for each part.
    let offset = 0;
    if (!index && !useSaved) {
      for (let i = 1; i < page.rows.length; i++) {
        const row = page.rows[i];
        if (row.grid || row.text.length >= 100) continue;
        const nextUnit = unitKey(row.text);
        const nextLesson = row.text.match(LESSON)?.[0];
        if (nextUnit && nextUnit !== lastUnit) {
          unit = row.text;
          lastUnit = nextUnit;
          lastLesson = '';
        } else if (nextLesson && nextLesson !== lastLesson) {
          lastLesson = nextLesson;
        } else continue;
        current.pages.push({ ...page, rows: page.rows.slice(offset, i) });
        offset = i;
        current = make(unit, row.text);
      }
    }
    current.pages.push(offset ? { ...page, rows: page.rows.slice(offset) } : page);
  }
  for (const u of indexUnits) {
    const lesson = result.find(l => unitKey(l.unit) === u.key);
    if (lesson) lesson.indexEntries = u.entries;
  }
  return result;
}

const HAN = /\p{Script=Han}/u;
const TONES = /[āáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜü]/iu;
// Original PDF lines can contain pronunciation notes beside the sentence.
export function cardSpeech(text, lang) {
  if (!lang?.startsWith('zh')) return text;
  return text.replace(/[(（][^()（）]*[)）]|[\p{Script=Latin}\p{M}’']+/gu,
    t => TONES.test(t.normalize('NFC')) ? '' : t).trim();
}
const INDEX = /^(\p{Nd}{1,5})\s*[.、)．:]\s*/u;
// A bilingual dictionary line often has no dot after the index, e.g. "41 不同 bù tóng different".
const NUMBERED_GLOSS = /^(?:(\d{1,5})\s*)?(\p{Script=Han}(?:\s*(?:\p{Script=Han}|[|¹²³]|\(\s*\p{Script=Han}\s*\))){0,11})\s*([a-züāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜ’'\/()-]+)(?:\s+(.*))?$/iu;
const unreadable = s => !/\p{L}/u.test(s) || /\[check\]|�|□{2,}/iu.test(s);
const segments = new Map();
function wordTokens(s, lang) {
  if (typeof Intl.Segmenter === 'function') {
    if (!segments.has(lang)) segments.set(lang, new Intl.Segmenter(lang, { granularity: 'word' }));
    return Array.from(segments.get(lang).segment(s)).filter(t => t.isWordLike && /\p{L}/u.test(t.segment));
  }
  return Array.from(s.matchAll(/[\p{L}\p{M}]+(?:['’-][\p{L}\p{M}]+)*/gu), m => ({ segment: m[0], index: m.index }));
}

// Printed glosses and pronunciation stay separate from the front and from speech.
function entry(raw, lang, sentence) {
  let text = raw.trim(), pronunciation = '', meaning = '';
  const annotation = text.match(/\s*(?:\(([^()]+)\)|\/([^/]+)\/|\[([^\]]+)\])/u);
  if (annotation && (TONES.test(annotation[0]) || annotation[2] || annotation[3])) {
    pronunciation = annotation[0].trim();
    text = text.replace(annotation[0], ' ').trim();
  }
  const pair = text.split(sentence ? /\s+[–—=]\s+|\t+/u : /\s+[–—=:-]\s+|\t+|\s*[:：]\s+/u);
  if (pair.length === 2 && pair.every(Boolean)) [text, meaning] = pair;
  if (lang.startsWith('zh')) {
    const zh = text.match(/^([\p{Script=Han}，。！？、…]+)\s*([a-zāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜü].*)$/iu);
    if (zh) {
      text = zh[1];
      const tail = zh[2].split(/\s+/);
      if (TONES.test(tail[0])) {
        let n = 1;
        while (n < tail.length && TONES.test(tail[n])) n++;
        pronunciation ||= tail.splice(0, n).join(' ');
      }
      meaning ||= tail.join(' ');
    }
  }
  if (lang === 'ar' && !meaning) {
    const ar = text.match(/^([\p{Script=Arabic}\p{M} ]+)\s+([a-z].*)$/iu);
    if (ar) { text = ar[1].trim(); meaning = ar[2]; }
  }
  return { text, meaning, pronunciation };
}

export function extractLesson(lesson, lang = 'en') {
  const targets = [], sentences = [], checks = [], words = [];
  const inventory = { entries: 0, sentences: 0, tokens: 0 };
  let mode = '', pending, lastNumber, standaloneNumber, headword;
  let unresolved = 0;
  let splitter;
  function check(page, reason, missing = false) {
    if (missing) unresolved++;
    checks.push({ page, reason });
  }
  if (lesson.recovered) check(lesson.recovered, 'Check this unit start. It was matched using the contents and vocabulary index.');
  function endSection() {
    if (pending) check(pending.page, 'No readable entries after “' + pending.title + '”.');
    if (standaloneNumber) check(standaloneNumber.page, 'No text for ' + standaloneNumber.text, true);
    pending = standaloneNumber = lastNumber = headword = null;
  }
  for (const page of lesson.pages) {
    if (page.repeated) check(page.n, 'Same text as the previous page. Check for a duplicate scan.');
    if (!page.rows.length) check(page.n, 'No readable page text.');
    const source = { page: page.n, path: page.path, lesson: lesson.id };
    for (let i = 0; i < page.rows.length; i++) {
      const row = page.rows[i], raw = row.text.trim();
      if (!row.grid && i < 6 && (UNIT.test(raw) || LESSON.test(raw) || raw === lesson.title)) continue;
      const head = !row.grid && section(raw);
      if (head) {
        if (pending && head === 'other' && /quick memory|速\s*记/iu.test(raw)) pending = null;
        if (mode !== head) endSection();
        mode = head;
        if (mode === 'words' || mode === 'new') pending = { page: page.n, title: raw };
        continue;
      }
      if (INDEX.test(raw) && !raw.replace(INDEX, '')) {
        if (standaloneNumber) check(standaloneNumber.page, 'No text for ' + standaloneNumber.text, true);
        standaloneNumber = { page: page.n, text: raw };
        continue;
      }
      if (/^\d+$/u.test(raw) && mode !== 'words') continue;
      // Multiple senses can be separated by example sentences, even across a page break.
      if (headword && !row.grid && /^\(\d+\)\s*(?:pt|n|v|adj|adv|m|pron|prep|conj)\s*\./iu.test(raw)) {
        headword.meaning = [headword.meaning, raw].filter(Boolean).join('\n');
        continue;
      }
      let line = (standaloneNumber ? standaloneNumber.text + ' ' : '') + raw;
      standaloneNumber = null;
      const gloss = lang.startsWith('zh') && !row.grid && line.match(NUMBERED_GLOSS);
      const numberedGloss = gloss && !gloss[3].startsWith('(') &&
        (TONES.test(gloss[3]) || /^(?:pt|n|v|adj|adv|m|pron|prep|conj)\s*\./i.test(gloss[4] || ''));
      const next = page.rows[i + 1];
      const paired = lang.startsWith('zh') && !row.grid && /^\d*\s*[\p{Script=Han}]{1,10}$/u.test(raw)
        && next && /^[a-z(\[]/iu.test(next.text) && !HAN.test(next.text) && !section(next.text) && !UNIT.test(next.text) && !LESSON.test(next.text);
      if (paired && (mode === 'words' || row.blockSize === 2 || /^\d/u.test(raw))) {
        line += ' ' + next.text;
        i++;
      }
      // In Chinese word-list blocks the headword and the lines of its gloss are
      // separate reader sentences. They belong on opposite sides of one card.
      else if ((mode === 'words' || row.grid) && row.blockSize > 1 && HAN.test(raw)) {
        const tail = page.rows.slice(i + 1, i + row.blockSize);
        if (tail.every(t => !HAN.test(t.text) && !section(t.text) && !INDEX.test(t.text))) {
          line += ' ' + tail.map(t => t.text).join(' ');
          i += tail.length;
        }
      }
      const numbered = line.split(/\s+(?=\p{Nd}{1,5}[.、)．]\s*\p{L})/u);
      if (mode === 'words' && !row.grid && (/[。！？!?.؟]$/u.test(raw) || numberedGloss) && !INDEX.test(line)) {
        endSection();
        mode = 'other';
      }
      const listed = row.grid || numberedGloss || (paired && line !== raw) || mode === 'words'
        || (numbered.length > 1 && mode !== 'new' && mode !== 'text' && mode !== 'other');
      let pieces = listed ? numbered.flatMap(part => part.split(row.grid ? /[，،,]\s*/u : /[，、,;；]\s*(?=\p{Nd}+[.)、．])/u)) : [line];
      if (row.printed && !listed && !INDEX.test(line) && typeof Intl.Segmenter === 'function') {
        splitter ||= new Intl.Segmenter(lang, { granularity: 'sentence' });
        pieces = Array.from(splitter.segment(line), s => s.segment);
      }
      for (const piece of pieces) {
        const index = piece.match(INDEX) || (listed && piece.match(/^(\d{1,5})\s*(?=\p{L})/u));
        const hasLabel = index && (listed || mode === 'new');
        const plain = (hasLabel ? piece.slice(index[0].length) : piece).trim();
        const n = hasLabel ? Number(index[1].normalize('NFKC').replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d))) : null;
        if (hasLabel) {
          if (!lesson.indexEntries?.length && n > lastNumber + 1 && lastNumber > 0 && n <= lastNumber + 100) {
            for (let k = lastNumber + 1; k < n; k++) check(page.n, 'Missing number ' + k + '.', true);
          }
          lastNumber = n;
        }
        if (lang.startsWith('zh') && !HAN.test(plain) && TONES.test(plain) && !row.grid) continue;
        if (listed || mode === 'new') pending = null;
        if (unreadable(plain)) { check(page.n, piece || 'Unreadable text.', true); continue; }
        if (/[\x00-\x08\x0e-\x1f]/u.test(plain)) check(page.n, 'Unclear character in ' + piece);
        const card = { ...source, text: plain, source: piece, number: n,
          mode: listed ? 'word' : 'sentence', section: mode };
        if (listed || mode === 'new') {
          Object.assign(card, entry(plain, lang, !listed));
          if (numberedGloss && (!card.pronunciation || card.text !== gloss[2])) {
            card.text = gloss[2];
            card.pronunciation = gloss[3];
            card.meaning = gloss[4] || '';
          }
          if (unreadable(card.text)) { check(page.n, piece, true); continue; }
          headword = numberedGloss ? card : null;
        }
        if (listed) inventory.entries++;
        else inventory.sentences++;
        const tokens = listed ? [] : wordTokens(card.text, lang)
          .filter(t => !lang.startsWith('zh') || !TONES.test(t.segment));
        inventory.tokens += tokens.length;
        if (listed) targets.push(card);
        else sentences.push(card);
        for (const token of tokens) words.push({ ...source, mode: 'word', text: token.segment, context: card.text, contextOffset: token.index });
      }
    }
  }
  endSection();
  let recovered = 0;
  const normalized = s => s.replace(/\s/g, '');
  for (const t of lesson.indexEntries || []) {
    if (t.uncertain) check(t.page, 'Verify the printed page number for ' + t.number + ' ' + t.text + ' in the index.');
    const same = targets.find(c => c.number === t.number);
    const matches = c => normalized(c.text) === normalized(t.text);
    if (same) {
      if (!matches(same)) check(same.page, 'No. ' + t.number + ' differs from the index on p.' + t.page + ' (' + t.text + ').');
      continue;
    }
    const unnumbered = targets.find(c => !c.number && matches(c));
    if (unnumbered) {
      for (const c of targets) if (!c.number && c.source === unnumbered.source) c.number = t.number;
      continue;
    }
    targets.push({ ...t, section: 'index', mode: 'word', lesson: lesson.id });
    recovered++;
    inventory.entries++;
  }
  const byNumber = new Map();
  if (lesson.indexEntries?.length) {
    targets.sort((a, b) => (a.number || Infinity) - (b.number || Infinity));
    const numbered = targets.filter(c => c.number);
    const indexNumbers = lesson.indexEntries.map(t => t.number);
    const low = Math.min(...indexNumbers), high = Math.max(...indexNumbers);
    for (const c of numbered) {
      if (c.number < low - 1 || c.number > high + 1) {
        check(c.page, 'Verify number ' + c.number + ' against the index.');
        continue;
      }
      const old = byNumber.get(c.number);
      if (!old) { byNumber.set(c.number, c); continue; }
      if (normalized(old.text) !== normalized(c.text)) {
        check(c.page, 'Two readings for ' + c.number + ' · ' + old.text + ' / ' + c.text + '. Both are in Every word.');
        const t = lesson.indexEntries.find(x => x.number === c.number);
        if (t && normalized(c.text) === normalized(t.text)) byNumber.set(c.number, c);
      }
    }
    const numbers = new Set(numbered.map(c => c.number));
    if (high - low < 1000) for (let k = low; k <= high; k++) {
      if (!numbers.has(k)) check(lesson.indexEntries[0].page, 'Missing number ' + k + '.', true);
    }
  }
  const seen = new Set(), entries = new Set();
  const listed = targets.filter(c => {
    const key = [c.number, normalized(c.text), c.meaning, c.pronunciation].join('|');
    if (entries.has(key)) return false;
    entries.add(key);
    seen.add(normalized(c.text));
    return true;
  });
  const extra = words.filter(w => !seen.has(normalized(w.text)) && seen.add(normalized(w.text)));
  const explicit = sentences.filter(c => c.section === 'new');
  const dialogue = sentences.filter(c => c.section === 'text');
  const focus = explicit.length ? explicit : dialogue.length ? dialogue : sentences;
  const origin = explicit.length ? 'New sentences' : dialogue.length ? 'Dialogue or text' : 'Page text';
  const items = [...targets, ...sentences, ...words];
  items.forEach((c, i) => { c.id = lesson.id + '-' + i; });
  return { ...lesson, recovered, inventory, unresolved, targets, numbered: [...byNumber.values()], listed, sentences, focus, origin, words, extra, checks };
}
