// Two simulated users edit the same file concurrently; checks convergence and disk persistence.
// Usage: node scripts/collab-smoke-test.mjs <baseUrl> <projectId> <file>
import { WebSocket } from 'ws';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';

const [base, projectId, file] = process.argv.slice(2);
const wsBase = base.replace(/^http/, 'ws') + '/collab';
const room = `${projectId}/${encodeURIComponent(file)}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function client(name) {
  const doc = new Y.Doc();
  const provider = new WebsocketProvider(wsBase, room, doc, { WebSocketPolyfill: WebSocket, disableBc: true });
  provider.awareness.setLocalStateField('user', { name });
  const synced = new Promise((r) => provider.on('sync', (s) => s && r()));
  return { doc, provider, text: doc.getText('content'), synced };
}

const a = client('Alice');
const b = client('Bob');
await Promise.all([a.synced, b.synced]);
const initial = a.text.toString();
console.log('synced, initial length', initial.length, 'same on both:', initial === b.text.toString());

// Concurrent edits at the start and end of the document.
a.text.insert(0, '% edited by Alice\n');
b.text.insert(b.text.length, '\n% edited by Bob\n');
await sleep(500);
console.log('converged:', a.text.toString() === b.text.toString());
console.log('awareness users seen by Alice:', [...a.provider.awareness.getStates().values()].map((s) => s.user?.name));

await sleep(1500); // server debounce
const disk = await (await fetch(`${base}/api/projects/${projectId}/raw/${file}`)).text();
console.log('saved to disk:', disk === a.text.toString());

// Undo the test edits so the file is back to its original content.
a.text.delete(0, '% edited by Alice\n'.length);
a.text.delete(a.text.length - '\n% edited by Bob\n'.length, '\n% edited by Bob\n'.length);
await sleep(1500);
const restored = await (await fetch(`${base}/api/projects/${projectId}/raw/${file}`)).text();
console.log('restored:', restored === initial);
a.provider.destroy(); b.provider.destroy();

// A room for a missing file must be refused with a 44xx code.
const c = new WebsocketProvider(wsBase, `${projectId}/${encodeURIComponent('khong-ton-tai.tex')}`, new Y.Doc(), { WebSocketPolyfill: WebSocket, disableBc: true });
c.on('closed', (e) => { console.log('missing file closed with', e.code); c.destroy(); process.exit(0); });
setTimeout(() => { console.log('ERROR: missing file not refused'); process.exit(1); }, 3000);
