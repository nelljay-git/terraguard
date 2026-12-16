import { useCallback, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { getPreferredApi, setPreferredApi } from './apiPreference';
import { syncFcmSource } from './fcm';

export type ApiChoice = 'phivolcs' | 'usgs' | 'emsc';

export const API_OPTIONS: { value: ApiChoice; label: string; sub: string }[] = [
  { value: 'phivolcs', label: 'PHIVOLCS', sub: 'Philippines' },
  { value: 'usgs', label: 'USGS', sub: 'Global · M4.5+' },
  { value: 'emsc', label: 'EMSC', sub: 'Global · M1.0+' },
];

/**
 * Shared "Preferred API" state + save logic.
 *
 * Signed-in users: saved to their account profile (so it follows them across
 * devices) and mirrored to localStorage + the FCM push source.
 * Guests: saved to this device only (localStorage) — no account required.
 * Either way the page reloads shortly after a change so every feed picks up
 * the new source.
 */
export function usePreferredApi({ reload = true }: { reload?: boolean } = {}) {
  const { user, updatePreferredApi } = useAuth();
  const [selected, setSelected] = useState<ApiChoice>(() => getPreferredApi());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const choose = useCallback(
    async (next: ApiChoice): Promise<boolean> => {
      if (next === selected || saving) return false;
      setError(null);
      setSuccess(null);
      setSaving(true);

      if (user) {
        // Signed in: persist to the profile (also mirrors to localStorage + fires
        // the change event), then push the source to this device's push row.
        const err = await updatePreferredApi(next);
        if (err) {
          setSaving(false);
          setError(err);
          return false;
        }
        const synced = await syncFcmSource(next);
        setSelected(next);
        setSuccess(
          synced
            ? 'Preferred API saved. Reloading…'
            : 'Preferred API saved. Push source will sync on next launch. Reloading…',
        );
      } else {
        // Guest: local device only. The change event re-registers the push source
        // on native via useFcmRegistration, so no account is needed.
        setPreferredApi(next);
        setSelected(next);
        setSuccess('Saved on this device. Reloading…');
      }

      setSaving(false);
      if (reload) window.setTimeout(() => window.location.reload(), 600);
      return true;
    },
    [user, updatePreferredApi, selected, saving, reload],
  );

  return { selected, saving, error, success, choose, signedIn: !!user };
}
