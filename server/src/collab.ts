/**
 * Real-time collaboration server speaking the standard y-websocket protocol.
 *
 * Every text file that is open in at least one browser is backed by an in-memory
 * Y.Doc (room). Edits flow through Yjs and are written back to disk (debounced).
 *
 * Besides the plain file, the Yjs state is persisted too. Browsers keep their Y.Doc
 * across reconnects; if the server rebuilt a room from the plain text after a restart,
 * the reconnecting browser would merge its old copy with the new one and the content
 * would be duplicated. Restoring the same Yjs history avoids that. If the file was
 * changed outside the editor, the difference is applied on top of the stored state.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import path from 'node:path';
import { isTextFile, projectDir, resolveInProject } from './projects.js';

const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;
const SAVE_DEBOUNCE_MS = 800;
const PING_INTERVAL_MS = 30_000;

/** Close codes understood by the client. */
export const CLOSE_NOT_FOUND = 4404;
export const CLOSE_MOVED = 4409;
export const CLOSE_DELETED = 4410;
export const CLOSE_FORBIDDEN = 4403;

/** Signed-in email behind each connection (null when sign-in is off). */
const connEmail = new WeakMap<WebSocket, string | null>();
/** Connections from viewers: their document updates are ignored. */
const readOnlyConns = new WeakSet<WebSocket>();
/** Connections authenticated via a project's share link rather than membership. */
const shareLinkConns = new WeakSet<WebSocket>();

class Room extends Y.Doc {
  readonly conns = new Map<WebSocket, Set<number>>();
  readonly awareness: awarenessProtocol.Awareness;
  private saveTimer: NodeJS.Timeout | null = null;
  private lastSaved: string;
  private dirty = false;
  closed = false;

  constructor(
    readonly key: string,
    readonly projectId: string,
    readonly filePath: string,
    readonly absPath: string,
  ) {
    super({ gc: true });
    const disk = readFileSync(absPath, 'utf8');
    const state = statePath(projectId, filePath);
    if (existsSync(state)) {
      try {
        Y.applyUpdate(this, readFileSync(state));
      } catch (err) {
        console.error(`[collab] Corrupt Yjs state for ${key}, rebuilding from file:`, err);
      }
    }
    const ytext = this.getText('content');
    this.lastSaved = disk;
    if (ytext.toString() !== disk || !existsSync(state)) {
      applyTextDiff(ytext, disk);
      // Persist right away: clients will hold on to exactly this history.
      this.dirty = true;
      this.save();
    }

    this.awareness = new awarenessProtocol.Awareness(this);
    this.awareness.setLocalState(null);
    this.awareness.on(
      'update',
      ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
        const changed = added.concat(updated, removed);
        const ids = origin instanceof WebSocket ? this.conns.get(origin) : undefined;
        if (ids) {
          added.forEach((id) => ids.add(id));
          removed.forEach((id) => ids.delete(id));
        }
        const enc = encoding.createEncoder();
        encoding.writeVarUint(enc, MESSAGE_AWARENESS);
        encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(this.awareness, changed));
        this.broadcast(encoding.toUint8Array(enc));
      },
    );

    this.on('update', (update: Uint8Array) => {
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MESSAGE_SYNC);
      syncProtocol.writeUpdate(enc, update);
      this.broadcast(encoding.toUint8Array(enc));
      this.dirty = true;
      this.scheduleSave();
    });
  }

  text(): string {
    return this.getText('content').toString();
  }

  private broadcast(msg: Uint8Array) {
    for (const conn of this.conns.keys()) send(conn, msg);
  }

  private scheduleSave() {
    if (this.closed) return;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.save(), SAVE_DEBOUNCE_MS);
  }

  save() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    if (this.closed || !this.dirty) return;
    const content = this.text();
    try {
      // State first: if we crash in between, the next load reconciles it with the file.
      const state = statePath(this.projectId, this.filePath);
      mkdirSync(path.dirname(state), { recursive: true });
      writeWhole(this.projectId, state, Y.encodeStateAsUpdate(this));
      if (content !== this.lastSaved) {
        writeWhole(this.projectId, this.absPath, content);
        this.lastSaved = content;
      }
      this.dirty = false;
    } catch (err) {
      console.error(`[collab] Failed to save ${this.key}:`, err);
    }
  }

  /** Stops the room. When `save` is false, pending edits are discarded (file was deleted/replaced). */
  close(code: number, reason: string, save: boolean) {
    if (save) this.save();
    this.closed = true;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    rooms.delete(this.key);
    for (const conn of this.conns.keys()) conn.close(code, reason);
    this.conns.clear();
    this.awareness.destroy();
    this.destroy();
  }
}

/**
 * Writes a new file and renames it over the old one. Writing in place empties the file first, so a full
 * disk or a crash at that moment would lose what someone wrote.
 */
function writeWhole(projectId: string, file: string, data: string | Uint8Array) {
  const tmp = path.join(projectDir(projectId), `.save-${randomBytes(6).toString('hex')}.tmp`);
  try {
    writeFileSync(tmp, data);
    renameSync(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    // Windows refuses to replace a file another program has open; writing into it still works.
    if (process.platform !== 'win32' || !['EPERM', 'EBUSY', 'EACCES'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err;
    writeFileSync(file, data);
  }
}

const rooms = new Map<string, Room>();
const roomKey = (projectId: string, filePath: string) => `${projectId}/${filePath}`;

const stateDir = (projectId: string) => path.join(projectDir(projectId), 'yjs');
const statePath = (projectId: string, filePath: string) =>
  path.join(stateDir(projectId), encodeURIComponent(filePath) + '.bin');

/** Moves stored Yjs state along with a renamed/moved file or folder so Undo history survives. */
function moveState(projectId: string, fromPrefix: string, toPrefix?: string) {
  const dir = stateDir(projectId);
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.bin')) continue;
    const file = decodeURIComponent(name.slice(0, -4));
    if (file !== fromPrefix && !file.startsWith(fromPrefix + '/')) continue;
    const src = path.join(dir, name);
    if (!toPrefix) {
      rmSync(src, { force: true });
      continue;
    }
    const dst = statePath(projectId, toPrefix + file.slice(fromPrefix.length));
    try {
      rmSync(dst, { force: true });
      renameSync(src, dst);
    } catch {
      rmSync(src, { force: true });
    }
  }
}

/** The single replace of the changed middle part that turns `current` into `target`; null if equal. */
function middleEdit(current: string, target: string): TextEdit | null {
  if (current === target) return null;
  let start = 0;
  const max = Math.min(current.length, target.length);
  while (start < max && current.charCodeAt(start) === target.charCodeAt(start)) start++;
  let end = 0;
  while (
    end < max - start &&
    current.charCodeAt(current.length - 1 - end) === target.charCodeAt(target.length - 1 - end)
  ) end++;
  return { from: start, to: current.length - end, insert: target.slice(start, target.length - end) };
}

/** Turns `ytext` into `target` with a single replace of the changed middle part. */
function applyTextDiff(ytext: Y.Text, target: string) {
  const edit = middleEdit(ytext.toString(), target);
  if (!edit) return;
  ytext.doc!.transact(() => {
    if (edit.to > edit.from) ytext.delete(edit.from, edit.to - edit.from);
    if (edit.insert) ytext.insert(edit.from, edit.insert);
  });
}

function send(conn: WebSocket, msg: Uint8Array) {
  if (conn.readyState !== WebSocket.OPEN) return;
  conn.send(msg, (err) => err && conn.close());
}

function openRoom(projectId: string, filePath: string): Room {
  const { rel, abs } = resolveInProject(projectId, filePath);
  const key = roomKey(projectId, rel);
  let room = rooms.get(key);
  if (!room) {
    if (!existsSync(abs) || !isTextFile(rel)) throw new Error('not found');
    room = new Room(key, projectId, rel, abs);
    rooms.set(key, room);
  }
  return room;
}

function handleConnection(conn: WebSocket, room: Room) {
  conn.binaryType = 'arraybuffer';
  room.conns.set(conn, new Set());

  conn.on('message', (data: ArrayBuffer | Buffer) => {
    if (room.closed) return;
    try {
      const decoder = decoding.createDecoder(new Uint8Array(data as ArrayBuffer));
      const encoder = encoding.createEncoder();
      switch (decoding.readVarUint(decoder)) {
        case MESSAGE_SYNC:
          encoding.writeVarUint(encoder, MESSAGE_SYNC);
          if (readOnlyConns.has(conn)) {
            // A viewer may ask for the document (step 1) but never send changes (step 2 / update).
            if (decoding.readVarUint(decoder) === syncProtocol.messageYjsSyncStep1) {
              syncProtocol.readSyncStep1(decoder, encoder, room);
            }
          } else {
            syncProtocol.readSyncMessage(decoder, encoder, room, conn);
          }
          if (encoding.length(encoder) > 1) send(conn, encoding.toUint8Array(encoder));
          break;
        case MESSAGE_AWARENESS:
          awarenessProtocol.applyAwarenessUpdate(room.awareness, decoding.readVarUint8Array(decoder), conn);
          break;
      }
    } catch (err) {
      console.error('[collab] Failed to handle message:', err);
    }
  });

  let alive = true;
  // A malformed frame (e.g. an unmasked one) emits 'error'; unhandled, it would stop the whole server.
  conn.on('error', () => conn.terminate());
  conn.on('pong', () => (alive = true));
  const ping = setInterval(() => {
    if (!alive) return conn.terminate();
    alive = false;
    conn.ping();
  }, PING_INTERVAL_MS);

  conn.on('close', () => {
    clearInterval(ping);
    const ids = room.conns.get(conn);
    room.conns.delete(conn);
    if (ids && !room.closed) awarenessProtocol.removeAwarenessStates(room.awareness, [...ids], null);
    if (room.conns.size === 0 && !room.closed) room.close(1000, 'idle', true);
  });

  // Start the sync handshake and send the current presence of other users.
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, MESSAGE_SYNC);
  syncProtocol.writeSyncStep1(enc, room);
  send(conn, encoding.toUint8Array(enc));
  const states = room.awareness.getStates();
  if (states.size > 0) {
    const aenc = encoding.createEncoder();
    encoding.writeVarUint(aenc, MESSAGE_AWARENESS);
    encoding.writeVarUint8Array(aenc, awarenessProtocol.encodeAwarenessUpdate(room.awareness, [...states.keys()]));
    send(conn, encoding.toUint8Array(aenc));
  }
}

export function createCollabServer(): WebSocketServer {
  // Yjs updates for a long document can be large, but not unbounded.
  const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024 });
  wss.on('connection', (conn: WebSocket, req: IncomingMessage) => {
    // URL: /collab/<projectId>/<encodeURIComponent(filePath)>
    // Everything here must stay synchronous: the client's first sync message can arrive
    // right away and would be lost if no 'message' listener were attached yet.
    const parts = (req.url ?? '').split('?')[0].split('/').filter(Boolean);
    const [, projectId, encodedPath] = parts;
    connEmail.set(conn, (req as { userEmail?: string | null }).userEmail ?? null);
    if ((req as { userRole?: string }).userRole === 'viewer') readOnlyConns.add(conn);
    if ((req as { viaShareLink?: boolean }).viaShareLink) shareLinkConns.add(conn);
    try {
      if (!existsSync(path.join(projectDir(projectId), 'project.json'))) throw new Error('no project');
      const room = openRoom(projectId, decodeURIComponent(encodedPath ?? ''));
      handleConnection(conn, room);
    } catch {
      conn.close(CLOSE_NOT_FOUND, 'not found');
    }
  });
  return wss;
}

function roomsUnder(projectId: string, prefix?: string): Room[] {
  return [...rooms.values()].filter(
    (r) =>
      r.projectId === projectId &&
      (prefix === undefined || r.filePath === prefix || r.filePath.startsWith(prefix + '/')),
  );
}

/** Writes all pending edits of a project to disk (called before compiling, zipping, …). */
export function flushProject(projectId: string) {
  for (const room of roomsUnder(projectId)) room.save();
}

/** Flushes and closes open rooms affected by a rename/move before the disk rename runs. */
export function closeRoomsForMove(projectId: string, prefix: string) {
  for (const room of roomsUnder(projectId, prefix)) room.close(CLOSE_MOVED, 'moved', true);
}

/** Moves persisted Yjs state along with a renamed/moved file or folder so Undo history survives. */
export function moveCollabState(projectId: string, fromPrefix: string, toPrefix?: string) {
  moveState(projectId, fromPrefix, toPrefix);
}

/** Saves and closes rooms affected by a rename/move; clients reopen under the new path with history intact. */
export function closeForMove(projectId: string, prefix: string, toPrefix?: string) {
  closeRoomsForMove(projectId, prefix);
  moveCollabState(projectId, prefix, toPrefix);
}

/** Closes rooms for deleted or overwritten files without saving pending edits. */
export function closeForDelete(projectId: string, prefix?: string) {
  for (const room of roomsUnder(projectId, prefix)) room.close(CLOSE_DELETED, 'deleted', false);
  if (prefix !== undefined) moveState(projectId, prefix);
}

/** Whether at least one browser currently has this file open in a live Yjs room. */
export function hasOpenRoom(projectId: string, filePath: string): boolean {
  const { rel } = resolveInProject(projectId, filePath);
  const room = rooms.get(roomKey(projectId, rel));
  return !!room && !room.closed;
}

/**
 * Closes every editor connection a user has open in a project. Removed users get CLOSE_FORBIDDEN
 * (the client stops); after a role change the default code makes the client reconnect, and the new
 * connection gets the new permissions.
 */
export function disconnectUser(projectId: string, email: string, code = CLOSE_FORBIDDEN, reason = 'access removed') {
  for (const room of roomsUnder(projectId)) {
    for (const conn of room.conns.keys()) {
      if (connEmail.get(conn) === email) conn.close(code, reason);
    }
  }
}
/** Disconnects everyone viewing/editing via a project's share link (when disabled or rotated). */
export function disconnectShareViewers(projectId: string) {
  for (const room of roomsUnder(projectId)) {
    for (const conn of room.conns.keys()) {
      if (shareLinkConns.has(conn)) conn.close(CLOSE_FORBIDDEN, 'share link revoked');
    }
  }
}

export const CLOSE_RECONNECT = 4000;

export function flushAll() {
  for (const room of rooms.values()) room.save();
}

export interface TextEdit {
  from: number;
  to: number;
  insert: string;
}

/**
 * Applies edits worked out from a text file's current content: through its open room when someone
 * has it open (so their editors take the change like any other edit), else on disk. True if changed.
 */
export function editText(projectId: string, filePath: string, compute: (text: string) => TextEdit[]): boolean {
  const { rel, abs } = resolveInProject(projectId, filePath);
  const room = rooms.get(roomKey(projectId, rel));
  const desc = (edits: TextEdit[]) => [...edits].sort((a, b) => b.from - a.from);
  if (room && !room.closed) {
    const edits = compute(room.text());
    if (!edits.length) return false;
    const ytext = room.getText('content');
    room.transact(() => {
      for (const e of desc(edits)) {
        if (e.to > e.from) ytext.delete(e.from, e.to - e.from);
        if (e.insert) ytext.insert(e.from, e.insert);
      }
    });
    return true;
  }
  if (!existsSync(abs)) return false;
  let text = readFileSync(abs, 'utf8');
  const edits = compute(text);
  if (!edits.length) return false;
  for (const e of desc(edits)) text = text.slice(0, e.from) + e.insert + text.slice(e.to);
  writeWhole(projectId, abs, text);
  return true;
}

/** Replaces a text file's whole content as one edit of the part that changed. True if changed. */
export function replaceText(projectId: string, filePath: string, content: string): boolean {
  return editText(projectId, filePath, (text) => {
    const edit = middleEdit(text, content);
    return edit ? [edit] : [];
  });
}
