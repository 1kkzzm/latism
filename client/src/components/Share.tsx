import { useEffect, useState } from 'react';
import { api, canManage, type Members, type Role, type ShareRole } from '../api';
import { useSession } from '../session';
import { Modal, useDialog } from './Dialog';
import { Icon } from './Icon';

/** Sharing dialogs, used by the LaTeX editor and the vault workspace alike. */

export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Clipboard API needs a secure context; fall back to a hidden textarea.
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
}

/** Sharing when sign-in is on: the project opens only for the emails listed here. */
export function ShareByEmailDialog({
  projectId,
  role,
  me,
  version,
  onClose,
  route = 'project',
}: {
  projectId: string;
  /** The hash route the link opens: the LaTeX editor or the vault workspace. */
  route?: 'project' | 'vault';
  role: Role | undefined;
  me: string | null;
  /** Bumped whenever the project changes, so the list follows edits made elsewhere. */
  version: number;
  onClose: () => void;
}) {
  const dialog = useDialog();
  const [data, setData] = useState<Members | null>(null);
  const [email, setEmail] = useState('');
  const [newRole, setNewRole] = useState<ShareRole>('editor');
  const [busy, setBusy] = useState(false);
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkNotice, setLinkNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const session = useSession();
  const manage = canManage(role);
  const link = `${location.origin}/${route}/${projectId}`;
  const linkEnabled = Boolean(data?.shareLink?.enabled);
  const publicLink =
    linkEnabled && data?.shareLink?.token ? `${location.origin}/${route}/${projectId}?share=${data.shareLink.token}` : null;
  const activeLink = publicLink ?? link;

  useEffect(() => {
    api.members(projectId).then(setData).catch((e: Error) => setError(e.message));
  }, [projectId, version]);

  useEffect(() => {
    setCopied(false);
  }, [activeLink]);

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      setData(await api.addMember(projectId, email, newRole));
      setEmail('');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const changeRole = async (who: string, role: ShareRole) => {
    setError(null);
    try {
      setData(await api.addMember(projectId, who, role));
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const remove = async (who: string) => {
    setError(null);
    try {
      setData(await api.removeMember(projectId, who));
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const toggleLinkAccess = async (enabled: boolean) => {
    if (linkBusy) return;
    setLinkBusy(true);
    setError(null);
    setLinkNotice(null);
    try {
      setData(await api.updateShareLink(projectId, { enabled }));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLinkBusy(false);
    }
  };

  const rotateLink = async () => {
    if (linkBusy) return;
    const ok = await dialog.confirm({
      title: 'Reset share link?',
      message: 'A new link will be generated and anyone using the previous link will immediately lose access.',
      confirmLabel: 'Reset link',
      danger: true,
    });
    if (!ok) return;
    setLinkBusy(true);
    setError(null);
    setLinkNotice(null);
    try {
      setData(await api.updateShareLink(projectId, { rotate: true }));
      setLinkNotice('New link generated — previous links no longer work.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLinkBusy(false);
    }
  };

  return (
    <Modal title={route === 'vault' ? 'Share vault' : 'Share project'} onClose={onClose}>
      {manage && data?.owner && (
        <form className="share-add" onSubmit={add}>
          <label className="field-label" htmlFor="share-email">Add people by email</label>
          <div className="share-row">
            <input
              id="share-email"
              className="text-input"
              type="email"
              autoComplete="off"
              placeholder="friend@gmail.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              aria-describedby="share-note"
            />
            <select
              className="select share-role"
              value={newRole}
              onChange={(e) => setNewRole(e.target.value as ShareRole)}
              aria-label="Permission for the new person"
            >
              <option value="editor">Can edit</option>
              <option value="viewer">Can view</option>
            </select>
            <button className="btn btn-primary" type="submit" disabled={busy || !email.trim()}>
              <Icon name="userPlus" />
              Add
            </button>
          </div>
          <p id="share-note" className="muted small share-note">
            {session.auth === 'access'
              ? 'They sign in with this address. Make sure it is also allowed in your Cloudflare Access policy.'
              : 'They can open this link after signing in with this Google account.'}
          </p>
        </form>
      )}
      {manage && data && !data.owner && (
        <p className="dialog-message">This project has no owner yet. Claim it from the project list to share it.</p>
      )}
      {error && <p className="error-text small" role="alert">{error}</p>}

      <div className="field-label">People with access</div>
      {!data && !error && <p className="muted small">Loading…</p>}
      {data && (
        <ul className="member-list">
          {data.owner && (
            <li className="member">
              <span className="member-email">{data.owner}{data.owner === me && <span className="muted"> (you)</span>}</span>
              <span className="member-role">Owner</span>
            </li>
          )}
          {data.members.map((m) => (
            <li key={m.email} className="member">
              <span className="member-email">{m.email}{m.email === me && <span className="muted"> (you)</span>}</span>
              {manage ? (
                <>
                  <select
                    className="select select-small member-role-select"
                    value={m.role}
                    onChange={(e) => changeRole(m.email, e.target.value as ShareRole)}
                    aria-label={`Permission for ${m.email}`}
                  >
                    <option value="editor">Can edit</option>
                    <option value="viewer">Can view</option>
                  </select>
                  <button className="icon-btn" onClick={() => remove(m.email)} aria-label={`Remove ${m.email}`} title="Remove access">
                    <Icon name="close" />
                  </button>
                </>
              ) : (
                <span className="member-role">{m.role === 'viewer' ? 'Can view' : 'Can edit'}</span>
              )}
            </li>
          ))}
          {data.members.length === 0 && <li className="member muted small">Not shared with anyone yet.</li>}
        </ul>
      )}
      {!manage && <p className="muted small">Only the owner can add or remove people.</p>}

      <div className="field-label">General access</div>
      <div className="share-access">
        <div className={`share-access-icon ${linkEnabled ? 'open' : ''}`} aria-hidden="true">
          <Icon name={linkEnabled ? 'globe' : 'lock'} size={16} />
        </div>
        <div className="share-access-body">
          <div className="share-access-title">
            {linkEnabled ? 'Anyone with the link' : 'Restricted'}
          </div>
          <p className="muted small share-access-desc">
            {linkEnabled
              ? 'Anyone on the internet with the share link can view read-only (even without signing in).'
              : 'Only people added above can open this link.'}
          </p>
        </div>
        {manage && (
          <select
            className="select select-small share-access-select"
            value={linkEnabled ? 'anyone' : 'restricted'}
            disabled={linkBusy || !data}
            onChange={(e) => void toggleLinkAccess(e.target.value === 'anyone')}
            aria-label="General access"
          >
            <option value="restricted">Restricted</option>
            <option value="anyone">Anyone with the link</option>
          </select>
        )}
      </div>

      <div className="field-label">{publicLink ? 'Share link (view-only)' : route === 'vault' ? 'Vault link' : 'Project link'}</div>
      <div className="share-row">
        <input
          className="text-input"
          readOnly
          value={activeLink}
          aria-label={publicLink ? 'Share link' : route === 'vault' ? 'Vault link' : 'Project link'}
          onFocus={(e) => e.target.select()}
        />
        <button
          className={`btn ${publicLink ? 'btn-primary ' : ''}copy-btn ${copied ? 'copied' : ''}`}
          onClick={async () => {
            await copyText(activeLink);
            setCopied(true);
          }}
        >
          <Icon name={copied ? 'check' : 'copy'} />
          {copied ? 'Copied' : 'Copy link'}
        </button>
      </div>
      {manage && linkEnabled && (
        <div className="share-link-actions">
          <button
            type="button"
            className="btn-small"
            disabled={linkBusy}
            onClick={() => void rotateLink()}
            title="Generate a new share link and invalidate the previous one"
          >
            <Icon name="refresh" size={13} />
            Reset link
          </button>
          {linkNotice && <span className="muted small">{linkNotice}</span>}
        </div>
      )}
    </Modal>
  );
}

export function ShareDialog({
  projectId,
  onClose,
  route = 'project',
}: {
  projectId: string;
  onClose: () => void;
  route?: 'project' | 'vault';
}) {
  const [addresses, setAddresses] = useState<string[]>([]);
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => {
    api.info().then((i) => setAddresses(i.addresses)).catch(() => {});
  }, []);

  const port = location.port ? `:${location.port}` : '';
  const hash = `${route}/${projectId}`;
  const links = [
    `${location.protocol}//${location.host}/${hash}`,
    ...addresses.filter((a) => !location.host.startsWith(a)).map((a) => `${location.protocol}//${a}${port}/${hash}`),
  ];

  const copy = async (link: string) => {
    await copyText(link);
    setCopied(link);
  };

  return (
    <Modal title="Share for real-time editing" onClose={onClose}>
      <p className="dialog-message">
        Anyone who can open one of these links can <b>view and edit</b> this project in real time.
      </p>
      {links.map((link) => (
        <div key={link} className="share-row">
          <input className="text-input" readOnly value={link} aria-label="Share link" onFocus={(e) => e.target.select()} />
          <button className={`btn copy-btn ${copied === link ? 'copied' : ''}`} onClick={() => copy(link)}>
            <Icon name={copied === link ? 'check' : 'copy'} />
            {copied === link ? 'Copied' : 'Copy'}
          </button>
        </div>
      ))}
      <p className="muted small">
        <code>192.168.x.x</code> links work for other computers <b>on the same Wi-Fi/LAN</b>. To collaborate over the
        Internet, run the app on a server (VPS) or use a tunnel such as Cloudflare Tunnel — see the README.
      </p>
    </Modal>
  );
}
