import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import {
  supabase,
  updateUsername as dbUpdateUsername,
  updateAvatarUrl as dbUpdateAvatarUrl,
  updateTheme as dbUpdateTheme,
  updatePreferredApi as dbUpdatePreferredApi,
} from '../lib/supabase';
import { setPreferredApi } from '../lib/apiPreference';
import {
  checkDevPassword,
  endDevAdminSession,
  readDevAdminSession,
  rememberDevAdminPassword,
  startDevAdminSession,
} from '../lib/devAuth';
import type { User } from '@supabase/supabase-js';

export type ThemePreference = 'system' | 'dark' | 'light';

export interface Profile {
  id: string;
  email: string;
  username: string | null;
  username_changed_at: string | null;
  verified: boolean;
  avatar_url: string | null;
  theme: ThemePreference;
  preferred_api: 'phivolcs' | 'usgs' | 'emsc';
}

interface AuthContextValue {
  user: User | null;
  profile: Profile | null;
  loading: boolean;
  /** Local offline admin fallback (Supabase down) — see /devloginterra. */
  devAdmin: boolean;
  signIn: (email: string, password: string) => Promise<string | null>;
  signUp: (email: string, password: string) => Promise<{ error: string | null; needsConfirmation: boolean }>;
  signInWithGoogle: () => Promise<string | null>;
  signOut: () => Promise<void>;
  signInDevAdmin: (password: string) => Promise<string | null>;
  signOutDevAdmin: () => void;
  updateUsername: (username: string) => Promise<string | null>;
  updateAvatarUrl: (url: string | null) => Promise<string | null>;
  updateTheme: (theme: ThemePreference) => Promise<string | null>;
  updatePreferredApi: (api: 'phivolcs' | 'usgs' | 'emsc') => Promise<string | null>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  const [devAdmin, setDevAdmin] = useState(() => readDevAdminSession());

  async function loadProfile(uid: string, email: string) {
    const { data } = await supabase
      .from('profiles')
      .select('id, email, username, username_changed_at, verified, avatar_url, theme, preferred_api')
      .eq('id', uid)
      .maybeSingle();

    if (data) {
      const profile = data as Profile;
      setProfile(profile);
      if (profile.preferred_api) setPreferredApi(profile.preferred_api);
      return;
    }

    // Profile trigger may not have run yet (or old account). Create on demand.
    const { data: inserted, error } = await supabase
      .from('profiles')
      .upsert({ id: uid, email, username: email.split('@')[0] ?? 'user' })
      .select('id, email, username, username_changed_at, verified, avatar_url, theme, preferred_api')
      .single();

    if (!error && inserted) {
      const profile = inserted as Profile;
      setProfile(profile);
      if (profile.preferred_api) setPreferredApi(profile.preferred_api);
    } else {
      setProfile({
        id: uid,
        email,
        username: email.split('@')[0] ?? 'user',
        username_changed_at: null,
        verified: false,
        avatar_url: null,
        theme: 'system',
        preferred_api: 'phivolcs',
      });
    }
  }

  useEffect(() => {
    let cancelled = false;

    supabase.auth.getSession().then(async ({ data }) => {
      if (cancelled) return;
      const session = data.session;
      setUser(session?.user ?? null);
      if (session?.user) {
        await loadProfile(session.user.id, session.user.email ?? '');
      }
      setLoading(false);
    });

    const { data: sub } = supabase.auth.onAuthStateChange(async (_event, session) => {
      if (cancelled) return;
      setUser(session?.user ?? null);
      if (session?.user) {
        await loadProfile(session.user.id, session.user.email ?? '');
      } else {
        setProfile(null);
      }
      setLoading(false);
    });

    return () => {
      cancelled = true;
      sub.subscription.unsubscribe();
    };
  }, []);

  const signIn = async (email: string, password: string): Promise<string | null> => {
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    return error?.message ?? null;
  };

  const signUp = async (
    email: string,
    password: string
  ): Promise<{ error: string | null; needsConfirmation: boolean }> => {
    const { data, error } = await supabase.auth.signUp({ email, password });
    if (error) return { error: error.message, needsConfirmation: false };
    // If no session is returned, email confirmation is enabled for the project.
    const needsConfirmation = !data.session;
    if (!needsConfirmation && data.user) {
      await loadProfile(data.user.id, data.user.email ?? email);
    }
    return { error: null, needsConfirmation };
  };

  const signInWithGoogle = async (): Promise<string | null> => {
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: `${window.location.origin}/auth` },
    });
    return error?.message ?? null;
  };

  const signOut = async (): Promise<void> => {
    await supabase.auth.signOut();
  };

  const signInDevAdmin = async (password: string): Promise<string | null> => {
    const ok = await checkDevPassword(password);
    if (!ok) return 'Incorrect password.';
    rememberDevAdminPassword(password);
    startDevAdminSession();
    setDevAdmin(true);
    return null;
  };

  const signOutDevAdmin = (): void => {
    endDevAdminSession();
    setDevAdmin(false);
  };

  const updateUsername = async (username: string): Promise<string | null> => {
    if (!user) return 'Not signed in.';
    const error = await dbUpdateUsername(user.id, username);
    if (error) return error;
    await loadProfile(user.id, user.email ?? '');
    return null;
  };

  const updateAvatarUrl = async (url: string | null): Promise<string | null> => {
    if (!user) return 'Not signed in.';
    const error = await dbUpdateAvatarUrl(user.id, url);
    if (error) return error;
    await loadProfile(user.id, user.email ?? '');
    return null;
  };

  const updateTheme = async (theme: ThemePreference): Promise<string | null> => {
    if (!user) return 'Not signed in.';
    const error = await dbUpdateTheme(user.id, theme);
    if (error) return error;
    await loadProfile(user.id, user.email ?? '');
    return null;
  };

  const updatePreferredApi = async (api: 'phivolcs' | 'usgs' | 'emsc'): Promise<string | null> => {
    if (!user) return 'Not signed in.';
    const error = await dbUpdatePreferredApi(user.id, api);
    if (error) return error;
    setPreferredApi(api);
    await loadProfile(user.id, user.email ?? '');
    return null;
  };

  useEffect(() => {
    document.documentElement.dataset.theme = profile?.theme ?? 'system';
  }, [profile?.theme]);

  return (
    <AuthContext.Provider
      value={{ user, profile, loading, devAdmin, signIn, signUp, signInWithGoogle, signOut, signInDevAdmin, signOutDevAdmin, updateUsername, updateAvatarUrl, updateTheme, updatePreferredApi }}
    >
      {children}
    </AuthContext.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within an AuthProvider');
  return ctx;
}
