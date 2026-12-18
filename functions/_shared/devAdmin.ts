// Offline (local-admin) authorization for owner-only Pages Functions.
//
// Verifies the X-Dev-Admin-Password header against the same salted SHA-256
// digest the client bundle ships (salt "terraguard:dev-admin:2026"; see
// src/lib/devAuth.ts). The password itself is never stored anywhere — the
// function only compares digests. This mirrors the client-side local admin
// gate so that admin actions still work while Supabase is unreachable.
//
// NOTE: like the client gate, this is not high-grade security — the digest is
// visible in the shipped bundle, so a sufficiently motivated attacker could
// brute-force a weak password offline. It exists to keep the owner's admin
// actions available during a Supabase outage. Use Supabase auth when it works.

const SALT = 'terraguard:dev-admin:2026';
const DIGEST = '8e346ec9a4843e17c8a0161328993e90d5281542110775641eb23c13bdf5fecb';

async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** True when the request carries a valid local-admin password header. */
export async function isDevAdminRequest(request: Request): Promise<boolean> {
  const password = request.headers.get('X-Dev-Admin-Password');
  if (!password) return false;
  try {
    return timingSafeEqual(await sha256Hex(SALT + password), DIGEST);
  } catch {
    return false;
  }
}
