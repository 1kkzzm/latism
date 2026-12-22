/**
 * Where TeX runs.
 *
 * "local": latexmk from the TeX distribution installed on this computer. TeX can read any file the
 * server can, including other projects.
 *
 * "docker": every project gets its own container that sees only that project's files (read-only)
 * and its build folder. No network, limited memory, CPU and processes. Containers stay warm between
 * compiles so only the first compile pays the start-up cost, and are removed after a while unused.
 * Nothing is stored in a container: sources, PDFs and logs stay in data/projects/<id>/ on the host.
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { TEX_SANDBOX, TEX_IMAGE, TEX_HOST_FONTS, TEX_IDLE_MINUTES, TEX_MEMORY, TEX_CPUS } from './config.js';
import { buildDir, filesRoot } from './projects.js';

const execFileAsync = promisify(execFile);

export interface RunResult {
  code: number | null;
  output: string;
  timedOut: boolean;
}

export interface TexRunner {
  kind: 'local' | 'docker';
  /** Project source and build folders as the TeX process sees them. */
  paths(id: string): { root: string; out: string; sep: string };
  run(id: string, command: string, args: string[], env: Record<string, string>, timeoutMs: number): Promise<RunResult>;
  /** Maps a path printed by TeX or SyncTeX back to a project-relative path, or null if it is outside. */
  toRel(id: string, file: string): string | null;
}

/** Console output kept from a run: its start and its end. A looping document can print without limit. */
const KEEP_OUTPUT = 2 * 1024 * 1024;

function collect(child: ChildProcess, timeoutMs: number, onTimeout: () => void): Promise<RunResult> {
  return new Promise((resolve) => {
    let head = '';
    let tail = '';
    const add = (d: Buffer) => {
      if (head.length < KEEP_OUTPUT) head += d;
      else {
        tail += d;
        if (tail.length > 2 * KEEP_OUTPUT) tail = tail.slice(-KEEP_OUTPUT);
      }
    };
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      onTimeout();
    }, timeoutMs);
    child.stdout?.on('data', add);
    child.stderr?.on('data', add);
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: -1, output: head + tail + `\nCould not start: ${err.message}`, timedOut });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, output: head + tail, timedOut });
    });
  });
}

// ------------------------------------------------------------ local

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

const local: TexRunner = {
  kind: 'local',
  paths: (id) => ({ root: filesRoot(id), out: buildDir(id), sep: path.delimiter }),
  run(id, command, args, env, timeoutMs) {
    const child = spawn(command, args, {
      cwd: filesRoot(id),
      windowsHide: true,
      detached: process.platform !== 'win32',
      env: { ...process.env, ...env },
    });
    return collect(child, timeoutMs, () => child.pid && killTree(child.pid));
  },
  toRel(id, file) {
    const root = filesRoot(id);
    const resolved = path.resolve(root, file);
    if (!resolved.startsWith(root + path.sep)) return null;
    return path.relative(root, resolved).split(path.sep).join('/');
  },
};

// ------------------------------------------------------------ docker

const ROOT = '/work/files';
const OUT = '/work/build';
const FONT_CACHE_VOLUME = 'latism-fontconfig';
/**
 * LuaLaTeX's font name database (luaotfload) takes 10-15 s to build, and a container's TeX cache is
 * a fresh tmpfs. Root keeps one database current in this volume (TeX cannot write it); each container
 * copies it into its own cache before its first LuaLaTeX run.
 */
const LUA_CACHE_VOLUME = 'latism-luaotfload';
const LUA_CACHE = '/var/cache/luaotfload';
const LABEL = 'latism.sandbox=1';
const containerName = (id: string) => `latism-tex-${id}`;

const docker = (args: string[], timeout = 60_000) => execFileAsync('docker', args, { windowsHide: true, timeout });

/** Containers known to be running, with their idle timers. */
const warm = new Map<string, NodeJS.Timeout>();
const starting = new Map<string, Promise<void>>();
/** Containers whose TeX cache already holds the LuaLaTeX font database. */
const luaReady = new Set<string>();
/** Updates of the shared font caches run one at a time. */
let fontCacheUpdate: Promise<unknown> = Promise.resolve();
const updateFontCaches = (args: string[]) =>
  (fontCacheUpdate = fontCacheUpdate.then(() => docker(args, 300_000)).catch(() => {}));

function fontMounts(): string[] {
  const args = [
    '--mount', `type=volume,source=${FONT_CACHE_VOLUME},target=/var/cache/fontconfig`,
    '--mount', `type=volume,source=${LUA_CACHE_VOLUME},target=${LUA_CACHE}`,
  ];
  // Fonts installed on the host (e.g. Times New Roman for a thesis) are visible read-only.
  if (TEX_HOST_FONTS) args.push('--mount', `type=bind,source=${TEX_HOST_FONTS},target=/usr/share/fonts/host,readonly`);
  return args;
}

function scheduleIdleStop(id: string) {
  clearTimeout(warm.get(id));
  warm.set(
    id,
    setTimeout(() => void removeContainer(id), TEX_IDLE_MINUTES * 60_000),
  );
}

async function isRunning(id: string): Promise<boolean> {
  try {
    const { stdout } = await docker(['inspect', '-f', '{{.State.Running}}', containerName(id)], 15_000);
    return stdout.trim() === 'true';
  } catch {
    return false;
  }
}

async function startContainer(id: string): Promise<void> {
  const name = containerName(id);
  luaReady.delete(id);
  await docker(['rm', '-f', name]).catch(() => {});
  await fs.mkdir(buildDir(id), { recursive: true });
  const args = [
    'run', '-d', '--name', name, '--label', LABEL,
    '--network', 'none',
    '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges',
    '--pids-limit', '512',
    // No single file may outgrow this, or a looping document could fill the server's disk.
    '--ulimit', 'fsize=536870912:536870912',
    '--memory', TEX_MEMORY,
    '--cpus', TEX_CPUS,
    '--tmpfs', '/tmp:rw,size=1g',
    '-e', 'HOME=/tmp',
    '-e', 'TEXMFVAR=/tmp/texmf-var',
    '--mount', `type=bind,source=${filesRoot(id)},target=${ROOT},readonly`,
    '--mount', `type=bind,source=${buildDir(id)},target=${OUT}`,
    ...fontMounts(),
  ];
  // On Linux, write the build files as the server's user so it can clean them up.
  if (typeof process.getuid === 'function') args.push('--user', `${process.getuid()}:${process.getgid!()}`);
  args.push('-w', ROOT, TEX_IMAGE, 'sleep', 'infinity');
  await docker(args, 120_000);
  // The shared font cache makes this quick after the very first container.
  if (TEX_HOST_FONTS) await docker(['exec', '-u', '0', name, 'fc-cache'], 300_000).catch(() => {});
}

/** Before a container's first LuaLaTeX run: refresh the shared font database and copy it in. */
async function prepareLuaTeX(id: string): Promise<void> {
  if (luaReady.has(id)) return;
  const name = containerName(id);
  // Incremental (under a second) once the database exists; picks up fonts added on the host.
  await updateFontCaches(['exec', '-u', '0', '-e', `TEXMFCACHE=${LUA_CACHE}`, name, 'luaotfload-tool', '--update']);
  // Copied by the TeX user, so the copy is its own and writable (root cannot chown without capabilities).
  await docker(['exec', name, 'sh', '-c', `mkdir -p /tmp/texmf-var && cp -R ${LUA_CACHE}/. /tmp/texmf-var/`]).catch(() => {});
  luaReady.add(id);
}

/**
 * Builds the shared font caches in a throwaway container, so that even the first compile after
 * installing does not wait for them. Runs in the background when the server starts.
 */
export async function warmFontCaches(): Promise<void> {
  if ((await texRunner()).runner?.kind !== 'docker') return;
  // Not labelled as a sandbox: the start-up cleanup of leftover sandboxes must not remove it.
  await updateFontCaches([
    'run', '--rm', '--network', 'none', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    ...fontMounts(), '-e', `TEXMFCACHE=${LUA_CACHE}`,
    TEX_IMAGE, 'sh', '-c', 'fc-cache; luaotfload-tool --update',
  ]);
}

async function ensureContainer(id: string): Promise<void> {
  if (warm.has(id) && !starting.has(id)) {
    scheduleIdleStop(id);
    return;
  }
  let job = starting.get(id);
  if (!job) {
    job = startContainer(id).finally(() => starting.delete(id));
    starting.set(id, job);
  }
  await job;
  scheduleIdleStop(id);
}

/** Stops a project's container (idle, timed out, or the project was deleted). */
export async function removeContainer(id: string): Promise<void> {
  clearTimeout(warm.get(id));
  warm.delete(id);
  luaReady.delete(id);
  if (runner.kind !== 'docker' && TEX_SANDBOX === 'off') return;
  await docker(['rm', '-f', containerName(id)]).catch(() => {});
}

function execInContainer(id: string, command: string, args: string[], env: Record<string, string>, timeoutMs: number): Promise<RunResult> {
  const envArgs = Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
  const child = spawn('docker', ['exec', ...envArgs, '-w', ROOT, containerName(id), command, ...args], { windowsHide: true });
  // Killing the docker client would leave TeX running in the container: remove the container instead.
  return collect(child, timeoutMs, () => void removeContainer(id));
}

const dockerRunner: TexRunner = {
  kind: 'docker',
  paths: () => ({ root: ROOT, out: OUT, sep: ':' }),
  async run(id, command, args, env, timeoutMs) {
    const needsLua = command === 'lualatex' || args.includes('-lualatex');
    try {
      await ensureContainer(id);
      if (needsLua) await prepareLuaTeX(id);
    } catch (err) {
      return { code: -1, output: `The TeX sandbox could not start: ${(err as Error).message}`, timedOut: false };
    }
    let res = await execInContainer(id, command, args, env, timeoutMs);
    // If the warm container was stopped or removed externally, recreate it once without slowing normal runs with `docker inspect`.
    if (res.code === 125 && /No such container|is not running/i.test(res.output)) {
      warm.delete(id);
      luaReady.delete(id);
      try {
        await ensureContainer(id);
        if (needsLua) await prepareLuaTeX(id);
      } catch (err) {
        return { code: -1, output: `The TeX sandbox could not restart: ${(err as Error).message}`, timedOut: false };
      }
      res = await execInContainer(id, command, args, env, timeoutMs);
    }
    return res;
  },
  toRel(_id, file) {
    let rel = file.replace(/\\/g, '/');
    if (rel.startsWith('/')) {
      if (!rel.startsWith(ROOT + '/')) return null;
      rel = rel.slice(ROOT.length + 1);
    }
    rel = path.posix.normalize(rel);
    if (rel === '.' || rel.startsWith('../') || rel === '..') return null;
    return rel;
  },
};

// ------------------------------------------------------------ choosing

let runner: TexRunner = local;
let dockerProblem: string | null = 'not checked yet';
let checkedAt = 0;
let checking: Promise<void> | null = null;

async function imageAvailable(): Promise<string | null> {
  try {
    await docker(['image', 'inspect', TEX_IMAGE], 8_000);
    return null;
  } catch (err) {
    const msg = String((err as { stderr?: string }).stderr ?? (err as Error).message);
    if (/No such image/i.test(msg)) return `the image ${TEX_IMAGE} is not downloaded yet (run: npm run sandbox:pull)`;
    return 'Docker is not running';
  }
}

function refresh(): Promise<void> {
  checking ??= imageAvailable()
    .then((problem) => {
      dockerProblem = problem;
      runner = problem ? local : dockerRunner;
    })
    .finally(() => {
      checkedAt = Date.now();
      checking = null;
    });
  return checking;
}

/**
 * Picks the runner. "auto" uses Docker when it is running and the image is present, otherwise the
 * local TeX; "docker" never falls back. Only the first call waits for the check; afterwards it is
 * refreshed in the background once a minute, so a stopped or stuck Docker never slows a compile,
 * and starting Docker or finishing the image download takes effect without restarting the server.
 */
export async function texRunner(): Promise<{ runner: TexRunner | null; problem: string | null }> {
  if (TEX_SANDBOX === 'off') return { runner: local, problem: null };
  if (checkedAt === 0) await refresh();
  else if (Date.now() - checkedAt > 60_000) void refresh();
  if (TEX_SANDBOX === 'docker' && dockerProblem) return { runner: null, problem: dockerProblem };
  return { runner, problem: dockerProblem };
}

/** Removes sandbox containers left over from a previous run of the server. */
export async function cleanupContainers(): Promise<void> {
  if (TEX_SANDBOX === 'off') return;
  try {
    const { stdout } = await docker(['ps', '-aq', '--filter', `label=${LABEL}`], 8_000);
    const ids = stdout.split(/\s+/).filter(Boolean);
    if (ids.length) await docker(['rm', '-f', ...ids]);
  } catch {
    /* Docker not running */
  }
}

/** Synchronous best effort for process exit. */
export function stopAllContainersSync(): void {
  for (const id of warm.keys()) {
    try {
      spawn('docker', ['rm', '-f', containerName(id)], { windowsHide: true, stdio: 'ignore', detached: true }).unref();
    } catch {
      /* ignore */
    }
  }
}
