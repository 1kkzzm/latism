// Link previews (server/src/linkPreview.ts): a share link names its project, any other link gives nothing away.
// Run: node --import tsx --test scripts/preview-test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const data = await fs.mkdtemp(path.join(os.tmpdir(), 'latism-preview-'));
process.env.DATA_DIR = data;
process.env.TEX_SANDBOX = 'docker'; // never run a TeX installed on this computer
process.env.TEX_IMAGE = 'latism-test/no-such-image';
const { cardSource, linkCard, previewFor, sharedProject, texText, withPreview } = await import('../server/src/linkPreview.ts');
const { projectDir } = await import('../server/src/projects.ts');
const index = (await fs.readFile(new URL('../client/index.html', import.meta.url), 'utf8')).replaceAll('__ORIGIN__', 'https://x.test');
after(() => fs.rm(data, { recursive: true, force: true }));

const token = 'A'.repeat(32);
const make = async (id, extra) => {
  await fs.mkdir(path.join(projectDir(id), 'files'), { recursive: true });
  const now = new Date().toISOString();
  const meta = { id, name: 'Ôn tập', mainFile: 'main.tex', engine: 'pdflatex', createdAt: now, updatedAt: now, owner: 'owner@x.test', ...extra };
  await fs.writeFile(path.join(projectDir(id), 'project.json'), JSON.stringify(meta));
};
await make('aaaaaaaaaaaa', { shareToken: token });
await make('bbbbbbbbbbbb', { kind: 'vault', name: 'Ghi chú', shareToken: token, shareRole: 'editor' });
await make('cccccccccccc', { name: 'Secret thesis' });

const content = (html, key) => new RegExp(`<meta (?:property|name)="${key}" content="([^"]*)"`).exec(html)?.[1];
const O = 'https://x.test';

test('a share link shows the name, its own address and its own picture', async () => {
  const p = await previewFor(O, 'project', 'aaaaaaaaaaaa', token);
  assert.equal(p.title, 'Ôn tập');
  assert.match(p.description, /^LaTeX project on Latism\. .*no sign-in needed/);
  assert.equal(p.url, `${O}/project/aaaaaaaaaaaa?share=${token}`);
  assert.match(p.image.url, new RegExp(`^${O}/preview/aaaaaaaaaaaa\\.jpg\\?share=${token}&v=[0-9a-f]{16}$`));
  const html = withPreview(index, p);
  assert.equal(content(html, 'og:title'), 'Ôn tập');
  assert.equal(content(html, 'og:url'), p.url);
  assert.equal(content(html, 'og:image'), p.image.url.replace('&', '&amp;'));
  assert.equal(content(html, 'og:image:width'), '1200');
  assert.match(html, /<title>Ôn tập – Latism<\/title>/);
  assert.ok(!html.includes('owner@x.test'));
});

test('a vault is called a vault, whichever address its link used', async () => {
  const p = await previewFor(O, 'project', 'bbbbbbbbbbbb', token);
  assert.match(p.description, /^Markdown vault on Latism\. .*sign in to edit/);
  assert.equal(p.url, `${O}/vault/bbbbbbbbbbbb?share=${token}`);
});

test('without a valid share link, a real project looks like one that does not exist', async () => {
  const missing = JSON.stringify(await previewFor(O, 'project', 'dddddddddddd', null));
  for (const [id, t] of [['cccccccccccc', null], ['cccccccccccc', token], ['aaaaaaaaaaaa', null], ['aaaaaaaaaaaa', 'B'.repeat(32)], ['aaaaaaaaaaaa', 'short']]) {
    const p = await previewFor(O, 'project', id, t);
    assert.equal(JSON.stringify(p).replaceAll(id, 'dddddddddddd'), missing);
    assert.equal(p.image, undefined);
    assert.equal(await sharedProject(id, t), null);
  }
});

test('a name cannot break out of the page', () => {
  const name = '"><script>alert(1)</script> $& $1 $` & Co';
  const html = withPreview(index, { pageTitle: name, title: name, description: name, url: `${O}/`, image: { url: `${O}/a.jpg`, alt: name } });
  assert.equal(html.match(/<script/g).length, index.match(/<script/g).length);
  assert.equal(content(html, 'og:title'), '&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt; $&amp; $1 $` &amp; Co');
});

test('a name cannot run TeX commands on its card', () => {
  assert.equal(texText('50% \\input{x} #1_a'), '50{\\char"25} {\\char"5C}input{\\char"7B}x{\\char"7D} {\\char"23}1{\\char"5F}a');
  assert.equal(texText('📚 Mạng\nmáy 計算 tính'), 'Mạng máy tính');
  assert.ok(!cardSource({ name: '\\input{/etc/passwd}', kind: 'vault' }).includes('\\input'));
});

test('no picture rather than an error when TeX is not available', async () => {
  assert.equal(await linkCard(await sharedProject('aaaaaaaaaaaa', token)), null);
});
