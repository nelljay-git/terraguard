import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { KeyRound, Loader2, ShieldAlert, ShieldCheck, LogOut } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import './AiStudio.css';

/**
 * Offline admin fallback at /devloginterra.
 *
 * Exists so the admin studio stays reachable while Supabase auth is down.
 * The password is hashed in the browser and compared to a stored digest —
 * nothing is written to the database. See src/lib/devAuth.ts for the caveat.
 */
export function DevLoginTerra() {
  const { devAdmin, signInDevAdmin, signOutDevAdmin } = useAuth();
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !password) return;
    setBusy(true);
    setError(null);
    const err = await signInDevAdmin(password);
    setBusy(false);
    setPassword('');
    if (err) {
      setError(err);
      return;
    }
    navigate('/ai', { replace: true });
  }

  return (
    <div className="ai-container container">
      <div className="ai-card ai-gate">
        <div className="ai-badge"><KeyRound size={26} /></div>
        <h1 className="ai-title">Local admin sign-in</h1>

        {devAdmin ? (
          <>
            <p className="text-muted">A local admin session is active in this browser tab.</p>
            <div className="ai-row" style={{ justifyContent: 'center' }}>
              <Link className="ai-btn primary" to="/ai">Open Admin Studio</Link>
              <button type="button" className="ai-btn danger" onClick={signOutDevAdmin}>
                <LogOut size={15} /> Exit local admin
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="text-muted">
              Offline fallback for when Supabase auth is unreachable. This does not sign you
              into the database — posting and push notifications still need a real sign-in.
            </p>
            <form onSubmit={submit} className="ai-field" style={{ width: '100%', textAlign: 'left' }}>
              <span><label htmlFor="dev-password">Password</label></span>
              <input
                id="dev-password"
                className="ai-input"
                type="password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  setError(null);
                }}
                placeholder="Password"
                autoComplete="off"
                spellCheck={false}
                autoFocus
              />
              {error && (
                <p className="ai-msg error" role="alert">
                  <ShieldAlert size={16} /> <span>{error}</span>
                </p>
              )}
              <button type="submit" className="ai-btn primary block" disabled={busy || !password}>
                {busy
                  ? (<><Loader2 size={15} className="spin" /> Checking…</>)
                  : (<><ShieldCheck size={15} /> Unlock</>)}
              </button>
            </form>
          </>
        )}
      </div>
    </div>
  );
}
