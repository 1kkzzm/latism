import type { PresenceUser } from '../useProjectEvents';

/** The other people here, as round badges: at most `max` circles, the last one a count when there are more. */
export function People({ users, max, label, className }: { users: PresenceUser[]; max: number; label: string; className: string }) {
  if (!users.length) return null;
  const faces = users.length > max ? max - 1 : max;
  const rest = users.slice(faces);
  return (
    <div className={className} role="group" aria-label={`${label}: ${users.map((u) => u.name).join(', ')}`}>
      {users.slice(0, faces).map((u) => (
        <span
          key={u.email ? u.email.toLowerCase() : u.clientId}
          className="avatar"
          style={{ background: u.color }}
          title={`${u.name}${u.email ? ` (${u.email})` : ''}${u.file ? ` – in ${u.file}` : ''}`}
          aria-hidden="true"
        >
          {u.name.slice(0, 1).toUpperCase()}
        </span>
      ))}
      {rest.length > 0 && (
        <span className="avatar more" title={rest.map((u) => u.name).join(', ')} aria-hidden="true">+{rest.length}</span>
      )}
    </div>
  );
}
