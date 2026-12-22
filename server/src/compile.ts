import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { COMPILE_TIMEOUT_MS, TEX_IMAGE, TEX_MAX_CONCURRENT } from './config.js';
import { flushProject } from './collab.js';
import { parseLog, type LogEntry } from './logParser.js';
import { buildDir, filesRoot, getProject, listFiles, resolveInProject, type Engine, type FileEntry } from './projects.js';
import { texRunner, type TexRunner } from './sandbox.js';
import {
  copyPublishedPdf, ensureBuildFolder, jobsWithPdf, pdfVersion, publishPdf, publishedPdf, readBuildFile, writeBuildFile,
} from './texOutput.js';

const execFileAsync = promisify(execFile);

export interface CompileEntry extends Omit<LogEntry, 'file'> {
  /** Project-relative path, or null when the message comes from outside the project. */
  file: string | null;
}

export interface CompileResult {
  status: 'success' | 'error' | 'timeout' | 'failure';
  /** Whether a PDF is available to display: this build's, or the last good one when `stale`. */
  pdf: boolean;
  /** This build made no PDF, so the one on display is from an earlier build. */
  stale: boolean;
  /** Names the exact PDF on display: the same version is always the same bytes. */
  pdfVersion: string | null;
  /** Changes on every compile. */
  buildId: string;
  durationMs: number;
  entries: CompileEntry[];
  log: string;
  /** Compiler console output, useful when the .log is missing. */
  output: string;
  engine: Engine;
  /** The .tex document that was compiled. */
  mainFile: string;
  /**
   * False when a quick compile stopped before references, citations and the table of contents
   * caught up: a full compile will finish the document.
   */
  settled: boolean;
}

let isMiKTeX: boolean | null = null;
async function detectMiKTeX(): Promise<boolean> {
  if (isMiKTeX === null) {
    try {
      const { stdout } = await execFileAsync('pdflatex', ['--version'], { windowsHide: true });
      isMiKTeX = /MiKTeX/i.test(stdout);
    } catch {
      isMiKTeX = false;
    }
  }
  return isMiKTeX;
}

export async function checkTexInstallation(): Promise<string | null> {
  const { runner } = await texRunner();
  if (runner?.kind === 'docker') return `TeX Live in a Docker sandbox (${TEX_IMAGE})`;
  try {
    const { stdout } = await execFileAsync('latexmk', ['-v'], { windowsHide: true });
    return stdout.split(/\r?\n/).find((l) => l.trim()) ?? 'latexmk';
  } catch {
    return null;
  }
}

const ENGINE_FLAG: Record<Engine, string> = { pdflatex: '-pdf', xelatex: '-xelatex', lualatex: '-lualatex' };

/** Distinct jobname per target .tex path so compiling root vs subfolder documents never collide in build/. */
export function jobNameFor(targetRel: string): string {
  const noExt = targetRel.replace(/\.tex$/i, '');
  return noExt.includes('/') ? noExt.replace(/\//g, '__') : path.posix.basename(noExt);
}

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');

async function fileHash(p: string): Promise<string | null> {
  try {
    return sha256(await fs.readFile(p));
  } catch {
    return null;
  }
}

/** The same for a file TeX wrote. */
async function builtHash(hostOut: string, p: string): Promise<string | null> {
  const data = await readBuildFile(hostOut, p);
  return data && sha256(data);
}

const builtText = async (hostOut: string, p: string) => {
  const data = await readBuildFile(hostOut, p);
  return data && new TextDecoder('utf-8').decode(data);
};

const shellEscapeFlag = (runner: TexRunner) => (runner.kind === 'docker' ? '-shell-restricted' : '-no-shell-escape');

async function ensureEpstopdfConfig(runner: TexRunner, hostOut: string, runnerOut: string): Promise<void> {
  if (runner.kind !== 'docker') return;
  const cfgPath = path.join(hostOut, 'epstopdf.cfg');
  const content = `\\epstopdfsetup{outdir=${runnerOut}/}\n`;
  if ((await builtText(hostOut, cfgPath)) !== content) await writeBuildFile(cfgPath, content);
}

async function latexmkArgs(
  runner: TexRunner,
  engine: Engine,
  outDir: string,
  jobName: string,
  targetFile: string,
  /** Precompiled preamble (runner path without `.fmt`), see `builtPreambleFormat`. */
  fmtBase: string | null = null,
): Promise<string[]> {
  const miktex = runner.kind === 'local' && (await detectMiKTeX());
  const extra = engine !== 'lualatex' && miktex ? '-max-print-line=10000 ' : '';
  // TeX Live names the -recorder file after the format and puts it in the output directory, so a format
  // given as a path makes an .fls path TeX cannot create: pass the bare name, found through TEXFORMATS
  // (the build folder is on it). MiKTeX takes the path; latexmk's shell eats backslashes, so use forward slashes.
  const fmt = !fmtBase ? '' : miktex ? `-fmt="${fmtBase.replace(/\\/g, '/')}" ` : `-fmt=${fmtBase.split(/[\\/]/).pop()} `;
  const cmd = `${engine} ${shellEscapeFlag(runner)} ${fmt}${extra}%O %S`;
  return [
    '-norc', // never execute a .latexmkrc coming from the project (it is Perl code)
    ENGINE_FLAG[engine],
    `-${engine}=${cmd}`,
    `-jobname=${jobName}`,
    '-interaction=nonstopmode',
    '-file-line-error',
    '-synctex=1',
    '-f',
    `-outdir=${outDir}`,
    targetFile,
  ];
}

// ---------------------------------------------------------------- document resolution

/**
 * Returns the character index of the first uncommented `\begin{document}` in `source`,
 * or `-1` when not found (ignoring `% ... \begin{document}` comments).
 */
export function findBeginDocument(source: string): number {
  let offset = 0;
  for (const line of source.split('\n')) {
    let commentIdx = line.length;
    for (let i = 0; i < line.length; i++) {
      if (line[i] === '\\') {
        i++;
        continue;
      }
      if (line[i] === '%') {
        commentIdx = i;
        break;
      }
    }
    const m = /\\begin\s*\{document\}/.exec(line.slice(0, commentIdx));
    if (m) return offset + m.index;
    offset += line.length + 1;
  }
  return -1;
}

const isRootDocument = (text: string) => /^[^%\n]*\\documentclass\b/m.test(text.slice(0, 200_000));

/**
 * Resolves which .tex document to compile when the user compiles while viewing `requestedFile`:
 * - If `requestedFile` is a .tex document with `\documentclass`, compile `requestedFile` itself.
 * - If `requestedFile` is a .tex fragment/chapter without `\documentclass`, find the root document
 *   that includes it (directly or transitively via \input / \include / \subfile).
 * - Otherwise fall back to `defaultMain`.
 */
async function resolveTargetDocument(
  projectId: string,
  files: FileEntry[],
  defaultMain: string,
  requestedFile?: string | null,
): Promise<string> {
  if (!requestedFile || !/\.tex$/i.test(requestedFile)) return defaultMain;
  let rel: string;
  try {
    rel = resolveInProject(projectId, requestedFile).rel;
  } catch {
    return defaultMain;
  }
  const read = (p: string) => fs.readFile(path.join(filesRoot(projectId), p), 'utf8').catch(() => '');
  const ownText = await read(rel);
  if (isRootDocument(ownText)) return rel;

  const texFiles = files.filter((f) => f.type === 'file' && /\.tex$/i.test(f.path) && (f.size ?? 0) <= 2 * 1024 * 1024);
  const contents = new Map<string, string>([[rel, ownText]]);
  await Promise.all(
    texFiles.map(async (f) => {
      if (f.path !== rel) contents.set(f.path, await read(f.path));
    }),
  );

  // Build reverse include graph: child (without .tex) -> parent .tex paths
  const includedBy = new Map<string, string[]>();
  for (const [src, text] of contents) {
    const srcDir = path.posix.dirname(src);
    for (const m of text.matchAll(/^[^%\n]*\\(?:input|include|subfile)\s*\{([^}]+)\}/gm)) {
      const raw = m[1].trim().replace(/^\.\//, '').replace(/\.tex$/i, '');
      const candidates = new Set([raw]);
      if (srcDir !== '.') candidates.add(path.posix.normalize(`${srcDir}/${raw}`));
      for (const c of candidates) {
        const list = includedBy.get(c) ?? [];
        list.push(src);
        includedBy.set(c, list);
      }
    }
  }

  // BFS upwards from `rel` to find root documents containing \documentclass
  const roots = new Set<string>();
  const visited = new Set<string>([rel]);
  const queue = [rel];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const key = cur.replace(/\.tex$/i, '');
    for (const parent of includedBy.get(key) ?? []) {
      if (visited.has(parent)) continue;
      visited.add(parent);
      if (isRootDocument(contents.get(parent) ?? '')) roots.add(parent);
      else queue.push(parent);
    }
  }

  if (roots.has(defaultMain)) return defaultMain;
  if (roots.size === 1) return [...roots][0];
  if (roots.size > 1) return [...roots].sort()[0];
  // Not included by any other document: compile the requested .tex file itself.
  return existsSync(path.join(filesRoot(projectId), rel)) ? rel : defaultMain;
}

// ---------------------------------------------------------------- precompiled preamble (.fmt)

/** Preambles that failed to dump as a .fmt, so we never waste time retrying them. */
const unformattable = new Set<string>();
/** Serializes `.fmt` dumps per project so background warmup never races quick compile or clearBuild. */
const fmtJobs = new Map<string, Promise<string | null>>();

/**
 * Pure-LaTeX preamble skipper appended when dumping a `.fmt`: when the real `.tex` file is later
 * compiled with `-fmt`, `\documentclass` gobbles everything up to `\begin{document}` while keeping
 * TeX's exact file name and `\inputlineno` intact for error logs and SyncTeX.
 */
const FMT_SKIPPER = `
\\makeatletter
\\long\\def\\latism@skip#1\\begin#2{%
  \\def\\latism@a{#2}\\def\\latism@b{document}%
  \\ifx\\latism@a\\latism@b\\makeatother\\expandafter\\begin\\expandafter{document}%
  \\else\\expandafter\\latism@skip\\fi}
\\def\\documentclass{\\kernel@ifnextchar[\\latism@dcopt\\latism@dcnoopt}
\\def\\latism@dcopt[#1]#2{\\latism@skip}
\\def\\latism@dcnoopt#1{\\latism@skip}
\\makeatother
\\dump
`;

async function styleSignature(hostRoot: string, files: FileEntry[]): Promise<string> {
  const styles = files
    .filter((f) => f.type === 'file' && /\.(cls|sty|def|clo|cfg)$/i.test(f.path) && (f.size ?? 0) <= 2 * 1024 * 1024)
    .sort((a, b) => a.path.localeCompare(b.path));
  if (!styles.length) return '';
  const parts = await Promise.all(
    styles.map(async (f) => {
      const h = await fileHash(path.join(hostRoot, f.path));
      return `${f.path}:${h ?? ''}`;
    }),
  );
  return sha256(parts.join('\n')).slice(0, 12);
}

/** Output of a TeX run that could not load its `-fmt` file (e.g. the TeX installation was updated). */
const FMT_LOAD_FAILED = /Fatal format file error|cannot open format/i;

/**
 * Whether a TeX run that was given `-fmt` could not load it. The message differs between TeX Live and
 * MiKTeX, but either way TeX writes no new log: the one there is still the one from before (`logBefore`).
 * `ranTex` is false when latexmk found everything up to date: no new log then is not a failure.
 */
async function formatFailed(output: string, logPath: string, logBefore: number, ranTex = true): Promise<boolean> {
  if (FMT_LOAD_FAILED.test(output)) return true;
  return ranTex && (await writtenAt(logPath)) === logBefore;
}

/** When a file was last written, 0 if there is none. */
const writtenAt = async (file: string) => (await fs.lstat(file).catch(() => null))?.mtimeMs ?? 0;

/** Forgets a format that TeX could not load, and never rebuilds it. `fmtBase` is the runner path without `.fmt`. */
async function dropBrokenFormat(id: string, hostOut: string, fmtBase: string): Promise<void> {
  const fmtName = fmtBase.split(/[\\/]/).pop()!; // the runner path may be POSIX (docker) or Windows (local)
  unformattable.add(`${id}:${fmtName.slice('latism_fmt_'.length)}`);
  await fs.rm(path.join(hostOut, `${fmtName}.fmt`), { force: true }).catch(() => {});
}

interface PreambleFormatPlan {
  preamble: string;
  /** Hash of the project's own `.cls`/`.sty`/... files, empty when it has none. */
  styleSig: string;
  cacheKey: string;
  fmtName: string;
}

/** What the `.fmt` of the target document's current preamble is called, or null when it cannot have one. */
async function planPreambleFormat(
  id: string,
  runner: TexRunner,
  engine: Engine,
  hostRoot: string,
  targetFile: string,
  files?: FileEntry[],
): Promise<PreambleFormatPlan | null> {
  if (engine !== 'pdflatex') return null;
  const source = await fs.readFile(path.join(hostRoot, targetFile), 'utf8').catch(() => '');
  const beginIdx = findBeginDocument(source);
  if (beginIdx === -1 || !isRootDocument(source)) return null;
  const preamble = source.slice(0, beginIdx);
  // Skip preambles that pull in external files (which a format would freeze), change catcodes unpredictably
  // via verbatim, or open output files (an index or glossary stream opened while dumping would not exist at run time).
  const frozen = 'input|include|subfile|openin|InputIfFileExists|CatchFileDef|pgfplotstableread|DTLloaddb|csvreader';
  const opensOutput = 'makeindex|makeglossar(?:y|ies)|makenomenclature|openout|newwrite';
  if (new RegExp(String.raw`^[^%\n]*\\(?:${frozen}|verb|${opensOutput})\b`, 'm').test(preamble)) return null;

  const projectFiles = files ?? (await listFiles(id).catch(() => []));
  const styleSig = await styleSignature(hostRoot, projectFiles);
  const hash = sha256(`v3:${runner.kind}:${engine}:${styleSig}:${preamble}`).slice(0, 12);
  const cacheKey = `${id}:${hash}`;
  if (unformattable.has(cacheKey)) return null;
  return { preamble, styleSig, cacheKey, fmtName: `latism_fmt_${hash}` };
}

const runnerFmtPath = (runner: TexRunner, runnerOut: string, fmtName: string) =>
  runner.kind === 'docker' ? `${runnerOut}/${fmtName}` : path.join(runnerOut, fmtName);

/**
 * The `.fmt` of the current preamble if one has already been built (never builds one), for latexmk.
 * Not used when the project has its own `.cls`/`.sty` files: latexmk reruns only when a file TeX read
 * has changed, and TeX no longer reads those once they are inside a format.
 */
async function builtPreambleFormat(
  id: string,
  runner: TexRunner,
  engine: Engine,
  hostRoot: string,
  hostOut: string,
  runnerOut: string,
  targetFile: string,
  files: FileEntry[],
): Promise<string | null> {
  const plan = await planPreambleFormat(id, runner, engine, hostRoot, targetFile, files);
  if (!plan || plan.styleSig || !existsSync(path.join(hostOut, `${plan.fmtName}.fmt`))) return null;
  return runnerFmtPath(runner, runnerOut, plan.fmtName);
}

async function buildPreambleFormat(
  id: string,
  runner: TexRunner,
  engine: Engine,
  hostRoot: string,
  hostOut: string,
  runnerOut: string,
  targetFile: string,
  baseEnv: Record<string, string>,
  files?: FileEntry[],
): Promise<string | null> {
  const plan = await planPreambleFormat(id, runner, engine, hostRoot, targetFile, files);
  if (!plan) return null;
  const { preamble, cacheKey, fmtName } = plan;

  const hostFmtFile = path.join(hostOut, `${fmtName}.fmt`);
  const runnerFmtBase = runnerFmtPath(runner, runnerOut, fmtName);
  if (existsSync(hostFmtFile)) return runnerFmtBase;

  const tmpName = `${fmtName}_tmp_${process.pid}_${Date.now()}`;
  const hostTmpTex = path.join(hostOut, `${tmpName}.tex`);
  const hostTmpFmt = path.join(hostOut, `${tmpName}.fmt`);
  const hostTmpLog = path.join(hostOut, `${tmpName}.log`);
  const runnerTmpTex = runner.kind === 'docker' ? `${runnerOut}/${tmpName}.tex` : hostTmpTex;
  await writeBuildFile(hostTmpTex, preamble + FMT_SKIPPER);

  const dumpArgs = [
    '-ini',
    shellEscapeFlag(runner),
    '-interaction=nonstopmode',
    `-jobname=${tmpName}`,
    `-output-directory=${runnerOut}`,
    '&pdflatex',
    runnerTmpTex,
  ];
  const res = await runner.run(id, 'pdflatex', dumpArgs, baseEnv, Math.min(45_000, COMPILE_TIMEOUT_MS));
  await fs.rm(hostTmpTex, { force: true }).catch(() => {});
  await fs.rm(hostTmpLog, { force: true }).catch(() => {});

  if (res.code !== 0 || !existsSync(hostTmpFmt)) {
    unformattable.add(cacheKey);
    await fs.rm(hostTmpFmt, { force: true }).catch(() => {});
    return null;
  }

  await fs.rename(hostTmpFmt, hostFmtFile);
  // Clean up older format dumps only after the new `.fmt` is atomically in place.
  const existing = await fs.readdir(hostOut).catch(() => []);
  await Promise.all(
    existing
      .filter((n) => n.startsWith('latism_fmt_') && n !== `${fmtName}.fmt`)
      .map((n) => fs.rm(path.join(hostOut, n), { force: true }).catch(() => {})),
  );
  return runnerFmtBase;
}

/**
 * Ensures a precompiled `.fmt` exists for `pdflatex` when the document has a static preamble
 * (no `\input`/`\include` before `\begin{document}`). Returns the runner-visible format path without
 * `.fmt` extension, or null when `.fmt` cannot be used.
 */
function ensurePreambleFormat(
  id: string,
  runner: TexRunner,
  engine: Engine,
  hostRoot: string,
  hostOut: string,
  runnerOut: string,
  targetFile: string,
  baseEnv: Record<string, string>,
  files?: FileEntry[],
): Promise<string | null> {
  if (engine !== 'pdflatex') return Promise.resolve(null);
  const prev = fmtJobs.get(id) ?? Promise.resolve(null);
  const job = prev
    .catch(() => null)
    .then(() => buildPreambleFormat(id, runner, engine, hostRoot, hostOut, runnerOut, targetFile, baseEnv, files))
    .finally(() => {
      if (fmtJobs.get(id) === job) fmtJobs.delete(id);
    });
  fmtJobs.set(id, job);
  return job;
}

// ---------------------------------------------------------------- compile queue & execution

/** Async FIFO counting semaphore to cap server-wide parallel TeX builds. */
export class Semaphore {
  private active = 0;
  private queue: Array<() => void> = [];

  constructor(readonly max: number) {
    if (!Number.isFinite(max) || max < 1) {
      throw new Error(`Semaphore max must be >= 1, got ${max}`);
    }
  }

  acquire(): Promise<void> {
    if (this.active < this.max) {
      this.active++;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.queue.push(() => {
        this.active++;
        resolve();
      });
    });
  }

  release(): void {
    if (this.active > 0) this.active--;
    const next = this.queue.shift();
    if (next) next();
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    await this.acquire();
    try {
      return await fn();
    } finally {
      this.release();
    }
  }

  stats(): { running: number; queued: number; max: number } {
    return { running: this.active, queued: this.queue.length, max: this.max };
  }
}

const compileSemaphore = new Semaphore(TEX_MAX_CONCURRENT);
export const getCompileQueueStats = () => compileSemaphore.stats();
/** Runs other TeX work (TikZ pictures) within the same limit on concurrent compiles. */
export const runInCompileSlot = <T>(fn: () => Promise<T>): Promise<T> => compileSemaphore.run(fn);

interface QueuedCompile {
  quick: boolean;
  file: string | null;
  promise: Promise<CompileResult>;
  resolve: (res: CompileResult) => void;
  reject: (err: unknown) => void;
}

const activeJob = new Map<string, Promise<void>>();
const queuedJobs = new Map<string, QueuedCompile>();
/** Most recently compiled target .tex file per project, used as fallback for PDF/SyncTeX routes. */
const lastCompiledFile = new Map<string, string>();

export interface CompileOptions {
  quick?: boolean;
  file?: string | null;
}

/**
 * Compiles a project (one container/process per project at a time).
 *
 * Unlike naive deduplication, a request arriving while a compile is already running is queued to run
 * immediately afterwards (coalescing multiple waiting requests into one follow-up run and upgrading
 * `quick` to `false` if any caller asked for a full compile), so edits made mid-compile are never left out.
 */
export function compileProject(id: string, opts: boolean | CompileOptions = false): Promise<CompileResult> {
  const quick = typeof opts === 'boolean' ? opts : (opts.quick ?? false);
  const file = typeof opts === 'boolean' ? null : (opts.file ?? null);
  const key = `${id}::${file ?? ''}`;

  const waiting = queuedJobs.get(key);
  if (waiting) {
    if (!quick) waiting.quick = false;
    return waiting.promise;
  }

  let resolve!: (res: CompileResult) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<CompileResult>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  const entry: QueuedCompile = { quick, file, promise, resolve, reject };
  queuedJobs.set(key, entry);

  const prev = activeJob.get(id) ?? Promise.resolve();
  const next = prev.then(async () => {
    queuedJobs.delete(key);
    try {
      entry.resolve(await compileSemaphore.run(() => runCompile(id, entry.quick, entry.file)));
    } catch (err) {
      entry.reject(err);
    }
  });
  activeJob.set(id, next);
  void next.finally(() => {
    if (activeJob.get(id) === next) activeJob.delete(id);
  });

  return promise;
}

const unsettledMark = (id: string, jobName: string) => path.join(buildDir(id), `.latism-unsettled-${jobName}`);
const fileListMark = (id: string) => path.join(buildDir(id), '.latism-files');
const bibSigMark = (id: string) => path.join(buildDir(id), '.latism-bib');

async function bibSignature(hostRoot: string, files: FileEntry[]): Promise<string> {
  const bibs = files.filter((f) => f.type === 'file' && /\.(bib|bst|bbx|cbx)$/i.test(f.path)).sort((a, b) => a.path.localeCompare(b.path));
  if (!bibs.length) return '';
  const parts = await Promise.all(
    bibs.map(async (b) => {
      const h = await fileHash(path.join(hostRoot, b.path));
      return `${b.path}:${h ?? ''}`;
    }),
  );
  return parts.join('\n');
}

async function runDirectPass(
  id: string,
  runner: TexRunner,
  engine: Engine,
  runnerOut: string,
  jobName: string,
  targetFile: string,
  fmtBase: string | null,
  env: Record<string, string>,
) {
  const miktex = runner.kind === 'local' && (await detectMiKTeX());
  const args = [
    shellEscapeFlag(runner),
    ...(engine !== 'lualatex' && miktex ? ['-max-print-line=10000'] : []),
    `-jobname=${jobName}`,
    '-interaction=nonstopmode',
    '-file-line-error',
    '-synctex=1',
    `-output-directory=${runnerOut}`,
    ...(fmtBase ? [`-fmt=${fmtBase}`] : []),
    targetFile,
  ];
  return runner.run(id, engine, args, env, COMPILE_TIMEOUT_MS);
}

async function runCompile(id: string, quick: boolean, requestedFile: string | null): Promise<CompileResult> {
  const started = Date.now();
  flushProject(id);
  const meta = await getProject(id);
  const hostRoot = filesRoot(id);
  const hostOut = buildDir(id);
  const files = await listFiles(id);
  const targetFile = await resolveTargetDocument(id, files, meta.mainFile, requestedFile);
  const mainAbs = path.join(hostRoot, targetFile);

  const jobName = jobNameFor(targetFile);

  const base: Pick<CompileResult, 'buildId' | 'engine' | 'mainFile' | 'settled'> = {
    buildId: String(started),
    engine: meta.engine,
    mainFile: targetFile,
    settled: true,
  };
  /** The PDF people see when this build does not make one. */
  const onDisplay = async (): Promise<Pick<CompileResult, 'pdf' | 'stale' | 'pdfVersion'>> => {
    const file = await publishedPdf(id, jobName);
    return { pdf: file !== null, stale: file !== null, pdfVersion: file && (await pdfVersion(file)) };
  };

  if (!existsSync(mainAbs)) {
    return {
      ...base, ...(await onDisplay()), status: 'failure', durationMs: 0, log: '', output: '',
      entries: [{ level: 'error', message: `File "${targetFile}" not found`, file: null, line: null, content: '' }],
    };
  }

  const { runner, problem } = await texRunner();
  if (!runner) {
    return {
      ...base, ...(await onDisplay()), status: 'failure', durationMs: 0, log: '', output: '',
      entries: [{ level: 'error', message: `The TeX sandbox is not available: ${problem}.`, file: null, line: null, content: '' }],
    };
  }
  const { root, out, sep } = runner.paths(id);

  // TeX writes .aux files for \include'd files next to them inside the output dir.
  const folders = files.filter((f) => f.type === 'folder');
  await ensureBuildFolder(hostOut);
  await ensureEpstopdfConfig(runner, hostOut, out);
  for (const f of folders) await ensureBuildFolder(hostOut, f.path);

  const fileList = files.filter((f) => f.type !== 'folder').map((f) => f.path).sort().join('\n');
  const [prevFileList, prevBibSig, currentBibSig] = await Promise.all([
    builtText(hostOut, fileListMark(id)),
    builtText(hostOut, bibSigMark(id)),
    bibSignature(hostRoot, files),
  ]);
  const filesChanged = prevFileList !== fileList;
  const bibChanged = prevBibSig !== currentBibSig;

  const pdfPath = path.join(hostOut, `${jobName}.pdf`);
  const logPath = path.join(hostOut, `${jobName}.log`);
  const auxPath = path.join(hostOut, `${jobName}.aux`);
  const tocPath = path.join(hostOut, `${jobName}.toc`);
  const logBefore = await writtenAt(logPath);
  const markPath = unsettledMark(id, jobName);
  const wasUnsettled = existsSync(markPath);

  const env: Record<string, string> = {
    max_print_line: '10000',
    error_line: '254',
    half_error_line: '238',
    BIBINPUTS: root + sep,
    BSTINPUTS: root + sep,
    INDEXSTYLE: root + sep,
    TEXFORMATS: out + sep,
    TEXINPUTS: `.${sep}${out}${sep}`,
    TEXMFOUTPUT: out,
  };

  let code: number | null;
  let output: string;
  let timedOut: boolean;
  let settled = true;

  // Fast path: when `.aux` already exists and no files or `.bib` sources changed, bypass Perl `latexmk`
  // and run one direct engine pass (using a cached `.fmt` preamble dump for pdfLaTeX when possible).
  const canDirectQuick = quick && existsSync(auxPath) && !filesChanged && !bibChanged;
  if (canDirectQuick) {
    const [auxBefore, tocBefore] = await Promise.all([builtHash(hostOut, auxPath), builtHash(hostOut, tocPath)]);
    const fmtBase = await ensurePreambleFormat(id, runner, meta.engine, hostRoot, hostOut, out, targetFile, env, files);
    let res = await runDirectPass(id, runner, meta.engine, out, jobName, targetFile, fmtBase, env);
    // Transparently retry without `-fmt` if the format failed to load (e.g. engine version mismatch).
    if (fmtBase && !res.timedOut && (await formatFailed(res.output, logPath, logBefore))) {
      await dropBrokenFormat(id, hostOut, fmtBase);
      res = await runDirectPass(id, runner, meta.engine, out, jobName, targetFile, null, env);
    }
    ({ code, output, timedOut } = res);
    const [auxAfter, tocAfter, logText] = await Promise.all([
      builtHash(hostOut, auxPath),
      builtHash(hostOut, tocPath),
      builtText(hostOut, logPath),
    ]);
    const logPreview = logText ?? '';
    const needsRerun =
      wasUnsettled ||
      auxBefore !== auxAfter ||
      tocBefore !== tocAfter ||
      /Rerun to get |There were undefined (?:references|citations)|Citation `.*' on page .* undefined/i.test(logPreview);
    settled = timedOut || !needsRerun;
  } else {
    const runLatexmk = async (fmt: string | null, force = false) => {
      const args = await latexmkArgs(runner, meta.engine, out, jobName, targetFile, fmt);
      if (quick) args.unshift('-e', '$max_repeat=1');
      if (force || wasUnsettled || filesChanged) args.unshift('-g');
      return runner.run(id, 'latexmk', args, env, COMPILE_TIMEOUT_MS);
    };
    // Every pass skips loading the packages when a format of the preamble was built after an earlier compile.
    const fmtBase =
      meta.engine === 'pdflatex' ? await builtPreambleFormat(id, runner, meta.engine, hostRoot, hostOut, out, targetFile, files) : null;
    let res = await runLatexmk(fmtBase);
    const ranTex = /^Running '(?:pdf|xe|lua)?latex/m.test(res.output);
    if (fmtBase && !res.timedOut && (await formatFailed(res.output, logPath, logBefore, ranTex))) {
      await dropBrokenFormat(id, hostOut, fmtBase);
      res = await runLatexmk(null, true);
    }
    ({ code, output, timedOut } = res);
    settled = timedOut || !/needed too many passes|Maximum runs of \S+ reached/.test(output);
    // Warm the preamble format in the background after a successful pdfLaTeX build so the next Ctrl+S is sub-second.
    if (!timedOut && meta.engine === 'pdflatex' && existsSync(pdfPath) && compileSemaphore.stats().queued === 0) {
      setImmediate(() => {
        if (compileSemaphore.stats().queued === 0) {
          void compileSemaphore
            .run(() => ensurePreambleFormat(id, runner, meta.engine, hostRoot, hostOut, out, targetFile, env, files))
            .catch(() => {});
        }
      });
    }
  }

  const log = (await builtText(hostOut, logPath)) ?? '';
  const entries: CompileEntry[] = parseLog(log).map((e) => ({
    ...e,
    file: e.file ? runner.toRel(id, e.file.replace(/^"|"$/g, '')) : null,
  }));

  if (!log && code !== 0 && !timedOut) {
    entries.push({ level: 'error', message: 'Compilation failed, see the compiler output', file: null, line: null, content: output.slice(-2000) });
  }
  if (timedOut) {
    entries.unshift({ level: 'error', message: `Compilation timed out (${COMPILE_TIMEOUT_MS / 1000}s)`, file: null, line: null, content: '' });
  }

  await Promise.all([
    settled ? fs.rm(markPath, { force: true }) : writeBuildFile(markPath, ''),
    writeBuildFile(fileListMark(id), fileList),
    writeBuildFile(bibSigMark(id), currentBibSig),
  ]);

  const hasErrors = entries.some((e) => e.level === 'error');
  const published = await publishPdf(id, jobName);
  const display = await onDisplay();
  // The log is the last TeX run's, also when latexmk found everything up to date and ran nothing.
  const made = published === 'new' || (!timedOut && /^Output written on /m.test(log));
  if (made) {
    lastCompiledFile.set(id, targetFile);
    clearSynctexCache(id);
  }
  return {
    ...base,
    settled,
    ...display,
    stale: display.pdf && !made,
    status: timedOut ? 'timeout' : !made ? 'failure' : hasErrors ? 'error' : 'success',
    durationMs: Date.now() - started,
    entries,
    log,
    output,
  };
}

export interface ResolvedPdf {
  pdfPath: string;
  mainFile: string | null;
}

async function resolveTargetCandidates(id: string, targetFile?: string | null): Promise<string[]> {
  const candidates: string[] = [];
  const push = (p?: string | null) => {
    if (p && !candidates.includes(p)) candidates.push(p);
  };
  const meta = await getProject(id);
  if (targetFile && /\.tex$/i.test(targetFile)) {
    try {
      const rel = resolveInProject(id, targetFile).rel;
      push(rel);
      if (!(await publishedPdf(id, jobNameFor(rel)))) {
        const files = await listFiles(id);
        push(await resolveTargetDocument(id, files, meta.mainFile, rel));
      }
    } catch {
      /* invalid target hint */
    }
  }
  push(lastCompiledFile.get(id));
  push(meta.mainFile);
  return candidates;
}

/** Finds the compiled PDF matching `targetFile`, falling back to mainFile or the project's newest PDF. */
export async function findOutputPdf(id: string, targetFile?: string | null): Promise<ResolvedPdf | null> {
  const candidates = await resolveTargetCandidates(id, targetFile);
  for (const c of candidates) {
    const pdfPath = await publishedPdf(id, jobNameFor(c));
    if (pdfPath) return { pdfPath, mainFile: c };
  }
  for (const job of await jobsWithPdf(id)) {
    const pdfPath = await publishedPdf(id, job);
    if (!pdfPath) continue;
    const files = await listFiles(id);
    const matched = files.find((f) => f.type === 'file' && /\.tex$/i.test(f.path) && jobNameFor(f.path) === job);
    return { pdfPath, mainFile: matched?.path ?? null };
  }
  return null;
}

export async function outputPdfPath(id: string, targetFile?: string | null): Promise<string | null> {
  return (await findOutputPdf(id, targetFile))?.pdfPath ?? null;
}

/** Copies an existing compiled PDF (and updates `lastCompiledFile`) when a `.tex` file or folder is renamed. */
export async function renameCompiledArtifacts(id: string, fromRel: string, toRel: string): Promise<void> {
  const copyPdf = (oldTex: string, newTex: string) =>
    copyPublishedPdf(id, jobNameFor(oldTex), jobNameFor(newTex)).catch(() => {});
  const last = lastCompiledFile.get(id);
  if (/\.tex$/i.test(fromRel) && /\.tex$/i.test(toRel)) {
    await copyPdf(fromRel, toRel);
    if (last === fromRel) lastCompiledFile.set(id, toRel);
  } else if (!fromRel.includes('.') || !(await publishedPdf(id, jobNameFor(fromRel)))) {
    // Folder rename (renameEntry has already moved the directory to `toRel`).
    const files = await listFiles(id).catch(() => []);
    for (const f of files) {
      if (f.type === 'file' && /\.tex$/i.test(f.path) && f.path.startsWith(toRel + '/')) {
        const oldPath = fromRel + f.path.slice(toRel.length);
        await copyPdf(oldPath, f.path);
      }
    }
    if (last && (last === fromRel || last.startsWith(fromRel + '/'))) {
      lastCompiledFile.set(id, toRel + last.slice(fromRel.length));
    }
  }
  clearSynctexCache(id);
}

export async function clearBuild(id: string): Promise<void> {
  // Wait for any background `.fmt` dump so it never writes back after build/ is emptied.
  await fmtJobs.get(id)?.catch(() => {});
  // Empty the folder rather than delete it: a running sandbox container has this very folder
  // mounted, and would keep writing into the deleted one.
  clearSynctexCache(id);
  const dir = buildDir(id);
  const entries = await fs.readdir(dir).catch(() => []);
  await Promise.all(entries.map((name) => fs.rm(path.join(dir, name), { recursive: true, force: true })));
}

// ---------------------------------------------------------------- SyncTeX

export interface SyncTexPosition {
  page: number;
  h: number;
  v: number;
  width: number;
  height: number;
}

const synctexCache = new Map<string, unknown>();
function clearSynctexCache(id: string) {
  for (const k of synctexCache.keys()) if (k.startsWith(`${id}:`)) synctexCache.delete(k);
}
function rememberSynctex<T>(key: string, value: T): T {
  if (synctexCache.size > 500) {
    const oldest = synctexCache.keys().next().value;
    if (oldest) synctexCache.delete(oldest);
  }
  synctexCache.set(key, value);
  return value;
}

/** SyncTeX runs where TeX ran, so it understands the paths recorded in the .synctex.gz file. */
async function runSynctex(id: string, args: string[]): Promise<{ runner: TexRunner; stdout: string } | null> {
  const { runner } = await texRunner();
  if (!runner) return null;
  const { output } = await runner.run(id, 'synctex', args, {}, 10_000);
  return { runner, stdout: output };
}

/** Output PDF path as the TeX process sees it. */
function runnerPdf(id: string, runner: TexRunner, found: ResolvedPdf): string {
  const { out } = runner.paths(id);
  const name = path.basename(found.pdfPath);
  return runner.kind === 'docker' ? `${out}/${name}` : path.join(out, name);
}

/** Source line → PDF location. */
export async function synctexForward(
  id: string,
  file: string,
  line: number,
  column: number,
  targetFile?: string | null,
): Promise<SyncTexPosition[]> {
  const found = await findOutputPdf(id, targetFile);
  if (!found) return [];
  const target = found.mainFile ?? path.basename(found.pdfPath);
  const cacheKey = `${id}:fwd:${target}:${file}:${line}:${column}`;
  const cached = synctexCache.get(cacheKey) as SyncTexPosition[] | undefined;
  if (cached) return cached;

  const { runner } = await texRunner();
  if (!runner) return [];
  const { root } = runner.paths(id);
  const input = runner.kind === 'docker' ? `${root}/${file}` : path.join(root, file);
  const res = await runSynctex(id, ['view', '-i', `${line}:${column}:${input}`, '-o', runnerPdf(id, runner, found)]);
  const out = res?.stdout ?? '';
  const results: SyncTexPosition[] = [];
  let cur: Partial<Record<string, number>> = {};
  for (const l of out.split(/\r?\n/)) {
    const [k, ...rest] = l.split(':');
    const v = Number(rest.join(':'));
    if (k === 'Page') {
      if (cur.Page) results.push(toPos(cur));
      cur = { Page: v };
    } else if (['h', 'v', 'W', 'H'].includes(k)) cur[k] = v;
  }
  if (cur.Page) results.push(toPos(cur));
  return rememberSynctex(cacheKey, results);
}

function toPos(c: Partial<Record<string, number>>): SyncTexPosition {
  return { page: c.Page ?? 1, h: c.h ?? 0, v: c.v ?? 0, width: c.W ?? 0, height: c.H ?? 0 };
}

/** PDF location (in PDF points from the top-left corner) → source file and line. */
export async function synctexReverse(
  id: string,
  page: number,
  x: number,
  y: number,
  targetFile?: string | null,
): Promise<{ file: string; line: number } | null> {
  const found = await findOutputPdf(id, targetFile);
  if (!found) return null;
  const target = found.mainFile ?? path.basename(found.pdfPath);
  const rx = Math.round(x * 2) / 2;
  const ry = Math.round(y * 2) / 2;
  const cacheKey = `${id}:rev:${target}:${page}:${rx}:${ry}`;
  if (synctexCache.has(cacheKey)) return synctexCache.get(cacheKey) as { file: string; line: number } | null;

  const { runner } = await texRunner();
  if (!runner) return null;
  const res = await runSynctex(id, ['edit', '-o', `${page}:${x}:${y}:${runnerPdf(id, runner, found)}`]);
  const out = res?.stdout ?? '';
  const input = out.match(/^Input:(.*)$/m)?.[1]?.trim();
  const line = Number(out.match(/^Line:(\d+)/m)?.[1]);
  if (!input || !line) return null;
  const rel = runner.toRel(id, input);
  return rememberSynctex(cacheKey, rel ? { file: rel, line } : null);
}
