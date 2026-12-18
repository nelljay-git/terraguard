// Local (offline) admin fallback — used when Supabase auth is unreachable.
//
// The password is never stored: only a salted SHA-256 digest ships in the
// bundle, and every submitted password is hashed the same way before it is
// compared (constant-time hex compare).
//
// NOTE: this is a client-side gate, not real security. Anyone who inspects the
// bundle can attempt to brute-force the digest offline. It exists so the admin
// pages stay reachable while Supabase is down — never reuse that password
// anywhere sensitive, and use real Supabase auth whenever it is available.

const SALT = 'terraguard:dev-admin:2026';
const HASH = '8e346ec9a4843e17c8a0161328993e90d5281542110775641eb23c13bdf5fecb';

// The verified password is kept in memory only (never written to storage) so
// server-side owner-only endpoints can be called as local admin. It is lost
// on reload; expired sessions clear it too.
let sessionPassword: string | null = null;

export function rememberDevAdminPassword(password: string): void {
  sessionPassword = password;
}

export function getDevAdminPassword(): string | null {
  return sessionPassword;
}

export function clearDevAdminPassword(): void {
  sessionPassword = null;
}

const SESSION_KEY = 'tg-dev-admin-until';
const SESSION_MS = 12 * 60 * 60 * 1000; // 12 hours

/** SHA-256 of `SALT + password` as lowercase hex. */
export async function hashPassword(password: string): Promise<string> {
  const data = new TextEncoder().encode(`${SALT}${password}`);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Constant-time comparison of two lowercase hex digests. */
function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Hash the submitted password and compare it to the stored digest. */
export async function checkDevPassword(password: string): Promise<boolean> {
  if (!password) return false;
  try {
    return timingSafeEqualHex(await hashPassword(password), HASH);
  } catch {
    return false;
  }
}

/** True while a valid local admin session is active in this tab. */
export function readDevAdminSession(): boolean {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return false;
    const until = Number(raw);
    if (!Number.isFinite(until) || Date.now() > until) {
      sessionStorage.removeItem(SESSION_KEY);
      sessionPassword = null;
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function startDevAdminSession(): void {
  try {
    sessionStorage.setItem(SESSION_KEY, String(Date.now() + SESSION_MS));
  } catch { /* ignore storage errors */ }
}

export function endDevAdminSession(): void {
  sessionPassword = null;
  try {
    sessionStorage.removeItem(SESSION_KEY);
  } catch { /* ignore storage errors */ }
}
