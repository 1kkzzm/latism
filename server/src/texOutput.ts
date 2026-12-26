/**
 * What the server takes out of a TeX run.
 *
 * TeX runs on other people's documents, and Lua inside LuaLaTeX can put anything in the build folder:
 * a symbolic link called main.log that points at the server's own files, or a pipe that never ends. So
 * nothing in there is opened by name alone. Files are opened without following links, checked to be
 * plain files inside the build folder, and read up to a limit.
 *
 * Finished PDFs are copied out to data/projects/<id>/pdf/, which TeX cannot see. That copy is what people
 * open and download: it only ever changes from one whole PDF to the next, so a reader never gets half a
 * file while TeX writes, and the last good PDF is still there after a build that fails.
 */
import { randomBytes } from 'node:crypto';
import { constants, createWriteStream } from 'node:fs';
import fs, { type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { buildDir, projectDir } from './projects.js';

/** Zero where the system has no such flag (Windows); the check of the real path covers it there. */
const NOFOLLOW = constants.O_NOFOLLOW ?? 0;
/** Opening a pipe would otherwise wait for someone to write to it. */
const NONBLOCK = constants.O_NONBLOCK ?? 0;

/** Logs longer than this are cut: a runaway document can write gigabytes. */
export const MAX_TEXT = 16 * 1024 * 1024;
const MAX_PDF = 512 * 1024 * 1024;

const isInside = (root: string, file: string) => file.startsWith(root + path.sep);

/** Where an open file really is. Asked of the open handle on Linux, so nothing can be swapped in between. */
const realPathOf = (fh: FileHandle, file: string) =>
  process.platform === 'linux' ? fs.readlink(`/proc/self/fd/${fh.fd}`) : fs.realpath(file);

/** Opens a plain file of the build folder for reading, or null if it is missing or anything else. */
export async function openBuildFile(root: string, file: string): Promise<FileHandle | null> {
  let fh: FileHandle;
  try {
    fh = await fs.open(file, constants.O_RDONLY | NOFOLLOW | NONBLOCK);
  } catch {
    return null;
  }
  try {
    if ((await fh.stat()).isFile() && isInside(await fs.realpath(root), await realPathOf(fh, file))) return fh;
  } catch {
    /* gone, or not readable */
  }
  await fh.close();
  return null;
}

/** The first `limit` bytes of a file in the build folder, or null. */
export async function readBuildFile(root: string, file: string, limit = MAX_TEXT): Promise<Buffer | null> {
  const fh = await openBuildFile(root, file);
  if (!fh) return null;
  try {
    const size = Math.min(limit, (await fh.stat()).size);
    const buf = Buffer.alloc(size);
    let at = 0;
    while (at < size) {
      const { bytesRead } = await fh.read(buf, at, size - at, at);
      if (!bytesRead) break;
      at += bytesRead;
    }
    return buf.subarray(0, at);
  } catch {
    return null;
  } finally {
    await fh.close();
  }
}

/** Replaces a file by renaming a new one over it, which replaces a link instead of writing through it. */
async function replaceFile(tmp: string, target: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fs.rename(tmp, target);
    } catch (err) {
      // Windows can briefly refuse to replace a file another handle is reading.
      if (attempt >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes((err as NodeJS.ErrnoException).code ?? '')) {
        await fs.rm(tmp, { force: true });
        throw err;
      }
      await new Promise((r) => setTimeout(r, 20 * (attempt + 1)));
    }
  }
}

const tmpBeside = (file: string) => path.join(path.dirname(file), `.${randomBytes(9).toString('hex')}.tmp`);

/** Writes a file of the build folder without following a link left at its name. */
export async function writeBuildFile(file: string, data: string | Buffer): Promise<void> {
  const tmp = tmpBeside(file);
  await fs.writeFile(tmp, data, { flag: 'wx' });
  await replaceFile(tmp, file);
}

/** Makes `rel` inside the build folder out of real folders; a link or file in the way is removed. */
export async function ensureBuildFolder(root: string, rel = ''): Promise<string> {
  await fs.mkdir(root, { recursive: true });
  let dir = root;
  for (const part of rel.split('/').filter(Boolean)) {
    dir = path.join(dir, part);
    const st = await fs.lstat(dir).catch(() => null);
    if (st?.isDirectory()) continue;
    if (st) await fs.rm(dir, { force: true });
    await fs.mkdir(dir, { recursive: true });
  }
  return dir;
}

// ------------------------------------------------------------ finished PDFs

export const pdfDir = (id: string) => path.join(projectDir(id), 'pdf');
const publishedPath = (id: string, jobName: string) => path.join(pdfDir(id), `${jobName}.pdf`);
const builtPath = (id: string, jobName: string) => path.join(buildDir(id), `${jobName}.pdf`);

/** Whole milliseconds, so a file and its copy compare equal on every file system. */
const stamp = (st: { mtimeMs: number; size: number }) => `${Math.round(st.mtimeMs)}-${st.size}`;

/** Names one version of a published PDF: the same version is always the same bytes. */
export async function pdfVersion(pdfPath: string): Promise<string | null> {
  const st = await fs.stat(pdfPath).catch(() => null);
  return st ? stamp(st) : null;
}

/** A PDF cut short (TeX stopped, or is still writing) has no end marker. */
async function looksWhole(fh: FileHandle, size: number): Promise<boolean> {
  if (size < 32 || size > MAX_PDF) return false;
  const read = async (length: number, at: number) => {
    const { buffer, bytesRead } = await fh.read(Buffer.alloc(length), 0, length, at);
    return buffer.toString('latin1', 0, bytesRead);
  };
  const tail = Math.min(2048, size);
  return (await read(Math.min(1024, size), 0)).includes('%PDF-') && (await read(tail, size - tail)).includes('%%EOF');
}

export type Published = 'new' | 'same' | 'none';

const publishing = new Map<string, Promise<Published>>();

/**
 * Copies the PDF TeX built for `jobName` out of the build folder. "new": there is a new version;
 * "same": the published one is already this build's; "none": this build left no whole PDF (an earlier
 * one may still be published).
 */
export function publishPdf(id: string, jobName: string): Promise<Published> {
  const key = `${id}/${jobName}`;
  const prev = publishing.get(key) ?? Promise.resolve('none' as Published);
  const job = prev
    .catch(() => 'none' as Published)
    .then(() => copyOut(id, jobName))
    .finally(() => {
      if (publishing.get(key) === job) publishing.delete(key);
    });
  publishing.set(key, job);
  return job;
}

async function copyOut(id: string, jobName: string): Promise<Published> {
  const fh = await openBuildFile(buildDir(id), builtPath(id, jobName));
  if (!fh) return 'none';
  try {
    const st = await fh.stat();
    const target = publishedPath(id, jobName);
    if ((await pdfVersion(target)) === stamp(st)) return 'same';
    if (!(await looksWhole(fh, st.size))) return 'none';
    await fs.mkdir(pdfDir(id), { recursive: true });
    const tmp = tmpBeside(target);
    try {
      await pipeline(fh.createReadStream({ start: 0, autoClose: false }), createWriteStream(tmp, { flags: 'wx' }));
      const time = new Date(Math.round(st.mtimeMs));
      await fs.utimes(tmp, time, time);
    } catch (err) {
      await fs.rm(tmp, { force: true });
      throw err;
    }
    await replaceFile(tmp, target);
    return 'new';
  } finally {
    await fh.close();
  }
}

/** The published PDF of a job. Projects compiled before PDFs were published get theirs on first use. */
export async function publishedPdf(id: string, jobName: string): Promise<string | null> {
  const file = publishedPath(id, jobName);
  if (await pdfVersion(file)) return file;
  await publishPdf(id, jobName).catch(() => 'none');
  return (await pdfVersion(file)) ? file : null;
}

const isOutputPdf = (name: string) =>
  /\.pdf$/i.test(name) && !name.startsWith('.') && !name.startsWith('latism_fmt_') && !/-eps-converted-to\.pdf$/i.test(name);

/** Job names that have a PDF, newest first: published ones, else those still only in the build folder. */
export async function jobsWithPdf(id: string): Promise<string[]> {
  for (const dir of [pdfDir(id), buildDir(id)]) {
    const names = (await fs.readdir(dir).catch(() => [])).filter(isOutputPdf);
    if (!names.length) continue;
    const dated = await Promise.all(
      names.map(async (n) => ({ job: n.slice(0, -4), at: (await fs.lstat(path.join(dir, n)).catch(() => null))?.mtimeMs ?? 0 })),
    );
    return dated.sort((a, b) => b.at - a.at).map((d) => d.job);
  }
  return [];
}

/** Keeps a renamed document's PDF: `from` stays, in case the document is renamed back. */
export async function copyPublishedPdf(id: string, from: string, to: string): Promise<void> {
  if (from === to) return;
  const src = await publishedPdf(id, from);
  if (!src) return;
  const target = publishedPath(id, to);
  const tmp = tmpBeside(target);
  await fs.copyFile(src, tmp);
  const { atime, mtime } = await fs.stat(src);
  await fs.utimes(tmp, atime, mtime);
  await replaceFile(tmp, target);
}
