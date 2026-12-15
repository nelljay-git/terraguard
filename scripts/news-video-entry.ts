// Headless "news earthquake" video renderer (GitHub Actions + node-canvas +
// FFmpeg + Edge TTS). Facebook-only companion to the existing quake-video
// pipeline — scripts/video-entry.ts and .github/workflows/video-report.yml
// are untouched.
//
// Input:  QUAKE_JSON env — same shape the quake-video dispatch uses
//           { datetime, latitude, longitude, depth, magnitude, location,
//             intensity?, threat?, usgsEventId?, source?, finalReport?,
//             description?, extra? }
// Output: OUT_DIR/out.mp4 (portrait, reporter voiceover; ~36-42s depending
//   on events/voice), optional Facebook upload when FB_PAGE_ID + a token
//   secret is set.
//
// Voice: Microsoft Edge TTS (the `edge-tts` CLI from pip, or
// `python -m edge_tts`). Free, no API key. Each script line is synthesized
// first, ffprobe-measured, and the scene timeline is rebuilt from the real
// durations; clips are delayed to their line start when muxing. If TTS is
// unavailable the video still renders — silent, subtitles carry the report —
// but it is NOT auto-posted (set NEWS_ALLOW_SILENT=true to allow that).
//
// env knobs: NEWS_VOICE (default en-US-AndrewNeural), NEWS_RATE (default
// "+10%"), NEWS_DESCRIPTION (FB caption override), NEWS_MUSIC_VOL (background
// music level 0–1, default 0.18), FB_PAGE_ID, FB_UPLOAD_TOKEN /
// FB_USER_ACCESS_TOKEN, FB_APP_SECRET.
// Background music: public/sounds/news-bg-music.mp3, looped under the voice,
// mixed low, and always trimmed to the report length (never extends it).
//
// Run: OUT_DIR=/tmp/news1 QUAKE_JSON='{...}' node dist-news-video/news-video-entry.mjs
// (bundle first: npx esbuild scripts/news-video-entry.ts --bundle
//  --platform=node --format=esm --external:react --external:lucide-react
//  --external:canvas --loader:.css=empty --outfile=dist-news-video/news-video-entry.mjs)

import { createCanvas, loadImage } from 'canvas';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import { drawNewsFrame, buildNewsScript, newsTimeline, NEWS_DUR, NEWS_MAX_FELT_ROWS, formatLocalDateTime, pesoLosses, type NewsMeta, type NewsScriptLine } from '../src/components/NewsVideoReport.js';
import {
  W,
  H,
  COLS,
  ROWS,
  TILE,
  MOSAIC_D,
  esriTileUrls,
  epicenterMosaicPx,
  hasTsunamiThreat,
  type MosaicView,
} from '../src/components/VideoReport.js';
import type { PhivolcsEarthquake } from '../src/api/phivolcs.js';
import { fetchDyfiPoints, fetchDyfiShakeText, fetchMmiContours, fetchUsgsCityShakeText, type DyfiPoint, type MmiContour } from '../src/lib/dyfi.js';
import { extractShakeRows, estimateAffectedRadiusKm, estimateDamage, isKnownIntensity, maxIntensityLabel } from '../src/lib/videoMeta.js';

const execFileAsync = promisify(execFile);

// b64url slug for the /details link (same scheme the workers use:
// base64 of "datetime-lat-lng", also resolvable for any source).
function detailsSlug(datetime: string, lat: string, lng: string): string {
  return Buffer.from(`${datetime}-${lat}-${lng}`)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

// FB caption for the news post — mirrors the spoken script scene-by-scene
// so the post reads like the video. felt rows and intensity gate the same
// way as the render. Overridable wholesale via NEWS_DESCRIPTION.
// Exported for test harnesses; not part of the bundle's public surface.
export function buildNewsCaption(quake: NewsQuakeInput, meta: NewsMeta): string {
  const mag = String(quake.magnitude ?? '?');
  const location = (quake.location || 'an unspecified location').trim();
  const { date, time } = formatLocalDateTime(quake.datetime);
  const depthNum = parseFloat(String(quake.depth ?? ''));
  const depth = isNaN(depthNum) ? 'an unconfirmed depth' : String(Math.round(depthNum));
  const src = (quake.source || '').toLowerCase();
  const agency = src === 'phivolcs' ? 'PHIVOLCS' : src === 'emsc' ? 'EMSC' : 'USGS';
  const intensity = (meta.intensity || '').trim();
  const knownInt = isKnownIntensity(intensity);
  const threat = (meta.threat || '').trim();
  const threatPhrase = hasTsunamiThreat(threat) ? threat : 'none';
  const dmg = knownInt ? estimateDamage(mag, intensity) : null;
  const radius = estimateAffectedRadiusKm(mag);
  const shakes = (meta.shakes ?? []).filter((r) => r.area && r.intensity).slice(0, 3);
  const slug = detailsSlug(quake.datetime ?? '', quake.latitude ?? '', quake.longitude ?? '');
  const lossSentence = dmg ? ` Early estimates point to ${pesoLosses(dmg.losses, src)} in possible losses.` : '';
  const agencyLine = knownInt
    ? `According to ${agency}, shaking reached intensity ${intensity}, with possible effects up to ${radius} from the epicenter.`
    : `According to ${agency}, shaking reports are still being gathered from the region.`;

  const lines = [
    `📰 M${mag} — ${location} - ${date} - ${time}`,
    '',
    `A magnitude ${mag} earthquake has struck near ${location}.`,
    `The quake struck at ${time} on ${date}, at a depth of ${depth} kilometers.`,
    agencyLine,
    '',
    `Tsunami threat: ${threatPhrase}.${lossSentence}`,
  ];
  if (shakes.length) {
    lines.push('Shaking was felt strongest in:');
    for (const s of shakes) lines.push(`${s.area.trim()} at intensity ${s.intensity}`);
  }
  lines.push(
    '',
    'Full details are in the link below. This has been your Terra Guard earthquake report.',
    '',
    `Details: https://terraguard-ph.pages.dev/details/${slug}`,
    '',
    '#Earthquake #TerraGuardPH #TerraGuard #EarthquakePH #Lindol',
  );
  return lines.join('\n');
}

interface NewsQuakeInput {
  datetime: string;
  latitude: string;
  longitude: string;
  depth: string;
  magnitude: string;
  location: string;
  place?: string;
  link?: string;
  intensity?: string;
  threat?: string;
  tsunamiThreat?: string;
  description?: string;
  usgsEventId?: string;
  source?: string;
  finalReport?: boolean;
  shakes?: Array<{ area: string; intensity: string }>;
  extra?: {
    intensity?: string;
    threat?: string;
    tsunamiThreat?: string;
    usgsEventId?: string;
    finalReport?: boolean;
    shakes?: Array<{ area: string; intensity: string }>;
  };
}

// ===== Edge TTS helpers =====

const TTS_CANDIDATES: string[][] = [
  ['edge-tts'],
  ['python', '-m', 'edge_tts'],
  ['python3', '-m', 'edge_tts'],
];

async function ttsSynthesize(text: string, outFile: string): Promise<boolean> {
  const voice = (process.env.NEWS_VOICE || 'en-US-AndrewNeural').trim();
  const rate = (process.env.NEWS_RATE || '+10%').trim();
  for (const [cmd, ...pre] of TTS_CANDIDATES) {
    try {
      await execFileAsync(cmd, [...pre, '--voice', voice, '--rate', rate, '--text', text, '--write-media', outFile], {
        timeout: 90_000,
        maxBuffer: 4 * 1024 * 1024,
      });
      if (fs.existsSync(outFile) && fs.statSync(outFile).size > 0) {
        console.log(`tts ok via ${[cmd, ...pre].join(' ')} (voice ${voice})`);
        return true;
      }
    } catch (e) {
      console.error(`tts via ${[cmd, ...pre].join(' ')} failed:`, e instanceof Error ? e.message.slice(0, 300) : e);
    }
  }
  return false;
}

async function mediaDuration(file: string): Promise<number | null> {
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file,
    ]);
    const d = parseFloat(String(stdout).trim());
    return isNaN(d) ? null : d;
  } catch {
    return null;
  }
}

// ===== Facebook helpers (same token chain as video-entry.ts) =====

async function fbAppSecretProof(accessToken: string, appSecret: string): Promise<string | null> {
  try {
    if (!accessToken || !appSecret) return null;
    const { createHmac } = await import('node:crypto');
    return createHmac('sha256', appSecret).update(accessToken).digest('hex');
  } catch {
    return null;
  }
}

async function resolveFbPageToken(
  pageId: string,
  candidates: Array<{ label: string; token: string }>,
): Promise<{ token: string; via: string }> {
  const appSecret = (process.env.FB_APP_SECRET || '').trim();
  for (const c of candidates) {
    if (!c.token) continue;
    try {
      const url = new URL('https://graph.facebook.com/v21.0/me/accounts');
      url.searchParams.set('access_token', c.token);
      url.searchParams.set('fields', 'id,name,access_token');
      url.searchParams.set('limit', '100');
      const proof = await fbAppSecretProof(c.token, appSecret);
      if (proof) url.searchParams.set('appsecret_proof', proof);
      const res = await fetch(url.toString());
      const data = (await res.json().catch(() => ({}))) as {
        data?: Array<{ id?: string; access_token?: string }>;
        error?: { message?: string };
      };
      if (!res.ok) {
        console.error(`FB: me/accounts with ${c.label} failed: HTTP ${res.status} ${data.error?.message ?? ''}`);
        continue;
      }
      const pages = data.data ?? [];
      const match = pages.find((p) => String(p.id) === String(pageId));
      if (match?.access_token) {
        console.log(`FB: resolved Page token via me/accounts (${c.label})`);
        return { token: String(match.access_token), via: `me/accounts:${c.label}` };
      }
      console.error(`FB: ${c.label} valid but Page ${pageId} not in its ${pages.length} pages`);
    } catch (e) {
      console.error(`FB token exchange (${c.label}) failed:`, e instanceof Error ? e.message : e);
    }
  }
  const first = candidates.find((c) => c.token);
  if (first) {
    console.error(`FB: using ${first.label} directly as Page token`);
    return { token: first.token, via: `direct:${first.label}` };
  }
  return { token: '', via: 'none' };
}

async function fbPreflight(pageId: string, pageToken: string): Promise<boolean> {
  try {
    const url = new URL(`https://graph.facebook.com/v21.0/${pageId}`);
    url.searchParams.set('fields', 'id,name,category');
    url.searchParams.set('access_token', pageToken);
    const proof = await fbAppSecretProof(pageToken, (process.env.FB_APP_SECRET || '').trim());
    if (proof) url.searchParams.set('appsecret_proof', proof);
    const res = await fetch(url.toString());
    const data = (await res.json().catch(() => ({}))) as { id?: string; name?: string; category?: string };
    if (!res.ok || !data.id || !data.category) return false;
    console.log(`FB preflight OK: Page "${data.name ?? ''}" (${data.id})`);
    return true;
  } catch (e) {
    console.error('FB preflight error:', e instanceof Error ? e.message : e);
    return false;
  }
}

// Max intensity from MMI contour levels (same roman mapping the
// /remembering-debug page uses) — used when the payload has no intensity.
function intensityFromContours(cs: MmiContour[]): string {
  const maxV = cs.reduce((a, c) => Math.max(a, c.value || 0), 0);
  if (cs.length === 0 || maxV <= 0) return '';
  return ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'][Math.max(1, Math.min(12, Math.round(maxV)))] || '';
}

// ===== main =====

async function main(): Promise<void> {
  const outDir = process.env.OUT_DIR || '/tmp/terraguard-news-video';
  fs.mkdirSync(outDir, { recursive: true });
  const quake = JSON.parse(process.env.QUAKE_JSON || '{}') as NewsQuakeInput;
  if (!quake.location && quake.place) quake.location = quake.place;
  // Flatten dispatch `extra` enrichment (flat manual fields win when set).
  const ex = quake.extra ?? {};
  quake.intensity = quake.intensity || ex.intensity || '';
  quake.threat = quake.threat || quake.tsunamiThreat || ex.threat || (ex as { tsunamiThreat?: string }).tsunamiThreat || '';
  quake.tsunamiThreat = quake.tsunamiThreat || ex.tsunamiThreat || quake.threat;
  quake.usgsEventId = quake.usgsEventId || ex.usgsEventId;
  quake.finalReport = quake.finalReport || ex.finalReport || false;
  if (!quake.latitude || !quake.longitude) throw new Error('QUAKE_JSON missing latitude/longitude');

  // USGS overlay products: MMI contours (map lines + intensity fallback) and
  // DYFI response points (map dots). Both are optional and never fatal.
  const overlayQuery = {
    usgsEventId: quake.usgsEventId,
    datetime: quake.datetime,
    source: quake.source || 'usgs',
    latitude: quake.latitude,
    longitude: quake.longitude,
  };
  let contours: MmiContour[] = [];
  let dyfi: DyfiPoint[] = [];
  try {
    [contours, dyfi] = await Promise.all([
      fetchMmiContours(overlayQuery),
      fetchDyfiPoints(overlayQuery),
    ]);
  } catch (e) {
    console.error('USGS overlays fetch failed (non-fatal):', e instanceof Error ? e.message : e);
  }
  console.log(`mmi contours: ${contours.length}, dyfi points: ${dyfi.length}`);

  // Intensity for the script: payload first, then USGS MMI contours.
  if (!quake.intensity) quake.intensity = intensityFromContours(contours);

  // Felt rows (strongest first): prefer fresh DYFI rows so the panel lists
  // every available place, then dispatch rows, then PAGER cities as fallback.
  // Never fatal: [] simply drops the felt line and panel.
  let shakes = quake.shakes ?? ex.shakes ?? [];
  if (quake.usgsEventId) {
    try {
      let rows = extractShakeRows(await fetchDyfiShakeText(quake.usgsEventId), NEWS_MAX_FELT_ROWS);
      let via = 'dyfi';
      if (rows.length === 0 && shakes.length === 0) {
        rows = extractShakeRows(await fetchUsgsCityShakeText(quake.usgsEventId), NEWS_MAX_FELT_ROWS);
        via = 'pager';
      }
      if (rows.length > 0) {
        shakes = rows;
        console.log(`felt rows via ${via}: ${rows.length} (top ${rows[0].intensity} ${rows[0].area})`);
      }
    } catch (e) {
      console.error('felt rows fetch failed (non-fatal):', e instanceof Error ? e.message : e);
    }
  }
  quake.shakes = shakes;
  // The headline intensity (spoken line, losses) must never read lower than
  // the strongest felt report shown in the panel. ShakeMap contours can lag
  // behind DYFI reports, so take the higher of the two sources.
  quake.intensity = maxIntensityLabel(quake.intensity, ...(quake.shakes ?? []).map((r) => r.intensity));
  const meta: NewsMeta = {
    intensity: quake.intensity || '',
    threat: quake.threat || 'None',
    source: (quake as { source?: string }).source || 'usgs',
    shakes: quake.shakes,
  };
  const script = buildNewsScript(quake as PhivolcsEarthquake, meta);
  console.log('script:\n' + script.map((l) => `  ${l.start}-${l.end}s  ${l.text}`).join('\n'));

  // Tiles (direct Esri URLs — no CORS in node, no proxy needed).
  const urls = esriTileUrls(quake as PhivolcsEarthquake);
  const settled = await Promise.all(
    urls.map(async (u) => {
      try {
        return await loadImage(u);
      } catch (e) {
        console.error('tile failed:', u.slice(0, 80), e instanceof Error ? e.message : e);
        return null;
      }
    }),
  );
  const loaded = settled.filter(Boolean).length;
  console.log(`tiles: ${loaded}/${settled.length}`);
  if (loaded === 0) throw new Error('no map tiles loaded');

  const mosaic = createCanvas(COLS * TILE, ROWS * TILE);
  const mctx = mosaic.getContext('2d', { alpha: false } as unknown as Record<string, unknown>);
  mctx.fillStyle = '#0a0d12';
  mctx.fillRect(0, 0, mosaic.width, mosaic.height);
  settled.forEach((img, i) => {
    if (!img) return;
    const c = i % COLS;
    const r = Math.floor(i / COLS);
    mctx.drawImage(img, c * TILE, r * TILE, TILE, TILE);
  });
  const { epx, epy } = epicenterMosaicPx(quake as PhivolcsEarthquake);
  const view: MosaicView = {
    mosaic: mosaic as unknown as HTMLCanvasElement,
    exD: (W - COLS * TILE * MOSAIC_D) / 2 + epx * MOSAIC_D,
    eyD: (H - ROWS * TILE * MOSAIC_D) / 2 + epy * MOSAIC_D,
  };

  // ===== voiceover: synthesize first, rebuild the timeline from it =====
  // Audio-first sync: every line is TTS'd and measured, then the subtitle
  // windows AND the scene boundaries (zoom-out end, zoom-in start, card
  // cascade, felt panel, outro, total length) are re-derived from the real
  // durations via the scene tags. Voice and captions stay in lockstep at any
  // voice/rate. If TTS is unavailable the script's default timings are kept
  // and the video renders silent (subtitles carry the report).
  const timedScript: NewsScriptLine[] = script.map((l) => ({ ...l }));
  const voiceClips: Array<{ file: string; atMs: number }> = [];
  let tl = newsTimeline(timedScript);
  // Tracked outside the TTS block so the upload step can refuse to publish a
  // voice report that has no voice (e.g. Edge TTS blocked on the runner).
  let voiceOk: boolean;
  {
    const durs: number[] = [];
    let ttsOk = true;
    for (let i = 0; i < timedScript.length; i++) {
      const raw = path.join(outDir, `voice-${i}.mp3`);
      if (!(await ttsSynthesize(timedScript[i].text, raw))) {
        ttsOk = false;
        break;
      }
      const dur = await mediaDuration(raw);
      if (!dur || dur <= 0.1) {
        ttsOk = false;
        break;
      }
      durs.push(dur);
      voiceClips.push({ file: raw, atMs: 0 }); // start set after the walk
    }
    if (ttsOk) {
      let cursor = timedScript[0].start;
      for (let i = 0; i < timedScript.length; i++) {
        const start = Math.max(timedScript[i].start, cursor);
        timedScript[i].start = Math.round(start * 100) / 100;
        timedScript[i].end = Math.round((start + durs[i]) * 100) / 100;
        voiceClips[i].atMs = Math.round(start * 1000);
        cursor = start + durs[i] + 0.3; // small breath between lines
        console.log(`voice ${i}: ${durs[i].toFixed(2)}s @ ${timedScript[i].start}s`);
      }
      const last = timedScript[timedScript.length - 1];
      tl = {
        ...newsTimeline(timedScript),
        dur: Math.round(Math.max(NEWS_DUR, last.end + 1.8) * 10) / 10,
      };
      console.log('timing:', JSON.stringify(tl));
    } else {
      console.error('TTS unavailable — rendering silent video (fixed 36s timing).');
      voiceClips.length = 0;
    }
    voiceOk = ttsOk && voiceClips.length === timedScript.length;
  }

  // ===== frames =====
  // 30fps is plenty for slow map moves and keeps the CI render ~half the
  // time of the shared 60fps constant (the drawing, not the PNG encode, is
  // the bottleneck). Animation is time-based, so nothing else changes.
  const outFps = Math.max(15, Math.min(60, parseInt(process.env.NEWS_FPS || '30', 10) || 30));
  const total = Math.round(tl.dur * outFps);
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d', { alpha: false } as unknown as Record<string, unknown>);
  for (let i = 0; i < total; i++) {
    const tt = i / outFps;
    drawNewsFrame(ctx as unknown as CanvasRenderingContext2D, view, quake as PhivolcsEarthquake, meta, timedScript, tt, contours, dyfi);
    fs.writeFileSync(path.join(outDir, `frame${String(i).padStart(4, '0')}.png`), canvas.toBuffer('image/png'));
    if (i % 240 === 0) console.log(`frame ${i}/${total}`);
  }

  // ===== encode (frames + delayed voice clips + background music) =====
  // Background music: looped/trimmed to the report length and mixed quietly
  // under the voice. The music never sets the video length — the frame
  // count and tl.dur do; the WAV is conformed to the report instead.
  const musicPath = path.join(process.cwd(), 'public', 'sounds', 'news-bg-music.mp3');
  const hasMusic = fs.existsSync(musicPath);
  if (!hasMusic) console.warn(`background music not found at ${musicPath} — rendering without it`);
  const musicVol = Math.max(0, Math.min(1, parseFloat(process.env.NEWS_MUSIC_VOL ?? '0.18') || 0.18));
  const dur = tl.dur.toFixed(2);
  const fadeOutStart = Math.max(0, tl.dur - 2).toFixed(2);
  const musicIdx = 1 + voiceClips.length;

  const mp4 = path.join(outDir, 'out.mp4');
  const ffmpegArgs = ['-y', '-framerate', String(outFps), '-i', path.join(outDir, 'frame%04d.png')];
  for (const c of voiceClips) ffmpegArgs.push('-i', c.file);
  if (hasMusic) ffmpegArgs.push('-i', musicPath);

  const parts: string[] = [];
  voiceClips.forEach((c, i) => parts.push(`[${i + 1}:a]adelay=delays=${c.atMs}:all=1[a${i}]`));
  if (voiceClips.length > 0) {
    parts.push(voiceClips.map((_, i) => `[a${i}]`).join('') +
      `amix=inputs=${voiceClips.length}:duration=longest:dropout_transition=0:normalize=0[avoice]`);
  }
  if (hasMusic) {
    parts.push(`[${musicIdx}:a]aloop=loop=-1,atrim=0:${dur},asetpts=PTS-STARTPTS,volume=${musicVol},afade=t=in:st=0:d=0.8,afade=t=out:st=${fadeOutStart}:d=2[mus]`);
  }
  let audioMap: string | null = null;
  if (voiceClips.length > 0 && hasMusic) {
    parts.push('[avoice][mus]amix=inputs=2:normalize=0:duration=longest[aout]');
    audioMap = '[aout]';
  } else if (voiceClips.length > 0) {
    audioMap = '[avoice]';
  } else if (hasMusic) {
    audioMap = '[mus]';
  }
  if (audioMap) {
    ffmpegArgs.push('-filter_complex', parts.join(';'), '-map', '0:v', '-map', audioMap, '-c:a', 'aac', '-b:a', '160k');
  }
  ffmpegArgs.push(
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', String(outFps),
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'pc',
    '-crf', '20', '-t', String(tl.dur), mp4,
  );
  await execFileAsync('ffmpeg', ffmpegArgs, { timeout: 10 * 60 * 1000 });
  console.log('mp4:', mp4, fs.statSync(mp4).size, 'bytes');

  // Debug artifact: payload, meta, script, voice timings.
  fs.writeFileSync(path.join(outDir, 'news.json'), JSON.stringify({ quake, meta, script, timedScript, tl, voiceClips }, null, 2));

  // ===== optional Facebook upload (non-fatal, same token chain) =====
  const pageId = (process.env.FB_PAGE_ID || '').trim();
  const uploadToken = (process.env.FB_UPLOAD_TOKEN || '').trim();
  const userToken = (process.env.FB_USER_ACCESS_TOKEN || '').trim();
  if (!pageId || (!uploadToken && !userToken)) {
    console.log('FB upload skipped (FB_PAGE_ID / FB_UPLOAD_TOKEN not set)');
    return;
  }
  // A silent "news report" would be a bad post, so never publish without the
  // voiceover. The MP4 still exists (and the workflow keeps it as an artifact)
  // for inspection; set NEWS_ALLOW_SILENT=true to override deliberately.
  if (!voiceOk && (process.env.NEWS_ALLOW_SILENT || '').trim().toLowerCase() !== 'true') {
    console.error('FB upload skipped: no voiceover (Edge TTS failed). Set NEWS_ALLOW_SILENT=true to post silent.');
    return;
  }
  try {
    const { token: exchanged, via } = await resolveFbPageToken(pageId, [
      { label: 'FB_UPLOAD_TOKEN', token: uploadToken },
      { label: 'FB_USER_ACCESS_TOKEN', token: userToken },
    ]);
    const options: Array<{ token: string; via: string }> = [];
    const tried = new Set<string>();
    for (const o of [
      { token: exchanged, via },
      { token: uploadToken, via: 'direct:FB_UPLOAD_TOKEN' },
      { token: userToken, via: 'direct:FB_USER_ACCESS_TOKEN' },
    ]) {
      if (o.token && !tried.has(o.token)) {
        tried.add(o.token);
        options.push(o);
      }
    }
    let resolved = '';
    let resolvedVia = '';
    for (const o of options) {
      if (await fbPreflight(pageId, o.token)) {
        resolved = o.token;
        resolvedVia = o.via;
        break;
      }
    }
    if (!resolved) {
      console.error('FB upload skipped (non-fatal): no token passed preflight');
      return;
    }
    console.log(`FB: uploading with token via ${resolvedVia}`);
    const proof = await fbAppSecretProof(resolved, (process.env.FB_APP_SECRET || '').trim());
    const form = new FormData();
    form.append('access_token', resolved);
    if (proof) form.append('appsecret_proof', proof);
    const caption = process.env.NEWS_DESCRIPTION || quake.description || buildNewsCaption(quake, meta);
    form.append('description', caption);
    form.append('source', new Blob([fs.readFileSync(mp4)], { type: 'video/mp4' }), 'news-report.mp4');
    const hosts = ['https://graph-video.facebook.com/v21.0', 'https://graph.facebook.com/v21.0'];
    for (const host of hosts) {
      const res = await fetch(`${host}/${pageId}/videos`, { method: 'POST', body: form });
      const data = (await res.json().catch(() => ({}))) as { id?: string; error?: { message?: string; code?: number } };
      if (res.ok && data.id) {
        console.log('FB video id:', data.id);
        return;
      }
      console.error(`FB upload via ${host} failed (non-fatal): ${data.error?.message ?? res.status} code=${data.error?.code}`);
    }
    console.error('FB upload failed on all hosts (non-fatal)');
  } catch (e) {
    console.error('FB upload failed (non-fatal):', e instanceof Error ? e.message : e);
  }
}

const isMain = (() => {
  try {
    return import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
  } catch {
    return false;
  }
})();

if (isMain) {
  main().catch((e) => {
    console.error('FATAL:', e instanceof Error ? e.stack || e.message : e);
    process.exit(1);
  });
}
