// Builds the auth headers for owner-only /api endpoints (video-trigger,
// fb-post, trigger-daily, ...).
//
// Preference order:
//   1. Local-admin session (offline path): the in-memory dev password is sent
//      as X-Dev-Admin-Password and verified server-side against the same
//      salted digest. If the page was reloaded (password gone from memory)
//      but the 12h local session is still valid, the user is asked to
//      re-enter the dev password — it is verified locally before sending.
//   2. Supabase access token, when a real session exists.
//
// Throws an Error with a user-facing message when neither is available.

import { supabase } from './supabase';
import {
  checkDevPassword,
  getDevAdminPassword,
  readDevAdminSession,
  rememberDevAdminPassword,
} from './devAuth';

export async function getAdminAuthHeaders(): Promise<Record<string, string>> {
  if (readDevAdminSession()) {
    let password = getDevAdminPassword();
    if (!password) {
      const entered = window.prompt(
        'Local admin session is active, but the page was reloaded.\nRe-enter the local admin password to authorize this action:'
      );
      if (entered && (await checkDevPassword(entered))) {
        rememberDevAdminPassword(entered);
        password = entered;
      }
    }
    if (password) return { 'X-Dev-Admin-Password': password };
    throw new Error('Local admin authorization cancelled.');
  }

  const { data: { session } } = await supabase.auth.getSession();
  const token = session?.access_token;
  if (!token) throw new Error('Not signed in (no session token)');
  return { Authorization: `Bearer ${token}` };
}
