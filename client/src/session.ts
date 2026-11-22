import { createContext, useContext } from 'react';
import type { Session } from './api';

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

/** Cloudflare Access ends the session at this path and shows its sign-in page again. */
export const SIGN_OUT_URL = '/cdn-cgi/access/logout';
