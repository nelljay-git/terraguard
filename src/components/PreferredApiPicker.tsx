import { API_OPTIONS, usePreferredApi } from '../lib/usePreferredApi';
import './SettingsModal.css';
import './PreferredApiPicker.css';

/**
 * Earthquake data-source picker.
 *
 * Signed-in users: saved to their account profile (so it follows them across
 * devices) and mirrored to localStorage + the FCM push source.
 * Guests: saved to this device only (localStorage) — no account required.
 * Either way the page reloads shortly after a change so every feed picks up
 * the new source.
 */
export function PreferredApiPicker({ standalone = false }: { standalone?: boolean }) {
  const { signedIn, selected, saving, error, success, choose } = usePreferredApi();

  return (
    <div className={`settings-api-section api-picker${standalone ? ' api-picker--standalone' : ''}`}>
      <span className="settings-field-label" id="preferred-api-label">Preferred API</span>
      <div className="settings-api-options" role="radiogroup" aria-labelledby="preferred-api-label">
        {API_OPTIONS.map((opt) => (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={selected === opt.value}
            className={`settings-api-btn${selected === opt.value ? ' active' : ''}`}
            onClick={() => choose(opt.value)}
            disabled={saving}
          >
            <strong>{opt.label}</strong>
            <small>{opt.sub}</small>
          </button>
        ))}
      </div>
      <p className="settings-hint">
        {signedIn
          ? 'Choose your preferred earthquake data source. Saved to your account and this device.'
          : 'Choose your preferred earthquake data source. Not signed in — saved on this device only.'}
      </p>
      {error && <div className="settings-error" role="alert">{error}</div>}
      {success && <div className="settings-success" role="status">{success}</div>}
    </div>
  );
}
