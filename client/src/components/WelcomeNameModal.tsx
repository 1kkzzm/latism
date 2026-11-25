import { useState, type FormEvent } from 'react';
import { api } from '../api';
import { nameFromEmail } from '../session';

/**
 * First-login floating prompt asking the user how they would like to be addressed across
 * Latism (project dashboard, real-time cursors, snapshots, and presence).
 */
export function WelcomeNameModal({ email, onSaved }: { email: string; onSaved: (name: string) => void }) {
  const suggested = nameFromEmail(email);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (raw: string) => {
    const trimmed = raw.trim().replace(/\s+/g, ' ');
    if (!trimmed || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.updateProfile(trimmed);
      onSaved(res.name);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void save(value);
  };

  return (
    <div className="modal-backdrop welcome-backdrop">
      <div className="welcome-card" role="dialog" aria-modal="true" aria-labelledby="welcome-name-title">
        <p className="welcome-kicker">Welcome to Latism</p>
        <h2 id="welcome-name-title" className="welcome-title">
          What should we call you?
        </h2>
        <p className="welcome-sub muted">
          This will be your display name across projects, shared cursors, and activity. You can change it anytime.
        </p>
        <form onSubmit={onSubmit}>
          <input
            className="text-input welcome-input"
            autoFocus
            maxLength={40}
            aria-label="Display name"
            placeholder={suggested || 'e.g. Clara'}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            disabled={busy}
          />
          {error && (
            <p className="error-text small welcome-error" role="alert">
              {error}
            </p>
          )}
          <div className="welcome-actions">
            {suggested && (
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => void save(suggested)}
              >
                Use &ldquo;{suggested}&rdquo;
              </button>
            )}
            <button type="submit" className="btn btn-primary" disabled={busy || !value.trim()}>
              {busy ? 'Saving…' : 'Continue'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
