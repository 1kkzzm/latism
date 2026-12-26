// TikZ pictures for people who open a share link without signing in: the ones the notes hold, and nothing else.
// Run: node --import tsx --test scripts/tikz-guest-test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const data = await fs.mkdtemp(path.join(os.tmpdir(), 'latism-guest-'));
process.env.DATA_DIR = data;
const { noteHasText } = await import('../server/src/tikz.ts');

const token = 'T'.repeat(32);
const plain = '\\draw (0,0) -- (1,1);';
const quoted = '\\begin{tikzpicture}\n  \\draw[->] (0,0) -- (2,1);\n\\end{tikzpicture}';
const note = ['```tikz', plain, '```', '', '> [!info] Picture', '> ```tikz', ...quoted.split('\n').map((l) => `> ${l}`), '> ```', ''].join('\n');

let server;
let base;
before(async () => {
  for (const [id, extra] of [['aaaaaaaaaaaa', { shareToken: token }], ['bbbbbbbbbbbb', {}]]) {
    const dir = path.join(data, 'projects', id);
    await fs.mkdir(path.join(dir, 'files'), { recursive: true });
    await fs.writeFile(path.join(dir, 'files', 'Note.md'), note);
    const now = new Date().toISOString();
    await fs.writeFile(
      path.join(dir, 'project.json'),
      JSON.stringify({ id, name: 'V', kind: 'vault', mainFile: 'Note.md', engine: 'pdflatex', createdAt: now, updatedAt: now, owner: 'o@x.test', ...extra }),
    );
  }
  const port = await new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: fileURLToPath(new URL('../server', import.meta.url)),
    // Sign-in on (nobody can finish it with these keys), and a sandbox image that is not there: TeX never runs.
    env: {
      ...process.env, DATA_DIR: data, PORT: String(port), HOST: '127.0.0.1', AI_AGENT: 'off', TEX_SANDBOX: 'docker', TEX_IMAGE: 'latism-test/no-such-image',
      GOOGLE_CLIENT_ID: 'test', GOOGLE_CLIENT_SECRET: 'test', SESSION_SECRET: 'test-session-secret-test-session-secret',
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${base}/api/me`).catch(() => null)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('the server did not start');
});
after(async () => {
  server?.kill();
  await new Promise((r) => (server && server.exitCode === null ? server.once('exit', r) : r()));
  await fs.rm(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const post = async (url, body, headers = {}) =>
  (await fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })).status;
const tikz = (id, share, source) => post(`/api/projects/${id}/tikz${share ? `?share=${share}` : ''}`, { source });

test('a block is found in a callout or a list as well', () => {
  assert.ok(noteHasText(note, plain));
  assert.ok(noteHasText(note, quoted));
  assert.ok(noteHasText('- item\n\n  ```tikz\n  \\draw (0,0);\n    \\fill (1,1);\n  ```', '\\draw (0,0);\r\n  \\fill (1,1);'));
  assert.ok(!noteHasText(note, '\\draw (0,0) -- (9,9);'));
  assert.ok(!noteHasText(note, ' \n> '));
});

test('a guest with the link may draw what the notes hold', async () => {
  // 503: let through, all the way to TeX, which is not there in this test.
  assert.equal(await tikz('aaaaaaaaaaaa', token, plain), 503);
  assert.equal(await tikz('aaaaaaaaaaaa', token, quoted), 503);
});

test('and nothing else', async () => {
  assert.equal(await tikz('aaaaaaaaaaaa', token, '\\input{/etc/passwd}'), 403);
  assert.equal(await tikz('aaaaaaaaaaaa', token, ''), 403);
  assert.equal(await tikz('aaaaaaaaaaaa', null, plain), 401);
  assert.equal(await tikz('aaaaaaaaaaaa', 'W'.repeat(32), plain), 404);
  assert.equal(await tikz('bbbbbbbbbbbb', token, plain), 404);
  for (const rest of ['compile', 'duplicate', 'files', 'tikz/x', 'export-latex']) {
    assert.equal(await post(`/api/projects/aaaaaaaaaaaa/${rest}?share=${token}`, { source: plain }), 401, rest);
  }
  assert.equal(await post(`/api/projects/aaaaaaaaaaaa/tikz?share=${token}`, { source: plain }, { Origin: 'https://evil.test' }), 403);
});
