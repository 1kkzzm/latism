/**
 * TikZ pictures in vault notes (```tikz blocks), drawn by TeX in the project's sandbox and turned
 * into SVG by dvisvgm. Results are cached in the build folder by the hash of the source, so a note
 * full of pictures only pays for the ones that changed.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { buildDir, HttpError } from './projects.js';
import { ensureBuildFolder, readBuildFile, writeBuildFile } from './texOutput.js';
import { texRunner } from './sandbox.js';
import { runInCompileSlot } from './compile.js';

export const TIKZ_MAX_CHARS = 20_000;
const TIMEOUT_MS = 30_000;

/** Packages and libraries every block gets, so a plain tikzpicture just works. */
export const TIKZ_PREAMBLE = [
  '\\usepackage{amsmath,amssymb}',
  '\\usepackage{tikz}',
  '\\usepackage{tikz-cd}',
  '\\usepackage{pgfplots}',
  '\\pgfplotsset{compat=1.18}',
  '\\usetikzlibrary{arrows.meta,calc,positioning,shapes.geometric,shapes.misc,decorations.pathreplacing,decorations.markings,patterns,intersections,angles,quotes,backgrounds,fit,matrix,through}',
];

/**
 * Splits a block into its own preamble lines and the picture. Everything before \begin{document}
 * (or, without one, before the first \begin{…}) is preamble, like TikZJax; a block with no
 * environment at all is the inside of a tikzpicture.
 */
export function splitTikz(source: string): { preamble: string; body: string } {
  const src = source.replace(/\r\n?/g, '\n').trim();
  const doc = /\\begin\{document\}([\s\S]*?)(?:\\end\{document\}|$)/.exec(src);
  if (doc) {
    const preamble = src.slice(0, doc.index).replace(/\\documentclass(\[[^\]]*\])?\{[^}]*\}/, '');
    return { preamble: preamble.trim(), body: doc[1].trim() };
  }
  const begin = src.search(/\\begin\{/);
  if (begin < 0) return { preamble: '', body: `\\begin{tikzpicture}\n${src}\n\\end{tikzpicture}` };
  return { preamble: src.slice(0, begin).trim(), body: src.slice(begin).trim() };
}

function documentFor(source: string): string {
  const { preamble, body } = splitTikz(source);
  // Vietnamese and other accented text in labels.
  const accented = /[^\x00-\x7f]/.test(source);
  return [
    '\\documentclass[border=2pt]{standalone}',
    '\\usepackage[utf8]{inputenc}',
    accented ? '\\usepackage[T5]{fontenc}' : '\\usepackage[T1]{fontenc}',
    '\\usepackage{lmodern}',
    ...TIKZ_PREAMBLE,
    preamble,
    '\\begin{document}',
    body,
    '\\end{document}',
    '',
  ].join('\n');
}

/** The first TeX error in a log, as one or two readable lines. */
function firstError(log: string): string {
  const lines = log.split(/\r?\n/);
  const i = lines.findIndex((l) => l.startsWith('! '));
  if (i < 0) return 'TeX could not draw this picture';
  const msg = lines[i].slice(2).trim();
  const at = lines.slice(i + 1, i + 8).find((l) => /^l\.\d+/.test(l));
  // The line number is the generated document's, so show the text where TeX stopped instead.
  return at ? `${msg} At: ${at.replace(/^l\.\d+\s*/, '').trim()}` : msg;
}

/**
 * Whether a note holds this text. A block in a callout, a quote or a list has ">" marks or spaces
 * before each line that the block itself does not, so the start of a line does not count.
 */
export function noteHasText(note: string, text: string): boolean {
  const bare = (s: string) => s.replace(/\r\n?/g, '\n').replace(/^[ \t>]+/gm, '').trim();
  const wanted = bare(text);
  return wanted !== '' && bare(note).includes(wanted);
}

const running = new Map<string, Promise<string>>();
/** Blocks TeX could not draw, and why: the same source fails the same way, so it is not run again for every viewer. */
const failures = new Map<string, { error: HttpError; until: number }>();
const FAILURE_MS = 5 * 60_000;
const FAILURES_MAX = 1000;

/** SVG for a TikZ block, black drawn as currentColor. Throws HttpError 422 with TeX's error. */
export function renderTikz(id: string, source: string): Promise<string> {
  if (!source.trim()) throw new HttpError(400, 'Empty TikZ block');
  if (source.length > TIKZ_MAX_CHARS) throw new HttpError(413, 'This TikZ block is too long');
  const tex = documentFor(source);
  const hash = createHash('sha256').update(tex).digest('hex').slice(0, 24);
  const key = `${id}:${hash}`;
  const failure = failures.get(key);
  if (failure && failure.until > Date.now()) return Promise.reject(failure.error);
  let job = running.get(key);
  if (!job) {
    job = draw(id, hash, tex)
      .catch((err) => {
        if (err instanceof HttpError && err.status === 422) {
          if (failures.size >= FAILURES_MAX) failures.delete(failures.keys().next().value!);
          failures.set(key, { error: err, until: Date.now() + FAILURE_MS });
        }
        throw err;
      })
      .finally(() => running.delete(key));
    running.set(key, job);
  }
  return job;
}

async function draw(id: string, hash: string, tex: string): Promise<string> {
  const root = buildDir(id);
  const hostDir = path.join(root, 'tikz');
  const hostSvg = path.join(hostDir, `${hash}.svg`);
  const read = async (p: string) => (await readBuildFile(root, p))?.toString('utf8') ?? null;
  const drawn = await read(hostSvg);
  if (drawn) return drawn;

  const { runner, problem } = await texRunner();
  if (!runner) throw new HttpError(503, `TeX is not available: ${problem}`);
  await ensureBuildFolder(root, 'tikz');
  await writeBuildFile(path.join(hostDir, `${hash}.tex`), tex);
  const { out } = runner.paths(id);
  const dir = runner.kind === 'docker' ? `${out}/tikz` : hostDir;
  const file = (ext: string) => (runner.kind === 'docker' ? `${dir}/${hash}.${ext}` : path.join(dir, `${hash}.${ext}`));

  try {
    await runInCompileSlot(async () => {
      const res = await runner.run(
        id,
        'latex',
        ['-no-shell-escape', '-interaction=nonstopmode', '-halt-on-error', `-output-directory=${dir}`, file('tex')],
        {},
        TIMEOUT_MS,
      );
      if (res.timedOut) throw new HttpError(422, 'TeX took too long to draw this picture');
      if (res.code !== 0 || !existsSync(path.join(hostDir, `${hash}.dvi`))) {
        const log = (await read(path.join(hostDir, `${hash}.log`))) ?? res.output;
        throw new HttpError(422, firstError(log));
      }
      const svg = await runner.run(
        id,
        'dvisvgm',
        ['--no-fonts', '--exact-bbox', '--currentcolor', '--zoom=1.4', '-o', file('svg'), file('dvi')],
        {},
        TIMEOUT_MS,
      );
      if (svg.code !== 0 || !existsSync(hostSvg)) throw new HttpError(422, 'The picture could not be turned into SVG');
    });
  } finally {
    for (const ext of ['tex', 'dvi', 'log', 'aux']) await fs.rm(path.join(hostDir, `${hash}.${ext}`), { force: true }).catch(() => {});
  }
  const svg = await read(hostSvg);
  if (!svg) throw new HttpError(422, 'The picture could not be turned into SVG');
  return svg;
}
