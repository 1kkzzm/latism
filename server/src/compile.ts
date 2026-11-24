import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { COMPILE_TIMEOUT_MS, TEX_IMAGE } from './config.js';
import { flushProject } from './collab.js';
import { parseLog, type LogEntry } from './logParser.js';
import { buildDir, filesRoot, getProject, listFiles, type Engine } from './projects.js';
import { texRunner, type TexRunner } from './sandbox.js';

const execFileAsync = promisify(execFile);

export interface CompileEntry extends Omit<LogEntry, 'file'> {
  /** Project-relative path, or null when the message comes from outside the project. */
  file: string | null;
}

export interface CompileResult {
  status: 'success' | 'error' | 'timeout' | 'failure';
  /** Whether a PDF is available to display (may exist even when there are errors). */
  pdf: boolean;
  /** Changes on every compile; used by clients to bust the PDF cache. */
  buildId: string;
  durationMs: number;
  entries: CompileEntry[];
  log: string;
  /** latexmk console output, useful when the .log is missing. */
  output: string;
  engine: Engine;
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

async function latexmkArgs(runner: TexRunner, engine: Engine, outDir: string, mainFile: string): Promise<string[]> {
  // MiKTeX ignores the max_print_line env var, so pass it as an option to keep log lines unwrapped.
  // MiKTeX's lualatex rejects that option, so it only goes to the other engines.
  // Shell escape is disabled: anyone with the link can edit, so documents must not run commands.
  const miktex = runner.kind === 'local' && (await detectMiKTeX());
  const extra = engine !== 'lualatex' && miktex ? '-max-print-line=10000 ' : '';
  const cmd = `${engine} -no-shell-escape ${extra}%O %S`;
  return [
    '-norc', // never execute a .latexmkrc coming from the project (it is Perl code)
    ENGINE_FLAG[engine],
    `-${engine}=${cmd}`,
    '-interaction=nonstopmode',
    '-file-line-error',
    '-synctex=1',
    '-f',
    `-outdir=${outDir}`,
    mainFile,
  ];
}

const running = new Map<string, Promise<CompileResult>>();

/**
 * Compiles a project. Concurrent requests for the same project share one run.
 *
 * A quick compile runs TeX once (plus BibTeX when needed) instead of until the document settles,
 * so a change shows in a couple of seconds; references may lag one run behind until a full compile.
 */
export function compileProject(id: string, quick = false): Promise<CompileResult> {
  const existing = running.get(id);
  if (existing) return existing;
  const job = runCompile(id, quick).finally(() => running.delete(id));
  running.set(id, job);
  return job;
}

/**
 * Marks a build that stopped before it settled. latexmk does not remember that itself: without the
 * mark, the next run would find nothing changed and leave the references unresolved.
 */
const unsettledMark = (id: string) => path.join(buildDir(id), '.latism-unsettled');

/**
 * The project's file list at the last compile. latexmk does not count a source that disappeared
 * (renamed or deleted) as a change, so it would keep the old PDF and report success; a different
 * list forces a run instead.
 */
const fileListMark = (id: string) => path.join(buildDir(id), '.latism-files');

async function runCompile(id: string, quick: boolean): Promise<CompileResult> {
  const started = Date.now();
  flushProject(id);
  const meta = await getProject(id);
  const hostRoot = filesRoot(id);
  const hostOut = buildDir(id);
  const mainAbs = path.join(hostRoot, meta.mainFile);

  const base: Omit<CompileResult, 'status' | 'pdf' | 'durationMs' | 'entries' | 'log' | 'output'> = {
    buildId: String(started),
    engine: meta.engine,
    mainFile: meta.mainFile,
    settled: true,
  };

  if (!existsSync(mainAbs)) {
    return {
      ...base, status: 'failure', pdf: false, durationMs: 0, log: '', output: '',
      entries: [{ level: 'error', message: `Main file "${meta.mainFile}" not found`, file: null, line: null, content: '' }],
    };
  }

  const { runner, problem } = await texRunner();
  if (!runner) {
    return {
      ...base, status: 'failure', pdf: false, durationMs: 0, log: '', output: '',
      entries: [{ level: 'error', message: `The TeX sandbox is not available: ${problem}.`, file: null, line: null, content: '' }],
    };
  }
  const { root, out, sep } = runner.paths(id);

  // TeX writes .aux files for \include'd files next to them inside the output dir,
  // so the folder structure must exist there.
  await fs.mkdir(hostOut, { recursive: true });
  const files = await listFiles(id);
  for (const f of files) {
    if (f.type === 'folder') await fs.mkdir(path.join(hostOut, f.path), { recursive: true });
  }
  const fileList = files.filter((f) => f.type !== 'folder').map((f) => f.path).sort().join('\n');
  const filesChanged = (await fs.readFile(fileListMark(id), 'utf8').catch(() => null)) !== fileList;

  const jobName = path.basename(meta.mainFile, '.tex');
  const pdfPath = path.join(hostOut, `${jobName}.pdf`);
  const logPath = path.join(hostOut, `${jobName}.log`);
  const args = await latexmkArgs(runner, meta.engine, out, meta.mainFile);
  const unsettled = existsSync(unsettledMark(id));
  // -e is our own setting, not the project's: the project's .latexmkrc files stay ignored (-norc).
  if (quick) args.unshift('-e', '$max_repeat=1');
  if (unsettled || filesChanged) args.unshift('-g');

  const { code, output, timedOut } = await runner.run(
    id,
    'latexmk',
    args,
    {
      max_print_line: '10000',
      error_line: '254',
      half_error_line: '238',
      // bibtex/biber/makeindex run inside the output dir; make them look in the project first
      // (otherwise e.g. a "references.bib" shipped with some TeX package can win). The trailing
      // separator keeps the default search path.
      BIBINPUTS: root + sep,
      BSTINPUTS: root + sep,
      INDEXSTYLE: root + sep,
    },
    COMPILE_TIMEOUT_MS,
  );

  // TeX logs are mostly UTF-8 but may contain broken byte sequences; decode leniently.
  const log = existsSync(logPath) ? new TextDecoder('utf-8').decode(await fs.readFile(logPath)) : '';
  const entries: CompileEntry[] = parseLog(log).map((e) => ({
    ...e,
    file: e.file ? runner.toRel(id, e.file.replace(/^"|"$/g, '')) : null,
  }));

  // latexmk without a log usually means the engine is missing or crashed early.
  if (!log && code !== 0 && !timedOut) {
    entries.push({ level: 'error', message: 'Compilation failed, see the latexmk output', file: null, line: null, content: output.slice(-2000) });
  }
  if (timedOut) {
    entries.unshift({ level: 'error', message: `Compilation timed out (${COMPILE_TIMEOUT_MS / 1000}s)`, file: null, line: null, content: '' });
  }

  // Told by latexmk's message, not its exit code: it also exits with 12 for any BibTeX complaint.
  const settled = timedOut || !/needed too many passes|Maximum runs of \S+ reached/.test(output);
  if (settled) await fs.rm(unsettledMark(id), { force: true });
  else await fs.writeFile(unsettledMark(id), '');
  await fs.writeFile(fileListMark(id), fileList);

  const hasErrors = entries.some((e) => e.level === 'error');
  const pdf = existsSync(pdfPath);
  return {
    ...base,
    settled,
    status: timedOut ? 'timeout' : !pdf ? 'failure' : hasErrors ? 'error' : 'success',
    pdf,
    durationMs: Date.now() - started,
    entries,
    log,
    output,
  };
}

export async function outputPdfPath(id: string): Promise<string | null> {
  const meta = await getProject(id);
  const p = path.join(buildDir(id), `${path.basename(meta.mainFile, '.tex')}.pdf`);
  return existsSync(p) ? p : null;
}

export async function clearBuild(id: string): Promise<void> {
  // Empty the folder rather than delete it: a running sandbox container has this very folder
  // mounted, and would keep writing into the deleted one.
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

/** SyncTeX runs where TeX ran, so it understands the paths recorded in the .synctex.gz file. */
async function runSynctex(id: string, args: string[]): Promise<{ runner: TexRunner; stdout: string } | null> {
  const { runner } = await texRunner();
  if (!runner) return null;
  const { output } = await runner.run(id, 'synctex', args, {}, 10_000);
  return { runner, stdout: output };
}

/** Output PDF path as the TeX process sees it. */
async function runnerPdf(id: string, runner: TexRunner): Promise<string> {
  const meta = await getProject(id);
  const { out } = runner.paths(id);
  const name = `${path.basename(meta.mainFile, '.tex')}.pdf`;
  return runner.kind === 'docker' ? `${out}/${name}` : path.join(out, name);
}

/** Source line → PDF location. */
export async function synctexForward(id: string, file: string, line: number, column: number): Promise<SyncTexPosition[]> {
  if (!(await outputPdfPath(id))) return [];
  const { runner } = await texRunner();
  if (!runner) return [];
  const { root } = runner.paths(id);
  const input = runner.kind === 'docker' ? `${root}/${file}` : path.join(root, file);
  const res = await runSynctex(id, ['view', '-i', `${line}:${column}:${input}`, '-o', await runnerPdf(id, runner)]);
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
  return results;
}

function toPos(c: Partial<Record<string, number>>): SyncTexPosition {
  return { page: c.Page ?? 1, h: c.h ?? 0, v: c.v ?? 0, width: c.W ?? 0, height: c.H ?? 0 };
}

/** PDF location (in PDF points from the top-left corner) → source file and line. */
export async function synctexReverse(id: string, page: number, x: number, y: number): Promise<{ file: string; line: number } | null> {
  if (!(await outputPdfPath(id))) return null;
  const { runner } = await texRunner();
  if (!runner) return null;
  const res = await runSynctex(id, ['edit', '-o', `${page}:${x}:${y}:${await runnerPdf(id, runner)}`]);
  const out = res?.stdout ?? '';
  const input = out.match(/^Input:(.*)$/m)?.[1]?.trim();
  const line = Number(out.match(/^Line:(\d+)/m)?.[1]);
  if (!input || !line) return null;
  const rel = runner.toRel(id, input);
  return rel ? { file: rel, line } : null;
}
