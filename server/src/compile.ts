import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { COMPILE_TIMEOUT_MS } from './config.js';
import { flushProject } from './collab.js';
import { parseLog, type LogEntry } from './logParser.js';
import { buildDir, filesRoot, getProject, listFiles, toProjectRel, type Engine } from './projects.js';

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

/** True when MiKTeX lets TeX open files anywhere on the disk (its default). */
export async function allowsUnsafeInputFiles(): Promise<boolean> {
  if (!(await detectMiKTeX())) return false;
  try {
    const { stdout } = await execFileAsync('initexmf', ['--show-config-value=[Core]AllowUnsafeInputFiles'], { windowsHide: true });
    return !/^\s*(false|f|0)\s*$/i.test(stdout);
  } catch {
    return false;
  }
}

export async function checkTexInstallation(): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('latexmk', ['-v'], { windowsHide: true });
    return stdout.split(/\r?\n/).find((l) => l.trim()) ?? 'latexmk';
  } catch {
    return null;
  }
}

function killTree(pid: number) {
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true });
  } else {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
  }
}

const ENGINE_FLAG: Record<Engine, string> = { pdflatex: '-pdf', xelatex: '-xelatex', lualatex: '-lualatex' };

async function latexmkArgs(engine: Engine, outDir: string, mainFile: string): Promise<string[]> {
  // MiKTeX ignores the max_print_line env var, so pass it as an option to keep log lines unwrapped.
  // MiKTeX's lualatex rejects that option, so it only goes to the other engines.
  // Shell escape is disabled: anyone with the link can edit, so documents must not run commands.
  const extra = engine !== 'lualatex' && (await detectMiKTeX()) ? '-max-print-line=10000 ' : '';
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

/** Compiles a project. Concurrent requests for the same project share one run. */
export function compileProject(id: string): Promise<CompileResult> {
  const existing = running.get(id);
  if (existing) return existing;
  const job = runCompile(id).finally(() => running.delete(id));
  running.set(id, job);
  return job;
}

async function runCompile(id: string): Promise<CompileResult> {
  const started = Date.now();
  flushProject(id);
  const meta = await getProject(id);
  const root = filesRoot(id);
  const out = buildDir(id);
  const mainAbs = path.join(root, meta.mainFile);

  const base: Omit<CompileResult, 'status' | 'pdf' | 'durationMs' | 'entries' | 'log' | 'output'> = {
    buildId: String(started),
    engine: meta.engine,
    mainFile: meta.mainFile,
  };

  if (!existsSync(mainAbs)) {
    return {
      ...base, status: 'failure', pdf: false, durationMs: 0, log: '', output: '',
      entries: [{ level: 'error', message: `Main file "${meta.mainFile}" not found`, file: null, line: null, content: '' }],
    };
  }

  // TeX writes .aux files for \include'd files next to them inside the output dir,
  // so the folder structure must exist there.
  await fs.mkdir(out, { recursive: true });
  for (const f of await listFiles(id)) {
    if (f.type === 'folder') await fs.mkdir(path.join(out, f.path), { recursive: true });
  }

  const jobName = path.basename(meta.mainFile, '.tex');
  const pdfPath = path.join(out, `${jobName}.pdf`);
  const logPath = path.join(out, `${jobName}.log`);
  const args = await latexmkArgs(meta.engine, out, meta.mainFile);

  const { code, output, timedOut } = await new Promise<{ code: number | null; output: string; timedOut: boolean }>(
    (resolve) => {
      let output = '';
      let timedOut = false;
      const child = spawn('latexmk', args, {
        cwd: root,
        windowsHide: true,
        detached: process.platform !== 'win32',
        env: {
          ...process.env,
          max_print_line: '10000',
          error_line: '254',
          half_error_line: '238',
          // bibtex/biber/makeindex run inside the output dir; make them look in the project first
          // (otherwise e.g. a "references.bib" shipped with some TeX package can win). The trailing
          // separator keeps the default search path.
          BIBINPUTS: root + path.delimiter,
          BSTINPUTS: root + path.delimiter,
          INDEXSTYLE: root + path.delimiter,
        },
      });
      const timer = setTimeout(() => {
        timedOut = true;
        if (child.pid) killTree(child.pid);
      }, COMPILE_TIMEOUT_MS);
      child.stdout.on('data', (d) => (output += d));
      child.stderr.on('data', (d) => (output += d));
      child.on('error', (err) => {
        clearTimeout(timer);
        resolve({ code: -1, output: output + `\nCould not run latexmk: ${err.message}`, timedOut });
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code, output, timedOut });
      });
    },
  );

  // TeX logs are mostly UTF-8 but may contain broken byte sequences; decode leniently.
  const log = existsSync(logPath) ? new TextDecoder('utf-8').decode(await fs.readFile(logPath)) : '';
  const entries: CompileEntry[] = parseLog(log).map((e) => ({ ...e, file: e.file ? normalizeLogPath(id, e.file) : null }));

  // latexmk without a log usually means the engine is missing or crashed early.
  if (!log && code !== 0 && !timedOut) {
    entries.push({ level: 'error', message: 'Compilation failed, see the latexmk output', file: null, line: null, content: output.slice(-2000) });
  }
  if (timedOut) {
    entries.unshift({ level: 'error', message: `Compilation timed out (${COMPILE_TIMEOUT_MS / 1000}s)`, file: null, line: null, content: '' });
  }

  const hasErrors = entries.some((e) => e.level === 'error');
  const pdf = existsSync(pdfPath);
  return {
    ...base,
    status: timedOut ? 'timeout' : !pdf ? 'failure' : hasErrors ? 'error' : 'success',
    pdf,
    durationMs: Date.now() - started,
    entries,
    log,
    output,
  };
}

function normalizeLogPath(id: string, file: string): string | null {
  return toProjectRel(id, file.replace(/^"|"$/g, ''));
}

export async function outputPdfPath(id: string): Promise<string | null> {
  const meta = await getProject(id);
  const p = path.join(buildDir(id), `${path.basename(meta.mainFile, '.tex')}.pdf`);
  return existsSync(p) ? p : null;
}

export async function clearBuild(id: string): Promise<void> {
  await fs.rm(buildDir(id), { recursive: true, force: true });
}

// ---------------------------------------------------------------- SyncTeX

export interface SyncTexPosition {
  page: number;
  h: number;
  v: number;
  width: number;
  height: number;
}

async function runSynctex(args: string[]): Promise<string> {
  try {
    const { stdout } = await execFileAsync('synctex', args, { windowsHide: true, timeout: 10_000 });
    return stdout;
  } catch (err: any) {
    return err?.stdout ?? '';
  }
}

/** Source line → PDF location. */
export async function synctexForward(id: string, file: string, line: number, column: number): Promise<SyncTexPosition[]> {
  const pdf = await outputPdfPath(id);
  if (!pdf) return [];
  const input = path.join(filesRoot(id), file);
  const out = await runSynctex(['view', '-i', `${line}:${column}:${input}`, '-o', pdf]);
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
  const pdf = await outputPdfPath(id);
  if (!pdf) return null;
  const out = await runSynctex(['edit', '-o', `${page}:${x}:${y}:${pdf}`]);
  const input = out.match(/^Input:(.*)$/m)?.[1]?.trim();
  const line = Number(out.match(/^Line:(\d+)/m)?.[1]);
  if (!input || !line) return null;
  const rel = toProjectRel(id, path.resolve(filesRoot(id), input));
  return rel ? { file: rel, line } : null;
}
