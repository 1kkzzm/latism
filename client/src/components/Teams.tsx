import { useEffect, useState } from 'react';
import { api, type Team } from '../api';
import { Modal, useDialog } from './Dialog';
import { Icon } from './Icon';

/** Teams: named lists of people a project can be shared with in one go (from its Share dialog). */
export function TeamsDialog({ me, onClose }: { me: string; onClose: () => void }) {
  const dialog = useDialog();
  const [teams, setTeams] = useState<Team[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [rename, setRename] = useState('');
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const team = teams?.find((t) => t.id === openId) ?? null;
  const owner = team?.owner === me;

  useEffect(() => {
    api.teams().then(setTeams).catch((e: Error) => setError(e.message));
  }, []);

  useEffect(() => {
    setRename(team?.name ?? '');
    setEmail('');
    setError(null);
  }, [openId]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Runs a change; a team it returns replaces the old copy, `null` drops the open team. */
  const run = async (change: () => Promise<Team | null>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const next = await change();
      if (next) {
        setTeams((ts) => {
          const rest = (ts ?? []).filter((t) => t.id !== next.id);
          return [...rest, next].sort((a, b) => a.name.localeCompare(b.name));
        });
      } else {
        setTeams((ts) => (ts ?? []).filter((t) => t.id !== openId));
        setOpenId(null);
      }
      return next;
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    const created = await run(() => api.createTeam(newName.trim()));
    if (created) {
      setNewName('');
      setOpenId(created.id);
    }
  };

  const addPerson = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!team || !email.trim()) return;
    if (await run(() => api.addTeamMember(team.id, email.trim()))) setEmail('');
  };

  const remove = async (who: string) => {
    if (!team) return;
    const leaving = who === me;
    if (leaving) {
      const ok = await dialog.confirm({
        title: `Leave ${team.name}?`,
        message: 'You lose access to the projects shared with this team.',
        confirmLabel: 'Leave team',
        danger: true,
      });
      if (!ok) return;
    }
    await run(async () => (await api.removeTeamMember(team.id, who)) ?? null);
  };

  const destroy = async () => {
    if (!team) return;
    const ok = await dialog.confirm({
      title: `Delete ${team.name}?`,
      message: 'Projects shared with this team are no longer shared with its people. The projects themselves stay.',
      confirmLabel: 'Delete team',
      danger: true,
    });
    if (ok) await run(async () => (await api.deleteTeam(team.id), null));
  };

  if (!team) {
    return (
      <Modal title="Teams" onClose={onClose}>
        <form className="share-add" onSubmit={create}>
          <label className="field-label" htmlFor="team-new">New team</label>
          <div className="share-row">
            <input
              id="team-new"
              className="text-input"
              maxLength={40}
              autoComplete="off"
              placeholder="e.g. Thesis group"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
            />
            <button className="btn btn-primary" type="submit" disabled={busy || !newName.trim()}>
              <Icon name="plus" />
              Create
            </button>
          </div>
        </form>
        {error && <p className="error-text small" role="alert">{error}</p>}

        <div className="field-label">Your teams</div>
        {!teams && !error && <p className="muted small">Loading…</p>}
        {teams && (
          <ul className="member-list">
            {teams.map((t) => (
              <li key={t.id} className="member">
                <button type="button" className="team-row" onClick={() => setOpenId(t.id)}>
                  <span className="member-email">{t.name}</span>
                  <span className="member-role">
                    {t.members.length + 1} {t.members.length ? 'people' : 'person'}
                    {t.owner === me ? ' · Owner' : ''}
                  </span>
                  <Icon name="chevronRight" size={14} />
                </button>
              </li>
            ))}
            {teams.length === 0 && <li className="member muted small">No teams yet.</li>}
          </ul>
        )}
        <p className="muted small">Share a project with a team from the project&rsquo;s Share dialog.</p>
      </Modal>
    );
  }

  return (
    <Modal title={team.name} onClose={onClose}>
      <button type="button" className="btn-small team-back" onClick={() => setOpenId(null)}>
        <Icon name="arrowLeft" size={13} />
        All teams
      </button>

      {owner && (
        <>
          <form
            className="share-add"
            onSubmit={(e) => {
              e.preventDefault();
              if (rename.trim() && rename.trim() !== team.name) void run(() => api.renameTeam(team.id, rename.trim()));
            }}
          >
            <label className="field-label" htmlFor="team-name">Name</label>
            <div className="share-row">
              <input
                id="team-name"
                className="text-input"
                maxLength={40}
                value={rename}
                onChange={(e) => setRename(e.target.value)}
              />
              <button className="btn" type="submit" disabled={busy || !rename.trim() || rename.trim() === team.name}>
                Rename
              </button>
            </div>
          </form>
          <form className="share-add" onSubmit={addPerson}>
            <label className="field-label" htmlFor="team-email">Add people by email</label>
            <div className="share-row">
              <input
                id="team-email"
                className="text-input"
                type="email"
                autoComplete="off"
                placeholder="friend@gmail.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
              <button className="btn btn-primary" type="submit" disabled={busy || !email.trim()}>
                <Icon name="userPlus" />
                Add
              </button>
            </div>
          </form>
        </>
      )}
      {error && <p className="error-text small" role="alert">{error}</p>}

      <div className="field-label">People</div>
      <ul className="member-list">
        <li className="member">
          <span className="member-email">{team.owner}{team.owner === me && <span className="muted"> (you)</span>}</span>
          <span className="member-role">Owner</span>
        </li>
        {team.members.map((m) => (
          <li key={m} className="member">
            <span className="member-email">{m}{m === me && <span className="muted"> (you)</span>}</span>
            {owner && (
              <button className="icon-btn" onClick={() => void remove(m)} aria-label={`Remove ${m}`} title="Remove from team" disabled={busy}>
                <Icon name="close" />
              </button>
            )}
          </li>
        ))}
      </ul>

      <div className="share-link-actions">
        {owner ? (
          <button type="button" className="btn-small danger" disabled={busy} onClick={() => void destroy()}>
            Delete team
          </button>
        ) : (
          <button type="button" className="btn-small danger" disabled={busy} onClick={() => void remove(me)}>
            <Icon name="leave" size={13} />
            Leave team
          </button>
        )}
      </div>
    </Modal>
  );
}
