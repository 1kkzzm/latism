// Highlights in vault notes (client/src/vault/inlineSyntax.ts, highlight.ts).
// Run: node --import tsx --test scripts/highlight-test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import markdownit from 'markdown-it';
import { calloutPlugin } from '../client/src/vault/callouts.ts';
import { PICTURE, applyChanges, clearHighlightAt, partsIn, planHighlight } from '../client/src/vault/highlight.ts';
import { highlightPlugin } from '../client/src/vault/inlineSyntax.ts';
import { stripHighlights } from '../client/src/vault/links.ts';

const md = markdownit({ html: false, breaks: true, linkify: true }).use(calloutPlugin).use(highlightPlugin);
const inline = (source) => md.renderInline(source);

/** `note` has the selection between "‹" and "›"; gives the note after pressing Highlight. */
function press(note) {
  const from = note.indexOf('‹');
  const to = note.indexOf('›') - 1;
  const text = note.replace(/[‹›]/g, '');
  const plan = planHighlight(text, [{ from, to }]);
  return plan && applyChanges(text, plan.changes);
}

test('==text== is a highlight, "a == b" is not', () => {
  assert.equal(inline('a ==b c== d'), 'a <mark>b c</mark> d');
  assert.equal(inline('==**b** c=='), '<mark><strong>b</strong> c</mark>');
  assert.equal(inline('x==(y)==z'), 'x<mark>(y)</mark>z');
  for (const plain of ['a == b == c', 'a === b === c', '==a', '====', '`==a==`', '\\==a==', '== a ==']) assert.ok(!inline(plain).includes('<mark>'), plain);
});

test('the editor reads the same highlights as the reading view', () => {
  const lit = (text) => partsIn(text, 0, text.length).flatMap((p) => p.units.filter((u) => u.lit).map((u) => u.ch)).join('');
  assert.equal(lit('a ==b c== d'), 'bc');
  assert.equal(lit('x==(y)==z a == b == c ===d==='), '(y)');
  assert.equal(lit('`==a==` [[==b==]] $c==d$ e==f'), '');
});

test('puts the marks around the text, not the space or the Markdown beside it', () => {
  assert.equal(press('one‹ two ›three'), 'one ==two== three');
  assert.equal(press('‹# Title\n\ntext›'), '# ==Title==\n\n==text==');
  assert.equal(press('- ‹one\n- [ ] two\n  - three›\n'), '- ==one==\n- [ ] ==two==\n  - ==three==\n');
  assert.equal(press('> ‹a\n> b›'), '> ==a\n> b==');
  assert.equal(press('| ‹a | b |\n| --- | --- |\n| c› | d |'), '| ==a== | ==b== |\n| --- | --- |\n| ==c== | d |');
  assert.equal(press('‹> [!tip] Title\n> body›'), '> [!tip] ==Title==\n> ==body==');
  assert.equal(press('a ‹b\n$$\nx\n$$\nc› d'), 'a ==b==\n$$\nx\n$$\n==c== d');
});

test('a part takes up only its own lines', () => {
  const note = '- a\n  $$\n  x\n  $$\n  b\n\n> [!tip] c\n> d\n> $$\n> x\n> $$\n> e';
  assert.deepEqual(partsIn(note, 0, note.length).map((p) => note.slice(p.from, p.to)), ['a', '  b', '[!tip] c', '> d', '> e']);
});

test('never cuts bold, links, math or code in two', () => {
  assert.equal(press('a **b ‹c** d› e'), 'a ==**b c** d== e');
  assert.equal(press('a **‹b›** c'), 'a ==**b**== c');
  assert.equal(press('a **b ‹c› d** e'), 'a **b ==c== d** e');
  assert.equal(press('a**‹b› c**d'), 'a==**b c**==d');
  assert.equal(press('a [t‹e›xt](u) b'), 'a [t==e==xt](u) b');
  assert.equal(press('a [te‹xt](u) b›'), 'a ==[text](u) b==');
  assert.equal(press('a $x‹ + y$ b› c'), 'a ==$x + y$ b== c');
  assert.equal(press('$a_{x}$ và ‹$b_{y}$, c› d'), '$a_{x}$ và ==$b_{y}$, c== d');
  assert.equal(press('a [[No‹te|na›me]] b'), 'a ==[[Note|name]]== b');
  assert.equal(press('a `co‹de` b› c'), 'a ==`code` b== c');
  assert.equal(press('a=‹b› c'), '==a=b== c');
  assert.equal(press('‹see https://a.b/c› d'), '==see <https://a.b/c>== d');
});

test('grows a highlight, joins two, and clears one from any part of it', () => {
  assert.equal(press('==a ‹b== c› d'), '==a b c== d');
  assert.equal(press('==a ‹b== c ==d› e=='), '==a b c d e==');
  assert.equal(press('==a==‹b›'), '==ab==');
  assert.equal(press('==a ‹b› c== d'), 'a b c d');
  assert.equal(press('x ‹==a== ==b==› y'), 'x a b y');
  assert.equal(press('x ‹==a== c ==b==› y'), 'x ==a c b== y');
  assert.equal(press('‹==a==\n\n==b==›'), 'a\n\nb');
  assert.equal(press('‹==a==\n\nb›'), '==a==\n\n==b==');
  assert.deepEqual(applyChanges('x ==ab== y', clearHighlightAt('x ==ab== y', 5)), 'x ab y');
  assert.equal(clearHighlightAt('x ==ab== y', 1), null);
});

test('code, formulas on their own and empty space cannot be highlighted', () => {
  for (const note of ['```\n‹a›\n```', '$$\n‹a›\n$$', 'a‹ ›b', '‹---›', 'a‹\n\n›b']) assert.equal(press(note), null, note);
});

test('outlines and counts leave the marks out', () => {
  assert.equal(stripHighlights('==a b== == c, x==y, ==d=='), 'a b == c, x==y, d');
  assert.equal(stripHighlights('a == b'), 'a == b');
});

// Random notes and selections: a highlight changes nothing a reader sees but the colour, in both readers.
test('whatever is selected, only the colour changes', () => {
  let seed = 7;
  const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const pick = (list) => list[random(list.length)];
  const bits = ['a', 'bc', 'đề', 'x1', ' ', ' ', ' ', ' ', '.', '(', ')', '"', '=', '**', '**', '*', '_', '~~', '==', '==', '`c d`', '[t u](https://a.b/c)', '\\*', '&amp;', '<b>', '!'];
  const line = (of = bits) => Array.from({ length: 1 + random(12) }, () => pick(of)).join('').trim() || 'w';
  // Bold does run on from a title into the text below it, in the editor.
  const title = () => line(bits.filter((b) => !/[*_~`]/.test(b)));
  const blocks = [
    () => line(),
    () => `${line()}\n${line()}`,
    () => `## ${line()}`,
    () => `- ${line()}\n- ${line()}`,
    () => `> ${line()}\n> ${line()}`,
    () => `> [!tip] ${title()}\n> ${line()}`,
  ];
  const unmarked = (html) => html.replace(/<\/?mark>/g, '');
  /** What each reader draws highlighted, without spaces. */
  const inView = (html) =>
    [...html.matchAll(/<mark>([^]*?)<\/mark>/g)].map((m) => md.utils.unescapeAll(m[1].replace(/<img[^>]*>/g, PICTURE).replace(/<[^>]*>|\s/g, ''))).join('');
  const inEditor = (text) =>
    partsIn(text, 0, text.length).flatMap((p) => p.units.filter((u) => u.lit).map((u) => u.ch ?? '&')).join('');
  let done = 0;
  for (let n = 0; n < 6000; n++) {
    const text = Array.from({ length: 1 + random(2) }, () => pick(blocks)()).join('\n\n');
    const from = random(text.length);
    const to = from + 1 + random(text.length - from);
    const plan = planHighlight(text, [{ from, to }]);
    if (!plan) continue;
    const next = applyChanges(text, plan.changes);
    const html = md.render(next);
    const why = JSON.stringify({ n, text, picked: text.slice(from, to), next });
    if (!plan.clears) assert.equal(unmarked(html), unmarked(md.render(text)), why);
    assert.equal(inView(html), inEditor(next), why);
    done++;
  }
  assert.ok(done > 3000, String(done));
});
