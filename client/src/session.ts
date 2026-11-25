import { createContext, useContext } from 'react';
import type { AuthMode, Session } from './api';

/** Who is signed in (loaded once by <App> before any page renders). */
export const SessionContext = createContext<Session>({ email: null, admin: true, auth: 'none' });
export const useSession = () => useContext(SessionContext);

/** "nguyen.van-an@gmail.com" -> "Nguyen Van An": a friendly default display name. */
export function nameFromEmail(email: string): string {
  return email
    .split('@')[0]
    .split(/[._+-]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ')
    .slice(0, 40);
}

export const signOutUrl = (auth: AuthMode) =>
  auth === 'google' ? '/api/auth/logout' : '/cdn-cgi/access/logout';

export async function signOut(auth: AuthMode): Promise<void> {
  if (auth === 'google') {
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    location.replace('/');
    return;
  }
  location.assign('/cdn-cgi/access/logout');
}

/** Signs in with Google (or Cloudflare Access when configured), then returns to the current page. */
export const signInUrl = () => {
  const cur = location.pathname + location.search;
  return `/api/login${cur.length > 1 ? `?next=${encodeURIComponent(cur)}` : ''}`;
};
