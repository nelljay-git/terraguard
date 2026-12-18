// Manual "Post Video" endpoint behind the owner-gated button on /details.
// Verifies the caller's Supabase login (must match ADMIN_EMAIL), then fires
// TWO repository_dispatch events at the free renderers (GitHub Actions +
// node-canvas + FFmpeg) with the same payload:
//   1. "quake-video" — the classic renderer; results go to Telegram + TikTok
//      (Facebook disabled in that workflow).
//   2. "news-video"  — the Andrew-voice news report; posts to the Facebook Page.
// Both workflows read the identical QUAKE_JSON shape (enrichment nested
// under `extra`), so one payload feeds both. The PAT never touches the
// browser. Each leg reports its own outcome so a news-dispatch failure
// doesn't sink the classic one (and vice versa). No magnitude gate here —
// a human explicitly asked for these videos.
import { isDevAdminRequest } from '../_shared/devAdmin';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Dev-Admin-Password',
};

const DEFAULT_ADMIN = 'gianganwneljae@gmail.com';
// Public-by-design values (also in src/lib/supabase.ts); env overrides win.
const DEFAULT_SUPABASE_URL = 'https://qiszvooehbfjteyrfryk.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InFpc3p2b29laGJmanRleXJmcnlrIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODU3Njc5NTIsImV4cCI6MjEwMTM0Mzk1Mn0.mW_DHjAOqu99PlvrkAuc_VO4CQ-EilsJzZClLVaacio';
const DEFAULT_REPO = 'nelljay-git/terraguard';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...corsHeaders },
  });
}

function esc(v: unknown): string {
  return String(v ?? '').trim();
}

export async function onRequest(context: { request: Request; env?: Record<string, unknown> }) {
  const { request, env } = context;
  if (request.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
  if (request.method !== 'POST') return json({ success: false, error: 'Method not allowed' }, 405);
  const e: Record<string, unknown> = env ?? {};

  // --- 1. Authenticate + authorize the caller ---
  // Local-admin (offline) path first: valid when Supabase is unreachable.
  const devAdminOk = await isDevAdminRequest(request);
  const adminEmail = String(e.ADMIN_EMAIL ?? DEFAULT_ADMIN).toLowerCase();
  if (!devAdminOk) {
  const auth = request.headers.get('Authorization') ?? '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token) return json({ success: false, error: 'Missing login token' }, 401);
  const supabaseUrl = String(e.SUPABASE_URL ?? DEFAULT_SUPABASE_URL).replace(/\/+$/, '');
  const anonKey = String(e.SUPABASE_ANON_KEY ?? DEFAULT_SUPABASE_ANON_KEY);
  const getCallerEmail = async (): Promise<string | null> => {
    try {
      const me = await fetch(`${supabaseUrl}/auth/v1/user`, {
        headers: { apikey: anonKey, Authorization: `Bearer ${token}` },
      });
      if (!me.ok) return null;
      const meJson = (await me.json()) as { email?: string };
      return String(meJson?.email ?? '').toLowerCase() || null;
    } catch {
      return null;
    }
  };
  const callerEmail = await getCallerEmail();
  if (!callerEmail) {
    return json({ success: false, error: 'Invalid login token' }, 401);
  }
  if (callerEmail !== adminEmail) {
    return json({ success: false, error: 'Not authorized' }, 403);
  }
  }

  // --- 2. Validate the quake payload ---
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ success: false, error: 'Invalid JSON body' }, 400);
  }
  const lat = parseFloat(String(body.latitude ?? ''));
  const lng = parseFloat(String(body.longitude ?? ''));
  if (isNaN(lat) || isNaN(lng)) {
    return json({ success: false, error: 'Missing/invalid latitude/longitude' }, 400);
  }

  // --- 3. Fire both renderers ---
  const dispatchToken = String(e.GH_DISPATCH_TOKEN ?? '').trim();
  const repo = String(e.GH_REPO ?? DEFAULT_REPO).trim();
  if (!dispatchToken || !repo.includes('/')) {
    return json({ success: false, error: 'Video trigger not configured (GH_DISPATCH_TOKEN)' }, 500);
  }
  // Enrichment from /details (intensity/threat/shakes/event id). Nested
  // under ONE key: GitHub repository_dispatch rejects payloads with more
  // than 10 top-level properties (HTTP 422). Both workflows consume this
  // exact envelope.
  const clientPayload = {
    source: esc(body.source) || 'manual',
    latitude: String(body.latitude),
    longitude: String(body.longitude),
    magnitude: String(body.magnitude ?? ''),
    depth: String(body.depth ?? ''),
    place: esc(body.location).slice(0, 90),
    datetime: esc(body.datetime),
    extra: {
      intensity: esc(body.intensity).slice(0, 10),
      threat: esc(body.tsunamiThreat).slice(0, 60),
      tsunamiThreat: esc(body.tsunamiThreat).slice(0, 60),
      shakes: Array.isArray(body.shakes)
        ? body.shakes.slice(0, 4).map((r) => {
            const row = (r ?? {}) as Record<string, unknown>;
            return { area: esc(row.area).slice(0, 40), intensity: esc(row.intensity).slice(0, 10) };
          })
        : [],
      usgsEventId: esc(body.usgsEventId).slice(0, 32) || undefined,
      infoNo: esc(body.infoNo).slice(0, 16) || undefined,
    },
  };
  const dispatch = async (eventType: string): Promise<{ ok: boolean; detail?: string }> => {
    try {
      const r = await fetch(`https://api.github.com/repos/${repo}/dispatches`, {
        method: 'POST',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${dispatchToken}`,
          'Content-Type': 'application/json',
          'User-Agent': 'TerraGuard-Pages/1.0',
        },
        body: JSON.stringify({ event_type: eventType, client_payload: clientPayload }),
      });
      return r.status === 204 ? { ok: true } : { ok: false, detail: `HTTP ${r.status}` };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
  };
  const [quake, news] = await Promise.all([
    dispatch('quake-video'),
    dispatch('news-video'),
  ]);
  if (!quake.ok && !news.ok) {
    return json(
      { success: false, error: `Both dispatches failed (classic: ${quake.detail}; news: ${news.detail})` },
      502,
    );
  }
  if (!quake.ok) {
    // News video is en route; only the classic render failed.
    return json(
      { success: false, error: `Classic video dispatch failed (${quake.detail}); news video was dispatched`, news: true },
      502,
    );
  }
  return json({
    success: true,
    quake: true,
    news: news.ok,
    ...(news.ok ? {} : { newsError: news.detail }),
  });
}
