// Obsidian callouts in vault notes (client/src/vault/callouts.ts).
// Run: node --import tsx --test scripts/callout-test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import markdownit from 'markdown-it';
import { calloutPlugin, parseCallout } from '../client/src/vault/callouts.ts';

const md = markdownit({ html: false, breaks: true }).use(calloutPlugin);
/** The page without the icons and line numbers, which only make failures hard to read. */
const render = (...lines) => md.render(lines.join('\n')).replace(/<svg class="([a-z-]+)".*?<\/svg>/g, '<$1>').replace(/ data-src="[^"]*"/g, '').replace(/\n/g, '');

test('reads the first line: type, other names, fold and title', () => {
  const read = (line) => {
    const c = parseCallout(line);
    return c && [c.type, c.color, c.fold, c.title, c.tagLength];
  };
  assert.deepEqual(read('[!TIP]'), ['tip', 'cyan', null, 'Tip', 6]);
  assert.deepEqual(read('[!warning]- Mind the *gap*'), ['warning', 'orange', '-', 'Mind the *gap*', 11]);
  assert.deepEqual(read('[!faq]+ Why?'), ['faq', 'orange', '+', 'Why?', 7]);
  assert.deepEqual(read('[!note|wide] A'), ['note', 'blue', null, 'A', 12]);
  assert.deepEqual(read('[!my-own_type]'), ['my-own_type', 'blue', null, 'My own type', 14]);
  assert.deepEqual(read('[!constructor]'), ['constructor', 'blue', null, 'Constructor', 14]);
  for (const line of ['[!tip](x.md)', '[!tip]text', '[tip] a', '[!]', '[! ]', 'a [!tip]', '']) assert.equal(read(line), null, line);
});

test('a callout has an icon, a title and a body, all in Markdown', () => {
  assert.equal(
    render('> [!tip] Use **this**', '> one', '> two', '>', '> - item'),
    '<div class="callout" data-color="cyan"><div class="callout-title"><callout-icon><span class="callout-name">Use <strong>this</strong></span></div>' +
      '<div class="callout-body"><p>one<br>two</p><ul><li>item</li></ul></div></div>',
  );
});

test('a title alone has no empty body, and a body may start after a blank line', () => {
  assert.ok(!render('> [!info] Only a title').includes('callout-body'));
  assert.match(render('> [!info]', '>', '> text'), /<span class="callout-name">Info<\/span><\/div><div class="callout-body"><p>text<\/p><\/div><\/div>$/);
  assert.match(render('> [!info]', '> - item'), /<div class="callout-body"><ul><li>item<\/li><\/ul><\/div><\/div>$/);
});

test('"-" starts folded and "+" open', () => {
  assert.match(render('> [!bug]- A', '> b'), /^<details class="callout" data-color="red"><summary class="callout-title">.*<callout-fold><\/summary><div class="callout-body">.*<\/div><\/details>$/);
  assert.match(render('> [!bug]+ A', '> b'), /^<details class="callout" data-color="red" open>/);
});

test('callouts nest, and ordinary quotes stay quotes', () => {
  const html = render('> [!question] A', '> > [!todo] B', '> > > plain', '', 'after');
  assert.match(html, /data-color="orange".*data-color="blue".*<blockquote><p>plain<\/p><\/blockquote><\/div><\/div><\/div><\/div><p>after<\/p>$/);
  assert.equal(render('> quote', '> [!tip] not first'), '<blockquote><p>quote<br>[!tip] not first</p></blockquote>');
  assert.match(render('> > [!tip] inner'), /^<blockquote><div class="callout" data-color="cyan">.*<\/div><\/blockquote>$/);
});

test('HTML in a title is text', () => {
  const html = render('> [!tip] <img src=x onerror=alert(1)>');
  assert.ok(html.includes('&lt;img') && !html.includes('<img'));
  assert.ok(!render('> [!"onclick="x] a').includes('onclick="x'));
});
