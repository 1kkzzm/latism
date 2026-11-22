// Stays connected to one file and reports the text length after every (re)sync.
// Usage: node scripts/restart-test-client.mjs <baseUrl> <projectId> <file> <seconds>
import { WebSocket } from 'ws';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
const [base, projectId, file, seconds] = process.argv.slice(2);
const doc = new Y.Doc();
const provider = new WebsocketProvider(base.replace(/^http/, 'ws') + '/collab', `${projectId}/${encodeURIComponent(file)}`, doc, { WebSocketPolyfill: WebSocket, disableBc: true });
provider.on('sync', (s) => s && console.log('synced, length =', doc.getText('content').length));
provider.on('status', ({ status }) => console.log('status', status));
setTimeout(() => { provider.destroy(); setTimeout(() => process.exit(0), 200); }, Number(seconds) * 1000);
