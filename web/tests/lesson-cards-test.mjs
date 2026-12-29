import assert from 'node:assert/strict';
import { groupLessons, extractLesson, cardPage, cardSpeech } from '../js/lesson-cards.js';

function page(n, ...rows) {
  return { n, path: 'p' + n, rows: rows.map(text => typeof text === 'string' ? { text } : text) };
}

const pages = [
  page(1, '第 1 单 元', 'Unit 1', '目标词语', 'Target words', '1. 啊  2. 爱情  3. 爱人', '5. 安全'),
  page(2, '第一课', '生词 New Words', '1.', '长 (cháng, adj.)', '2. 不同 bù tóng different', '课文', '你好！', '你好！'),
  page(3, '第二课', '新句子', '他去哪儿？', '课文', '我是学生。'),
  page(4, '第2单元', 'Unit 2', { text: '21) 笔记，22) 笔记本', grid: true }, { text: '必须', grid: true }),
  page(5),
];
const groups = groupLessons(pages);
assert.equal(groups.length, 4);
assert.equal(groups[1].unit, groups[2].unit);
assert.notEqual(groups[3].unit, groups[1].unit);
const cards = groups.map(g => extractLesson(g, 'zh-Hans'));
assert.deepEqual(cards[0].targets.map(x => x.text), ['啊', '爱情', '爱人', '安全']);
assert.deepEqual(cards[0].checks, [{ page: 1, reason: 'Missing number 4.' }]);
assert.equal(cards[1].targets[0].text, '长');
assert.equal(cards[1].targets[0].pronunciation, '(cháng, adj.)');
assert.equal(cards[1].targets[1].meaning, 'different');
assert.equal(cards[1].targets[1].pronunciation, 'bù tóng');
assert.deepEqual(cards[1].focus.map(x => x.text), ['你好！', '你好！']);
assert.deepEqual(cards[2].focus.map(x => x.text), ['他去哪儿？']);
assert.equal(cards[2].sentences.length, 2);
assert.deepEqual(cards[3].targets.map(x => x.text), ['笔记', '笔记本', '必须']);
assert.equal(cards[3].checks[0].page, 5);

const prose = extractLesson(groupLessons([page(1, 'Lesson 1', 'Reading', 'A cat saw a cat.', 'A cat saw a cat.')])[0]);
assert.equal(prose.words.length, 10);
assert.equal(prose.extra.length, 4);
assert.equal(prose.focus.length, 2);
assert.equal(prose.words.at(-1).contextOffset, 12);
const lang = extractLesson(groupLessons([page(1, 'الوحدة الأولى', 'الدرس الأول', 'مفردات جديدة', '١. كتاب book', 'الحوار', 'ما اسمك؟')])[0], 'ar');
assert.equal(lang.targets[0].text, 'كتاب');
assert.equal(lang.targets[0].number, 1);
assert.equal(lang.focus[0].text, 'ما اسمك؟');
const doc = { words: ['look', 'after'].map((t, i) => [0, 0, 0, 0, t, i, 1]), sent: [[0, 2]], clause: [[0, 2]], blocks: [[0, 1]], vocabulary: [0] };
const marked = cardPage({ n: 1, path: 'p1' }, doc);
assert.equal(extractLesson(groupLessons([marked])[0]).targets[0].text, 'look after');
const pair = cardPage({ n: 5, path: 'p5' }, { ...doc, words: ['勺子', 'spoon'].map((t, i) => [0, 0, 0, 0, t, i, 1]),
  sent: [[0, 1], [1, 2]], blocks: [[0, 2]], vocabulary: [0, 1] });
const paired = extractLesson(groupLessons([pair])[0], 'zh-Hans');
assert.deepEqual(paired.targets.map(t => [t.text, t.meaning]), [['勺子', 'spoon']]);
assert.deepEqual(paired.inventory, { entries: 1, sentences: 0, tokens: 0 });
const fromContents = groupLessons([page(1),page(2),page(3)], { saved: true, own: false,
  groups: [{ name: 'File 1', items: [{ title: '1A First lesson', pages: [1, 3] }] }] });
assert.deepEqual(fromContents[0].pages.map(p => p.n), [1, 3]);
assert.equal(fromContents[1].pages[0].n, 2);
const long = groupLessons(Array.from({length: 40}, (_, i) => page(i+1)), { saved: true, own: true,
  groups: [{ name: '', items: [{ page: 1, title: 'My chapter' }] }] });
assert.equal(long[0].pages.length, 40);
const indexed = groupLessons([
  page(1, '第1单元(啊—爱情) 1', '第2单元(笔记—边) 6'),
  page(2, '第1单元 Unit 1', '目标词语 Target words', '速记 Quick memory', '1 啊 a pt. particle', '我爱你！'),
  page(3, '第2单元 Unit 2', '3 笔记 bǐjì n. notes', '4 边 biān n. side'),
  page(4, 'Index of Vocabulary', '1 啊 1 2 爱情 1 3 笔记 6 4 边 6'),
]).map(l => extractLesson(l, 'zh-Hans'));
assert.deepEqual(indexed.flatMap(l => l.numbered.map(c => c.text)), ['啊', '爱情', '笔记', '边']);
assert.equal(indexed.find(l => l.recovered)?.recovered, 1);
assert.equal(indexed[1].numbered[1].page, 4);
assert.equal(cards[0].unresolved, 1);
assert.equal(cardSpeech('不同 (bù tóng) different', 'zh-Hans').trim(), '不同  different');
const senses = extractLesson(groupLessons([page(1, '4 安静 ānjìng', '(1) adj. quiet', '这里很安静。', '(2) v. be quiet')])[0], 'zh-Hans');
assert.equal(senses.targets[0].meaning, '(1) adj. quiet\n(2) v. be quiet');
assert.deepEqual(senses.focus.map(t => t.text), ['这里很安静。']);
const shared = groupLessons([page(1, 'Unit 1', 'Lesson 1', 'Dialogue',
  { printed: true, text: 'Who is it? It is me.' }, 'Lesson 2', 'New sentences', 'Take a seat.')]);
assert.deepEqual(shared.map(l => extractLesson(l).focus.map(c => c.text)), [['Who is it?', 'It is me.'], ['Take a seat.']]);
console.log('PASS lesson cards, grid, gaps, translations, fallback, English, Chinese, Arabic, contents');
