/**
 * Per-project Version History (Snapshots).
 *
 * Each project keeps up to MAX_SNAPSHOTS compressed .zip snapshots under
 * `data/projects/<id>/snapshots/<snapId>.zip` alongside `index.json`. Restoring updates open Yjs
 * rooms cleanly and saves a protective "Before restore" snapshot automatically.
 */
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { customAlphabet } from 'nanoid';
import { closeForDelete, flushProject, hasOpenRoom, replaceText } from './collab.js';
import { broadcast } from './events.js';
import {
  HttpError, filesRoot, getProject, isTextFile, kindOf, listFiles, normalizeRel, projectDir, resolveInProject,
  touchProject, updateProject,
} from './projects.js';

export interface SnapshotMeta {
  id: string;
  label: string;
  by: string | null;
  createdAt: string;
  auto?: boolean;
  fileCount: number;
  totalBytes: number;
}

export interface SnapshotFileStatus {
  path: string;
  status: 'modified' | 'added' | 'deleted' | 'unchanged';
  isText: boolean;
  size: number;
}

const MAX_SNAPSHOTS = 30;
const AUTO_INTERVAL_MS = 20 * 60 * 1000;
const MAX_SNAPSHOT_FILE_BYTES = 25 * 1024 * 1024;
const MAX_SNAPSHOT_TOTAL_BYTES = 100 * 1024 * 1024;
const MAX_DIFF_BYTES = 1024 * 1024;
const SNAP_ID_RE = /^[a-z0-9]{8,16}$/;
const newSnapId = customAlphabet('0123456789abcdefghijklmnopqrstuvwxyz', 10);

const snapshotsDir = (id: string) => path.join(projectDir(id), 'snapshots');
const indexPath = (id: string) => path.join(snapshotsDir(id), 'index.json');
const zipPath = (id: string, snapId: string) => {
  if (!SNAP_ID_RE.test(snapId)) throw new HttpError(400, 'Invalid snapshot ID');
  return path.join(snapshotsDir(id), `${snapId}.zip`);
};

const locks = new Map<string, Promise<void>>();
async function withLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(id) ?? Promise.resolve();
  let release!: () => void;
  const turn = prev.then(() => new Promise<void>((r) => (release = r)));
  locks.set(id, turn);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (locks.get(id) === turn) locks.delete(id);
  }
}

async function readIndex(id: string): Promise<SnapshotMeta[]> {
  try {
    const raw = await fs.readFile(indexPath(id), 'utf8');
    const parsed = JSON.parse(raw) as { snapshots?: SnapshotMeta[] };
    return Array.isArray(parsed.snapshots) ? parsed.snapshots : [];
  } catch {
    return [];
  }
}

async function writeIndex(id: string, list: SnapshotMeta[]): Promise<void> {
  await fs.mkdir(snapshotsDir(id), { recursive: true });
  const target = indexPath(id);
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, JSON.stringify({ snapshots: list }, null, 2));
  await fs.rename(tmp, target);
}

async function loadSnapshotEntries(id: string, snapId: string): Promise<Map<string, Buffer>> {
  const zp = zipPath(id, snapId);
  if (!existsSync(zp)) throw new HttpError(404, 'Snapshot archive not found');
  const zip = new AdmZip(zp);
  const out = new Map<string, Buffer>();
  for (const e of zip.getEntries()) {
    if (e.isDirectory) continue;
    const rel = normalizeRel(e.entryName);
    out.set(rel, e.getData());
  }
  return out;
}

async function currentFileMap(id: string): Promise<Map<string, Buffer>> {
  const entries = (await listFiles(id)).filter((f) => f.type === 'file');
  const root = filesRoot(id);
  const out = new Map<string, Buffer>();
  for (const e of entries) {
    if ((e.size ?? 0) > MAX_SNAPSHOT_FILE_BYTES) continue;
    out.set(e.path, await fs.readFile(path.join(root, e.path)));
  }
  return out;
}

async function createSnapshotLocked(
  id: string,
  opts: { label?: string; by?: string | null; auto?: boolean },
): Promise<SnapshotMeta> {
  await getProject(id);
  flushProject(id);

  const entries = (await listFiles(id)).filter((f) => f.type === 'file');
  const root = filesRoot(id);
  const zip = new AdmZip();
  let fileCount = 0;
  let totalBytes = 0;

  for (const f of entries) {
    if ((f.size ?? 0) > MAX_SNAPSHOT_FILE_BYTES) continue;
    const data = await fs.readFile(path.join(root, f.path));
    if (totalBytes + data.length > MAX_SNAPSHOT_TOTAL_BYTES) {
      throw new HttpError(413, 'Project files are too large to snapshot (100 MB limit)');
    }
    zip.addFile(f.path, data);
    fileCount++;
    totalBytes += data.length;
  }

  const snapId = newSnapId();
  await fs.mkdir(snapshotsDir(id), { recursive: true });
  const zp = zipPath(id, snapId);
  const tmpZip = `${zp}.${process.pid}.tmp`;
  await zip.writeZipPromise(tmpZip);
  await fs.rename(tmpZip, zp);

  const meta: SnapshotMeta = {
    id: snapId,
    label: (opts.label ?? '').trim().slice(0, 80) || (opts.auto ? 'Auto snapshot' : 'Snapshot'),
    by: opts.by ?? null,
    createdAt: new Date().toISOString(),
    ...(opts.auto ? { auto: true } : {}),
    fileCount,
    totalBytes,
  };

  const list = await readIndex(id);
  list.unshift(meta);
  while (list.length > MAX_SNAPSHOTS) {
    let victimIdx = -1;
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].auto) {
        victimIdx = i;
        break;
      }
    }
    if (victimIdx === -1) victimIdx = list.length - 1;
    const [victim] = list.splice(victimIdx, 1);
    await fs.rm(path.join(snapshotsDir(id), `${victim.id}.zip`), { force: true }).catch(() => {});
  }
  await writeIndex(id, list);
  return meta;
}

export async function listSnapshots(id: string): Promise<SnapshotMeta[]> {
  await getProject(id);
  return readIndex(id);
}

export async function createSnapshot(
  id: string,
  opts: { label?: string; by?: string | null; auto?: boolean } = {},
): Promise<SnapshotMeta> {
  return withLock(id, () => createSnapshotLocked(id, opts));
}

/** Creates an hourly/periodic auto-snapshot after a successful compile if project files changed. */
export async function maybeAutoSnapshot(id: string, by: string | null): Promise<void> {
  try {
    await withLock(id, async () => {
      const existing = await readIndex(id);
      const newest = existing[0];
      if (newest && Date.now() - Date.parse(newest.createdAt) < AUTO_INTERVAL_MS) return;
      if (newest) {
        const newestMs = Date.parse(newest.createdAt);
        const root = filesRoot(id);
        const files = (await listFiles(id)).filter((f) => f.type === 'file');
        let modified = false;
        for (const f of files) {
          const st = await fs.stat(path.join(root, f.path)).catch(() => null);
          if (st && st.mtimeMs > newestMs + 500) {
            modified = true;
            break;
          }
        }
        if (!modified) return;
      }
      await createSnapshotLocked(id, { label: 'Auto snapshot', by, auto: true });
    });
  } catch (err) {
    console.warn('[snapshots] Auto snapshot skipped:', err);
  }
}

export async function inspectSnapshot(
  id: string,
  snapId: string,
): Promise<{ snapshot: SnapshotMeta; files: SnapshotFileStatus[] }> {
  await getProject(id);
  flushProject(id);
  const list = await readIndex(id);
  const snapshot = list.find((s) => s.id === snapId);
  if (!snapshot) throw new HttpError(404, 'Snapshot not found');

  const snapEntries = await loadSnapshotEntries(id, snapId);
  const curEntries = await currentFileMap(id);
  const allPaths = new Set([...snapEntries.keys(), ...curEntries.keys()]);
  const files: SnapshotFileStatus[] = [];

  for (const p of [...allPaths].sort((a, b) => a.localeCompare(b))) {
    const a = snapEntries.get(p);
    const b = curEntries.get(p);
    let status: SnapshotFileStatus['status'];
    if (a && !b) status = 'deleted';
    else if (!a && b) status = 'added';
    else if (a && b && !a.equals(b)) status = 'modified';
    else status = 'unchanged';
    files.push({ path: p, status, isText: isTextFile(p), size: (a ?? b)?.length ?? 0 });
  }
  return { snapshot, files };
}

export async function diffSnapshotFile(
  id: string,
  snapId: string,
  relPath: string,
): Promise<{ path: string; isText: boolean; snapshotText: string; currentText: string }> {
  await getProject(id);
  flushProject(id);
  const rel = normalizeRel(relPath);
  if (!isTextFile(rel)) return { path: rel, isText: false, snapshotText: '', currentText: '' };

  const snapEntries = await loadSnapshotEntries(id, snapId);
  const snapBuf = snapEntries.get(rel);
  const { abs } = resolveInProject(id, rel);
  const curBuf = await fs.readFile(abs).catch(() => null);
  if (!snapBuf && !curBuf) throw new HttpError(404, `"${rel}" not found in snapshot or current project`);
  if ((snapBuf?.length ?? 0) > MAX_DIFF_BYTES || (curBuf?.length ?? 0) > MAX_DIFF_BYTES) {
    return { path: rel, isText: false, snapshotText: '', currentText: '' };
  }
  return {
    path: rel,
    isText: true,
    snapshotText: snapBuf ? snapBuf.toString('utf8') : '',
    currentText: curBuf ? curBuf.toString('utf8') : '',
  };
}

export async function restoreSnapshot(
  id: string,
  snapId: string,
  opts: { path?: string; by?: string | null } = {},
): Promise<{ restored: number; safetySnapshotId: string | null }> {
  return withLock(id, async () => {
    const project = await getProject(id);
    flushProject(id);
    const list = await readIndex(id);
    if (!list.some((s) => s.id === snapId)) throw new HttpError(404, 'Snapshot not found');

    const snapEntries = await loadSnapshotEntries(id, snapId);
    const curEntries = await currentFileMap(id);

    // Avoid a redundant "Before restore" snapshot only when the newest snapshot already matches disk byte-for-byte.
    let safetySnapshotId: string | null = null;
    const newest = list[0];
    let isAlreadyCaptured = false;
    if (newest && Date.now() - Date.parse(newest.createdAt) < 60_000) {
      const newestEntries = await loadSnapshotEntries(id, newest.id).catch(() => null);
      if (
        newestEntries &&
        newestEntries.size === curEntries.size &&
        [...curEntries.entries()].every(([k, buf]) => newestEntries.get(k)?.equals(buf))
      ) {
        isAlreadyCaptured = true;
      }
    }
    if (!isAlreadyCaptured) {
      const safety = await createSnapshotLocked(id, { label: 'Before restore', by: opts.by ?? null, auto: true });
      safetySnapshotId = safety.id;
    }

    let restored = 0;
    const writeRestoredFile = async (rel: string, data: Buffer) => {
      const { abs } = resolveInProject(id, rel);
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, data);
      if (isTextFile(rel) && hasOpenRoom(id, rel)) {
        replaceText(id, rel, data.toString('utf8'));
      } else if (!isTextFile(rel)) {
        closeForDelete(id, rel);
      }
      restored++;
    };

    const removeCurrentFile = async (rel: string) => {
      const { abs } = resolveInProject(id, rel);
      closeForDelete(id, rel);
      await fs.rm(abs, { force: true });
      restored++;
    };

    if (opts.path) {
      const rel = normalizeRel(opts.path);
      const targetData = snapEntries.get(rel);
      const curData = curEntries.get(rel);
      if (targetData) {
        if (!curData || !curData.equals(targetData)) await writeRestoredFile(rel, targetData);
      } else if (curData) {
        await removeCurrentFile(rel);
      } else {
        throw new HttpError(404, `"${rel}" not found`);
      }
    } else {
      for (const rel of curEntries.keys()) {
        if (!snapEntries.has(rel)) await removeCurrentFile(rel);
      }
      for (const [rel, data] of snapEntries.entries()) {
        const cur = curEntries.get(rel);
        if (!cur || !cur.equals(data)) await writeRestoredFile(rel, data);
      }
      // Keep mainFile pointing to an existing .tex file in LaTeX projects.
      if (kindOf(project) === 'latex' && !snapEntries.has(project.mainFile)) {
        const nextMain =
          [...snapEntries.keys()].find((p) => /(^|\/)main\.tex$/i.test(p)) ??
          [...snapEntries.keys()].find((p) => /\.tex$/i.test(p));
        if (nextMain) await updateProject(id, { mainFile: nextMain });
      }
    }

    await touchProject(id);
    broadcast(id, { type: 'tree' });
    broadcast(id, { type: 'project' });
    return { restored, safetySnapshotId };
  });
}

export async function deleteSnapshot(id: string, snapId: string): Promise<void> {
  return withLock(id, async () => {
    await getProject(id);
    const zp = zipPath(id, snapId);
    const list = await readIndex(id);
    const next = list.filter((s) => s.id !== snapId);
    if (next.length === list.length) throw new HttpError(404, 'Snapshot not found');
    await writeIndex(id, next);
    await fs.rm(zp, { force: true });
  });
}
