// What the server takes out of a TeX run (server/src/texOutput.ts): never through a link, never half a PDF.
// Run: node --import tsx --test scripts/output-test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const data = await fs.mkdtemp(path.join(os.tmpdir(), 'latism-output-'));
process.env.DATA_DIR = data;
const out = await import('../server/src/texOutput.ts');
const { buildDir, projectDir } = await import('../server/src/projects.ts');

const id = 'abcdefghij12';
const build = buildDir(id);
const secret = path.join(data, 'github.json');
const pdf = (body, whole = true) => `%PDF-1.7\n${body}\n${'x'.repeat(64)}\n${whole ? '%%EOF\n' : ''}`;
const inBuild = (name) => path.join(build, name);

/** File links need a privilege on Windows; folder junctions do not. */
let fileLinks = true;
before(async () => {
  await fs.mkdir(build, { recursive: true });
  await fs.writeFile(secret, pdf('SECRET'));
  await fs.symlink(secret, inBuild('probe')).catch(() => (fileLinks = false));
  await fs.rm(inBuild('probe'), { force: true });
});
after(() => fs.rm(data, { recursive: true, force: true }));

test('reads a plain file of the build folder, up to the limit', async () => {
  await fs.writeFile(inBuild('main.log'), 'This is pdfTeX');
  assert.equal((await out.readBuildFile(build, inBuild('main.log'))).toString(), 'This is pdfTeX');
  assert.equal((await out.readBuildFile(build, inBuild('main.log'), 4)).toString(), 'This');
  assert.equal(await out.readBuildFile(build, inBuild('missing.log')), null);
  assert.equal(await out.readBuildFile(build, build), null, 'a folder is not a file');
});

test('does not read a log that is a link to a file of the server', async (t) => {
  if (!fileLinks) return t.skip('this account cannot make file links');
  await fs.rm(inBuild('main.log'), { force: true });
  await fs.symlink(secret, inBuild('main.log'));
  assert.equal(await out.readBuildFile(build, inBuild('main.log')), null);
  await fs.rm(inBuild('main.log'));
});

test('does not publish a PDF that is a link', async (t) => {
  if (!fileLinks) return t.skip('this account cannot make file links');
  await fs.symlink(secret, inBuild('linked.pdf'));
  assert.equal(await out.publishPdf(id, 'linked'), 'none');
  assert.equal(await out.publishedPdf(id, 'linked'), null);
  await fs.rm(inBuild('linked.pdf'));
});

test('does not read through a linked folder, and replaces one in the way', async () => {
  const elsewhere = path.join(data, 'elsewhere');
  await fs.mkdir(elsewhere, { recursive: true });
  await fs.writeFile(path.join(elsewhere, 'a.svg'), 'SECRET');
  await fs.symlink(elsewhere, inBuild('tikz'), 'junction');
  assert.equal(await out.readBuildFile(build, inBuild('tikz/a.svg')), null);
  await out.ensureBuildFolder(build, 'tikz');
  assert.ok((await fs.lstat(inBuild('tikz'))).isDirectory(), 'now a real folder');
  assert.equal(await fs.readFile(path.join(elsewhere, 'a.svg'), 'utf8'), 'SECRET', 'the linked folder is left alone');
});

test('writing replaces a link instead of writing through it', async (t) => {
  if (!fileLinks) return t.skip('this account cannot make file links');
  const before = await fs.readFile(secret, 'utf8');
  await fs.symlink(secret, inBuild('.latism-files'));
  await out.writeBuildFile(inBuild('.latism-files'), 'main.tex');
  assert.equal(await fs.readFile(secret, 'utf8'), before);
  assert.equal(await fs.readFile(inBuild('.latism-files'), 'utf8'), 'main.tex');
});

test('a pipe in the build folder does not hang the server', { timeout: 5000 }, async (t) => {
  if (process.platform === 'win32') return t.skip('no named pipes in folders on Windows');
  execFileSync('mkfifo', [inBuild('pipe.log')]);
  assert.equal(await out.readBuildFile(build, inBuild('pipe.log')), null);
});

test('publishes whole PDFs only and keeps the last good one', async () => {
  await fs.writeFile(inBuild('main.pdf'), pdf('one'));
  assert.equal(await out.publishPdf(id, 'main'), 'new');
  assert.equal(await out.publishPdf(id, 'main'), 'same');
  const file = await out.publishedPdf(id, 'main');
  assert.ok(file.startsWith(path.join(projectDir(id), 'pdf')));
  const v1 = await out.pdfVersion(file);

  // TeX is still writing, or stopped halfway.
  await fs.writeFile(inBuild('main.pdf'), pdf('two', false));
  assert.equal(await out.publishPdf(id, 'main'), 'none');
  assert.match(await fs.readFile(file, 'utf8'), /one/);
  assert.equal(await out.pdfVersion(file), v1);

  // TeX removed its PDF after a fatal error.
  await fs.rm(inBuild('main.pdf'));
  assert.equal(await out.publishPdf(id, 'main'), 'none');
  assert.equal(await out.publishedPdf(id, 'main'), file);

  await fs.writeFile(inBuild('main.pdf'), pdf('three!'));
  assert.equal(await out.publishPdf(id, 'main'), 'new');
  assert.match(await fs.readFile(file, 'utf8'), /three/);
  assert.notEqual(await out.pdfVersion(file), v1);
  assert.deepEqual((await fs.readdir(path.dirname(file))).filter((n) => n.endsWith('.tmp')), [], 'no leftovers');
});

test('a project compiled before PDFs were published gets its PDF on first use', async () => {
  const old = 'zyxwvutsrq98';
  await fs.mkdir(buildDir(old), { recursive: true });
  await fs.writeFile(path.join(buildDir(old), 'thesis.pdf'), pdf('old build'));
  await fs.writeFile(path.join(buildDir(old), 'fig-eps-converted-to.pdf'), pdf('figure'));
  assert.deepEqual(await out.jobsWithPdf(old), ['thesis']);
  assert.match(await fs.readFile(await out.publishedPdf(old, 'thesis'), 'utf8'), /old build/);
  await out.copyPublishedPdf(old, 'thesis', 'book');
  assert.equal(await out.pdfVersion(await out.publishedPdf(old, 'book')), await out.pdfVersion(await out.publishedPdf(old, 'thesis')));
});
