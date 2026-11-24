import { useEffect, useState } from 'react';
import { api, type ConnectedApp } from '../api';
import { Modal } from './Dialog';
import { Icon } from './Icon';
import { copyText } from './Share';

/** One line to copy: a URL or a command. */
function CopyRow({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="share-row">
      <input className="text-input" readOnly value={value} aria-label={label} onFocus={(e) => e.target.select()} />
      <button
        className={`btn copy-btn ${copied ? 'copied' : ''}`}
        onClick={async () => {
          await copyText(value);
          setCopied(true);
        }}
      >
        <Icon name={copied ? 'check' : 'copy'} />
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
}

function when(ms: number | null): string {
  if (!ms) return 'not used yet';
  const days = Math.floor((Date.now() - ms) / 86_400_000);
  if (days <= 0) return 'used today';
  return days === 1 ? 'used yesterday' : `used ${days} days ago`;
}

/**
 * How to connect an AI agent (Claude, ChatGPT, Codex) to Latism's MCP server, and the apps already
 * connected, each of which can be disconnected.
 */
export function ConnectAiDialog({ onClose }: { onClose: () => void }) {
  const url = `${location.origin}/mcp`;
  const [apps, setApps] = useState<ConnectedApp[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.connectedApps().then(setApps).catch((e: Error) => setError(e.message));
  }, []);

  const disconnect = async (app: ConnectedApp) => {
    try {
      await api.disconnectApp(app.id);
      setApps((list) => (list ?? []).filter((a) => a.id !== app.id));
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <Modal title="Connect an AI agent" onClose={onClose} wide>
      <p className="dialog-message">
        Let Claude, ChatGPT or Codex read, edit, search and compile your projects and vaults. It works as you: it sees
        what you can open, and what you can only view stays read-only.
      </p>
      <CopyRow value={url} label="Latism MCP server address" />

      <dl className="connect-steps">
        <dt>Claude</dt>
        <dd>
          Settings → Connectors → <b>Add custom connector</b>, paste the address, then <b>Connect</b> and allow Latism.
        </dd>
        <dt>Claude Code</dt>
        <dd>
          <CopyRow value={`claude mcp add --transport http latism ${url}`} label="Claude Code command" />
          Then type <code>/mcp</code> in Claude Code, pick <b>latism</b> and choose <b>Authenticate</b>.
        </dd>
        <dt>ChatGPT</dt>
        <dd>
          Settings → Apps &amp; Connectors → Advanced: turn on <b>Developer mode</b>, then <b>Create</b> a connector
          with this address and OAuth sign-in.
        </dd>
        <dt>Codex</dt>
        <dd>
          <CopyRow value={`codex mcp add latism --url ${url}`} label="Codex command" />
          Then run <code>codex mcp login latism</code>.
        </dd>
      </dl>

      <h3 className="connect-heading">Connected apps</h3>
      {error && <p className="error-text small" role="alert">{error}</p>}
      {apps === null && !error && <p className="muted small">Loading…</p>}
      {apps?.length === 0 && <p className="muted small">None yet. Apps you allow show up here.</p>}
      {apps && apps.length > 0 && (
        <ul className="connected-apps">
          {apps.map((a) => (
            <li key={a.id}>
              <Icon name="sparkle" size={14} />
              <span className="connected-name">{a.name}</span>
              <span className="muted small">{when(a.lastUsed)}</span>
              <button className="btn-small danger" onClick={() => disconnect(a)} title={`Take back ${a.name}'s access`}>
                Disconnect
              </button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
