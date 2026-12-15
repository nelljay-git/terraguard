/* eslint-disable react-refresh/only-export-components --
   Pure render pieces (buildNewsScript/newsTimeline/drawNewsFrame/NEWS_DUR)
   are intentionally shared with the headless renderer and /news-video-debug,
   mirroring VideoReport.tsx. The default export below is still the only
   component. */
// News-style earthquake report: a TV-reporter treatment of the same quake
// data. Previewed at /news-video-debug, rendered headlessly for the
// Facebook-only auto post (scripts/news-video-entry.ts), and opened in the
// app via the admin-only "News report" modal below (Details page). The
// existing quake-video pipeline (VideoReport.tsx + video-entry.ts) is
// untouched.
import { useEffect, useMemo, useRef, useState } from 'react';
import { X, Download, Clapperboard, Pause, Play, RotateCcw, Volume2, VolumeX, Newspaper } from 'lucide-react';
import type { PhivolcsEarthquake } from '../api/phivolcs';
import { fetchDyfiPoints, fetchMmiContours, type DyfiPoint, type MmiContour } from '../lib/dyfi';
import {
  W, H, COLS, ROWS, TILE, MOSAIC_D,
  countryOf, severityWord, hasTsunamiThreat, threatColor, shakeChipColor,
  esriTileUrls, epicenterMosaicPx, latLngToDisplayPx,
  type MosaicView,
} from './VideoReport';
import { estimateAffectedRadiusKm, estimateDamage, isKnownIntensity, maxIntensityLabel, type ShakeRow } from '../lib/videoMeta';
import './VideoReport.css';

// News-style earthquake report: a TV-reporter treatment of the same quake
// data. Portrait canvas (36s minimum, grows with the voiced script) with a
// scripted voiceover, a map that zooms out to region context then slowly
// pushes in on a pulsing epicenter, news bugs (LIVE / BREAKING), info cards
// and a top felt-intensity panel. Reuses the exact tile mosaic from
// VideoReport.tsx.
//
// Scenes follow the script: BREAKING intro -> date/time over the wide map ->
// slow zoom-in + pulse focus -> info cards -> top felt intensities (when
// available) -> outro.
export const NEWS_DUR = 36; // minimum length (the felt line can extend it)
// Maximum felt rows the news video collects/renders. The felt panel fits this
// many rows by shrinking row height; any extra rows show as "+N more".
export const NEWS_MAX_FELT_ROWS = 12;

// Scenes are tagged on the script lines so the visual timeline follows the
// voiceover automatically: the headless renderer re-times the lines from the
// measured TTS audio, and the zoom, cards, felt panel and outro all shift
// with them.
export type NewsScene = 'breaking' | 'datetime' | 'focus' | 'status' | 'felt' | 'outro';

export interface NewsMeta {
  intensity: string;
  threat: string;
  source: string;
  // Top felt reports (strongest first) — spoken as their own line and shown
  // in the animated list panel when present.
  shakes?: Array<{ area: string; intensity: string }>;
}

export interface NewsScriptLine {
  start: number;
  end: number;
  text: string;
  scene: NewsScene;
}

// Visual timeline derived from the script windows. Scene starts sit 0.4s
// before their line starts so the picture is ready when the voice lands.
export interface NewsTimeline {
  s2: number;
  s3: number;
  s4: number;
  s5: number;
  feltStart: number;
  feltEnd: number;
  dur: number;
}

export function newsTimeline(script: NewsScriptLine[]): NewsTimeline {
  const at = (scene: NewsScene) => script.find((l) => l.scene === scene);
  const dt = at('datetime');
  const focus = at('focus');
  const status = at('status');
  const felt = at('felt');
  const outro = at('outro');
  const lastEnd = script.reduce((m, l) => Math.max(m, l.end), 0);
  return {
    s2: (dt?.start ?? 6) - 0.4,
    s3: (focus?.start ?? 13) - 0.4,
    s4: (status?.start ?? 21) - 0.4,
    s5: (outro?.start ?? 28) - 0.4,
    feltStart: felt ? felt.start : -1,
    feltEnd: felt ? felt.end : -1,
    dur: Math.max(NEWS_DUR, lastEnd + 0.8),
  };
}

// "Shaking was felt strongest in X at intensity VI, then Y at V ..."
// The spoken form uses the place before the first comma ("City, Province"
// -> "City") so the sentence stays brisk; the on-screen panel still shows
// the full area label. Parenthetical population figures are dropped too.
function spokeArea(area: string): string {
  const clean = area.replace(/\s*\([^)]*\)\s*/g, ' ').trim();
  const head = clean.split(',')[0].trim();
  return head.length >= 4 ? head : clean;
}

function feltSentence(rows: Array<{ area: string; intensity: string }>): string {
  const r = rows.slice(0, 3);
  if (r.length === 0) return '';
  const parts = r.map((x) => `${spokeArea(x.area)} at intensity ${x.intensity}`);
  const joined = parts.length === 1
    ? parts[0]
    : parts.length === 2
      ? `${parts[0]}, then ${parts[1]}`
      : `${parts[0]}, then ${parts[1]}, and ${parts[2]}`;
  return `Shaking was felt strongest in ${joined}.`;
}

// Panel label: DYFI rows carry "(N responses)" from lib/dyfi — useful in the
// existing SHAKE REPORT but noise here, so drop just that suffix (population
// parentheticals from PAGER stay).
function panelArea(area: string): string {
  return area.replace(/\s*\(\d[\d,]*\s+responses?\)\s*$/i, '').trim();
}

// Local-time formatting for the news render. USGS/EMSC ship UTC
// ("12 December 2026 - 01:20:31 UTC"); the audience is Philippine, so those
// are converted to Asia/Manila wall-clock. PHIVOLCS ships Philippine
// wall-clock already ("12 December 2026 - 01:20 PM") — passed through with
// only the clock normalized (seconds dropped, 24h -> 12h). Unrecognized
// input passes through untouched. No zone labels anywhere.
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function formatLocalDateTime(datetime?: string): { date: string; time: string } {
  const raw = (datetime ?? '').trim();
  if (!raw) return { date: '', time: '' };
  const [dateRaw = '', timeRaw = ''] = raw.split(' - ');
  const date = dateRaw.trim();
  const time = timeRaw.trim();
  const um = date.match(/^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/);
  const ut = time.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*UTC$/i);
  if (um && ut) {
    const monthIdx = MONTHS_LONG.findIndex((m) => m.toLowerCase() === um[2].toLowerCase());
    const d = new Date(Date.UTC(parseInt(um[3], 10), monthIdx, parseInt(um[1], 10), parseInt(ut[1], 10), parseInt(ut[2], 10)));
    if (monthIdx >= 0 && !isNaN(d.getTime())) {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Manila',
        day: 'numeric', month: 'long', year: 'numeric',
        hour: 'numeric', minute: '2-digit', hour12: true,
      }).formatToParts(d);
      const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
      return {
        date: `${get('day')} ${get('month')} ${get('year')}`,
        time: `${get('hour')}:${get('minute')} ${(get('dayPeriod') || '').toUpperCase()}`,
      };
    }
  }
  // PHIVOLCS / already-local: normalize the clock only.
  const m = time.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?$/i);
  let outTime = time;
  if (m) {
    let h = parseInt(m[1], 10);
    if (!isNaN(h)) {
      const suffix = (m[3] || '').toUpperCase();
      const ampm = suffix || (h < 12 ? 'AM' : 'PM');
      h = h % 12 || 12;
      outTime = `${String(h).padStart(2, '0')}:${m[2]} ${ampm}`;
    }
  }
  return { date, time: outTime };
}

// Damage figures use "$" for USD estimates; PHIVOLCS audiences read pesos.
export function pesoLosses(losses: string, source?: string): string {
  return (source ?? '').toLowerCase() === 'phivolcs' ? losses.replace(/\$/g, '₱') : losses;
}

// The reporter voiceover — doubles as the subtitle track. In the real
// pipeline each line is TTS'd first and these timings are re-derived from
// the audio durations (audio-first sync). Conditional lines mirror the
// caption builders in scripts/video-entry.ts: no intensity -> "still being
// gathered"; conservative damage tiers only; tsunami phrasing follows
// hasTsunamiThreat(). The top-3 felt line is inserted only when real felt
// reports exist.
export function buildNewsScript(eq: PhivolcsEarthquake, meta?: Partial<NewsMeta>): NewsScriptLine[] {
  const mag = String(eq.magnitude ?? '?');
  const place = (eq.location || 'an unspecified location').trim();
  const agency = ({ emsc: 'EMSC', usgs: 'USGS', phivolcs: 'PHIVOLCS' } as Record<string, string>)[meta?.source ?? ''] || 'USGS';
  const { date, time } = formatLocalDateTime(eq.datetime);
  const depthNum = parseFloat(eq.depth ?? '');
  const depth = isNaN(depthNum) ? 'an unconfirmed depth' : `${depthNum} kilometers`;
  const radius = estimateAffectedRadiusKm(mag);
  const intensity = (meta?.intensity ?? '').trim();
  const knownInt = isKnownIntensity(intensity);
  const dmg = knownInt ? estimateDamage(mag, intensity) : null;
  const threatReal = hasTsunamiThreat((meta?.threat ?? '').trim());

  const l4: string[] = [threatReal
    ? 'A tsunami threat is under evaluation — coastal residents should stay alert.'
    : 'Tsunami threat: none.'];
  if (dmg) l4.push(`Early estimates point to ${pesoLosses(dmg.losses, meta?.source)} in possible losses.`);

  const shakes = (meta?.shakes ?? []).filter((r) => r.area && r.intensity).slice(0, 3);
  const feltText = feltSentence(shakes);

  const lines: NewsScriptLine[] = [
    { start: 0.6, end: 6.0, text: `We interrupt with breaking news — a magnitude ${mag} earthquake has struck near ${place}.`, scene: 'breaking' },
    { start: 6.4, end: 13.0, text: `The quake struck at ${time || 'an unconfirmed hour'} on ${date || 'a pending date'}, at a depth of ${depth}.`, scene: 'datetime' },
    { start: 13.4, end: 21.0, text: knownInt
      ? `According to ${agency}, shaking reached intensity ${intensity}, with possible effects up to ${radius} from the epicenter.`
      : `According to ${agency}, shaking reports are still being gathered from the region.`, scene: 'focus' },
    { start: 21.4, end: 28.0, text: l4.join(' '), scene: 'status' },
  ];
  if (feltText) {
    lines.push({ start: 28.4, end: 33.9, text: feltText, scene: 'felt' });
    lines.push({ start: 34.3, end: 41.1, text: 'Full details are in the link below. This has been your Terra Guard earthquake report.', scene: 'outro' });
  } else {
    lines.push({ start: 28.4, end: 35.2, text: 'Full details are in the link below. This has been your Terra Guard earthquake report.', scene: 'outro' });
  }
  return lines;
}

// Camera: gentle zoom-out to region context (0 -> s3), then a slow
// ease-in push toward the epicenter for the rest of the report. Bounds are
// inside the mosaic's 1.3x headroom (min safe scale ~0.77).
function easeInOut(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function zoomAt(t: number, tl: NewsTimeline): number {
  const keys: Array<[number, number]> = [
    [0, 1.02], [tl.s2, 0.92], [tl.s3, 0.82], [tl.s4, 1.55], [tl.s5, 2.05], [tl.dur, 2.18],
  ];
  if (t <= 0) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    const [t1, s1] = keys[i];
    if (t <= t1) {
      const [t0, s0] = keys[i - 1];
      return s0 + (s1 - s0) * easeInOut((t - t0) / (t1 - t0));
    }
  }
  return keys[keys.length - 1][1];
}

function rr(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const k = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + k, y);
  ctx.arcTo(x + w, y, x + w, y + h, k);
  ctx.arcTo(x + w, y + h, x, y + h, k);
  ctx.arcTo(x, y + h, x, y, k);
  ctx.arcTo(x, y, x + w, y, k);
  ctx.closePath();
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxW: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(next).width > maxW && cur) {
      lines.push(cur);
      cur = w;
    } else {
      cur = next;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

function fmtCoord(v: string, pos: string, neg: string): string {
  const n = parseFloat(v);
  if (isNaN(n)) return '—';
  return `${Math.abs(n).toFixed(2)}°${n >= 0 ? pos : neg}`;
}

function mmiDotColor(cdi: number | null): string {
  if (cdi == null) return '#94a3b8';
  const v = Math.round(cdi);
  if (v <= 2) return '#16a34a';
  if (v <= 4) return '#ca8a04';
  if (v <= 6) return '#ea580c';
  return '#dc2626';
}

export function drawNewsFrame(
  ctx: CanvasRenderingContext2D,
  view: MosaicView | null,
  eq: PhivolcsEarthquake,
  meta: NewsMeta,
  script: NewsScriptLine[],
  t: number,
  contours: MmiContour[] = [],
  dyfi: DyfiPoint[] = [],
) {
  const tl = newsTimeline(script);
  ctx.save();
  ctx.fillStyle = '#05070c';
  ctx.fillRect(0, 0, W, H);

  // ===== map (zoom about the epicenter) =====
  const exD = view ? view.exD : W / 2;
  const eyD = view ? view.eyD : H / 2;
  if (view) {
    const s = zoomAt(t, tl);
    ctx.save();
    ctx.translate(exD, eyD);
    ctx.scale(s, s);
    ctx.translate(-exD, -eyD);
    ctx.drawImage(view.mosaic, (W - COLS * TILE * MOSAIC_D) / 2, (H - ROWS * TILE * MOSAIC_D) / 2, COLS * TILE * MOSAIC_D, ROWS * TILE * MOSAIC_D);
    ctx.restore();
  }

  // News-studio grade: cool tint + vignette, so UI text always reads.
  ctx.fillStyle = 'rgba(6, 10, 20, 0.38)';
  ctx.fillRect(0, 0, W, H);
  const vig = ctx.createRadialGradient(W / 2, H * 0.45, H * 0.3, W / 2, H * 0.45, H * 0.78);
  vig.addColorStop(0, 'rgba(0,0,0,0)');
  vig.addColorStop(1, 'rgba(0,0,0,0.5)');
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, W, H);
  const topGrad = ctx.createLinearGradient(0, 0, 0, 220);
  topGrad.addColorStop(0, 'rgba(0,0,0,0.5)');
  topGrad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = topGrad;
  ctx.fillRect(0, 0, W, 220);
  const botGrad = ctx.createLinearGradient(0, H - 380, 0, H);
  botGrad.addColorStop(0, 'rgba(0,0,0,0)');
  botGrad.addColorStop(1, 'rgba(0,0,0,0.6)');
  ctx.fillStyle = botGrad;
  ctx.fillRect(0, H - 380, W, 380);

  // ===== USGS overlays: MMI contours (intensity line) + DYFI station dots =====
  const focusLine = script.find((l) => l.scene === 'focus');
  const feltLine = script.find((l) => l.scene === 'felt');
  const contourA = focusLine
    ? clamp01((t - (focusLine.start - 0.35)) / 0.8) * (1 - clamp01((t - (focusLine.end + 0.25)) / 0.8))
    : 0;
  if (view && contours.length > 0 && contourA > 0) {
    const s = zoomAt(t, tl);
    ctx.save();
    ctx.translate(exD, eyD);
    ctx.scale(s, s);
    ctx.translate(-exD, -eyD);
    ctx.globalAlpha = contourA;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const c of contours) {
      for (const line of c.coords) {
        if (!Array.isArray(line) || line.length < 2) continue;
        ctx.beginPath();
        line.forEach((pt, i) => {
          if (!Array.isArray(pt) || pt.length < 2) return;
          const { x, y } = latLngToDisplayPx(eq, pt[1], pt[0]);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        // Dark underlay keeps the contour readable over bright satellite tiles.
        ctx.strokeStyle = 'rgba(5, 7, 12, 0.55)';
        ctx.lineWidth = 6.5 / s;
        ctx.stroke();
        ctx.strokeStyle = c.color || '#ffffff';
        ctx.lineWidth = 3 / s;
        ctx.stroke();
      }
    }
    ctx.restore();
  }
  // All DYFI responses that fall on the map, shown from the intensity line
  // through the felt line (then faded out). Uncolored responses are dimmer.
  const stationStart = focusLine ? focusLine.start - 0.35 : tl.s3;
  const stationEnd = feltLine ? feltLine.end + 0.25 : (focusLine ? focusLine.end + 0.25 : tl.s4 + 0.5);
  const stationA = clamp01((t - stationStart) / 0.7) * (1 - clamp01((t - stationEnd) / 0.6));
  if (view && dyfi.length > 0 && stationA > 0) {
    const s = zoomAt(t, tl);
    const groups = new Map<string, Array<{ x: number; y: number; dim: boolean }>>();
    for (const pt of dyfi) {
      const { x, y } = latLngToDisplayPx(eq, pt.lat, pt.lng);
      const color = mmiDotColor(pt.cdi);
      const list = groups.get(color) ?? [];
      list.push({ x, y, dim: pt.cdi == null });
      groups.set(color, list);
    }
    ctx.save();
    ctx.translate(exD, eyD);
    ctx.scale(s, s);
    ctx.translate(-exD, -eyD);
    ctx.globalAlpha = stationA;
    const dotR = 3.6 / s;
    for (const [color, pts] of groups) {
      for (const dim of [false, true]) {
        const list = pts.filter((p) => p.dim === dim);
        if (list.length === 0) continue;
        ctx.globalAlpha = stationA * (dim ? 0.45 : 0.95);
        ctx.fillStyle = color;
        ctx.strokeStyle = 'rgba(5, 7, 12, 0.75)';
        ctx.lineWidth = 1.3 / s;
        for (const p of list) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, dotR, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }
    }
    ctx.restore();
  }

  // ===== epicenter: targeting hairlines + pulsing signal rings =====
  const targetP = clamp01((t - (tl.s3 - 1)) / 2); // fades in as the zoom-in begins
  if (targetP > 0 && view) {
    ctx.save();
    ctx.globalAlpha = targetP * 0.55;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 10]);
    ctx.beginPath();
    ctx.moveTo(0, eyD); ctx.lineTo(W, eyD);
    ctx.moveTo(exD, 0); ctx.lineTo(exD, H);
    ctx.stroke();
    // Felt-radius ring (heuristic — labelled as approximate, like the app).
    const radius = estimateAffectedRadiusKm(eq.magnitude);
    ctx.setLineDash([14, 10]);
    ctx.beginPath();
    ctx.arc(exD, eyD, 170, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    if (radius) {
      ctx.font = 'bold 22px Arial, sans-serif';
      const label = `FELT RADIUS ~${radius.replace('~', '')}`;
      const tw = ctx.measureText(label).width;
      rr(ctx, exD - tw / 2 - 12, eyD - 170 - 34, tw + 24, 30, 8);
      ctx.fillStyle = 'rgba(5,7,12,0.72)';
      ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, exD, eyD - 170 - 19);
      ctx.textAlign = 'left';
    }
    ctx.restore();
  }
  // Continuous signal pulse: 3 staggered rings, stronger during the push-in.
  const baseAlpha = t < tl.s3 ? 0.35 : 0.7;
  for (const off of [0, 0.63, 1.26]) {
    const p = ((t + off) % 1.9) / 1.9;
    ctx.save();
    ctx.globalAlpha = baseAlpha * Math.pow(1 - p, 1.2);
    ctx.strokeStyle = '#ff5a5a';
    ctx.lineWidth = 4.5;
    ctx.beginPath();
    ctx.arc(exD, eyD, 24 + 130 * p, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
  ctx.save();
  const coreR = 13 * (1 + 0.06 * Math.sin(t * 4.2));
  ctx.shadowColor = '#ff2d2d';
  ctx.shadowBlur = 26;
  ctx.fillStyle = '#ff4d4d';
  ctx.beginPath();
  ctx.arc(exD, eyD, coreR, 0, Math.PI * 2);
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(exD, eyD, 6.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // ===== top news bug (persistent) =====
  ctx.fillStyle = 'rgba(6, 9, 15, 0.88)';
  ctx.fillRect(0, 0, W, 88);
  ctx.fillStyle = 'rgba(255,255,255,0.1)';
  ctx.fillRect(0, 88, W, 2);
  ctx.fillStyle = '#d61f2b';
  rr(ctx, 44, 22, 44, 44, 8);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 24px Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('TG', 66, 45);
  ctx.textAlign = 'left';
  ctx.font = 'bold 30px Arial, sans-serif';
  ctx.fillText('TERRA GUARD NEWS', 104, 45);
  // LIVE pill with blinking dot.
  ctx.fillStyle = '#d61f2b';
  rr(ctx, W - 44 - 118, 26, 118, 40, 20);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(W - 44 - 118 + 22, 46, 6, 0, Math.PI * 2);
  ctx.globalAlpha = 0.55 + 0.45 * Math.sin(t * 3.4);
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.font = 'bold 24px Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('LIVE', W - 44 - 118 + 70, 47);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';

  // ===== BREAKING strap (intro only) =====
  const strapIn = clamp01((t - 0.35) / 0.4);
  const strapOut = 1 - clamp01((t - tl.s2) / 0.5);
  const strapA = strapIn * strapOut;
  if (strapA > 0) {
    ctx.save();
    ctx.globalAlpha = strapA;
    const sub = `M${eq.magnitude} EARTHQUAKE${countryOf(eq.location) ? ` — ${countryOf(eq.location).toUpperCase()}` : ''}`;
    ctx.font = 'bold 26px Arial, sans-serif';
    const subW = ctx.measureText(sub).width;
    ctx.font = 'bold 36px Arial, sans-serif';
    const headW = ctx.measureText('BREAKING NEWS').width;
    const bw = Math.max(headW, subW) + 72;
    const bx = (W - bw) / 2;
    const by = 132 - 40 * (1 - strapIn) - 20 * (1 - strapOut);
    ctx.fillStyle = '#d61f2b';
    rr(ctx, bx, by, bw, 92, 12);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.fillText('BREAKING NEWS', W / 2, by + 40);
    ctx.font = 'bold 26px Arial, sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.fillText(sub, W / 2, by + 74);
    ctx.textAlign = 'left';
    ctx.restore();
  }

  // ===== magnitude badge (persistent from 0.9s) =====
  const badgeA = clamp01((t - 0.9) / 0.5);
  if (badgeA > 0) {
    ctx.save();
    ctx.globalAlpha = badgeA;
    const bx = 48 - 40 * (1 - badgeA);
    const [sev, sevColor] = severityWord(eq.magnitude);
    ctx.font = 'bold 72px Arial, sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.shadowColor = 'rgba(0,0,0,0.7)';
    ctx.shadowBlur = 12;
    ctx.fillText(`M ${eq.magnitude}`, bx, 300);
    ctx.shadowBlur = 0;
    ctx.fillStyle = '#d61f2b';
    ctx.fillRect(bx, 318, 170, 6);
    ctx.fillStyle = sevColor;
    rr(ctx, bx, 340, 34 + sev.length * 16, 40, 8);
    ctx.fill();
    ctx.fillStyle = '#05070c';
    ctx.font = 'bold 24px Arial, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillText(sev.toUpperCase(), bx + 17, 361);
    ctx.textBaseline = 'alphabetic';
    // Location, wrapped under the badge.
    ctx.font = 'bold 24px Arial, sans-serif';
    const locLines = wrapText(ctx, eq.location, 560).slice(0, 2);
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    locLines.forEach((l, i) => ctx.fillText(l, bx, 415 + i * 32));
    ctx.restore();
  }

  // ===== info cards (S4, staggered slide-in from the right) =====
  const cards: Array<{ label: string; value: string; color: string }> = [];
  const depthNum = parseFloat(eq.depth ?? '');
  if (!isNaN(depthNum)) cards.push({ label: 'DEPTH', value: `${depthNum.toFixed(0)} KM`, color: '#60a5fa' });
  cards.push({ label: 'COORDINATES', value: `${fmtCoord(eq.latitude, 'N', 'S')}  ${fmtCoord(eq.longitude, 'E', 'W')}`, color: '#9ca3af' });
  const threatLabel = (meta.threat || 'None').trim();
  cards.push({ label: 'TSUNAMI THREAT', value: threatLabel.toUpperCase(), color: threatColor(threatLabel) });
  const dmg = isKnownIntensity(meta.intensity) ? estimateDamage(eq.magnitude, meta.intensity) : null;
  if (dmg) cards.push({ label: 'EST. LOSSES', value: pesoLosses(dmg.losses, meta.source), color: '#f59e0b' });
  cards.forEach((c, i) => {
    const start = tl.s4 + 0.25 * i;
    const p = easeOutCubic(clamp01((t - start) / 0.5));
    if (p <= 0) return;
    ctx.save();
    ctx.globalAlpha = p;
    const cw = 340;
    const ch = 86;
    const cx = W - 48 - cw + 60 * (1 - p);
    const cy = 170 + i * (ch + 14);
    ctx.fillStyle = 'rgba(8,10,16,0.85)';
    rr(ctx, cx, cy, cw, ch, 14);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    rr(ctx, cx, cy, cw, ch, 14);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.stroke();
    ctx.fillStyle = c.color;
    ctx.fillRect(cx, cy + 12, 5, ch - 24);
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.font = 'bold 19px Arial, sans-serif';
    ctx.fillText(c.label, cx + 24, cy + 30);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 28px Arial, sans-serif';
    ctx.fillText(c.value, cx + 24, cy + 64);
    ctx.restore();
  });

  // ===== felt intensities panel (list, timed to its script line) =====
  // Shown only when the agency published place-specific felt reports. The
  // panel lists the top three rows, matching the spoken line.
  const allShakes = (meta.shakes ?? []).filter((r) => r.area && r.intensity);
  const shakes = allShakes.slice(0, 3);
  if (shakes.length > 0 && tl.feltStart >= 0) {
    const panelA = clamp01((t - (tl.feltStart - 0.3)) / 0.4) * (1 - clamp01((t - (tl.feltEnd + 0.2)) / 0.5));
    if (panelA > 0) {
      const rank: Record<string, number> = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8, IX: 9, X: 10, XI: 11, XII: 12 };
      const n = shakes.length;
      const pw = 400;
      const headH = 64;
      const rowH = 94;
      const ph = headH + n * rowH + 10;
      const px = W - 48 - pw;
      const py = Math.min(170 + 4 * (86 + 14) + 26, H - 260 - ph);
      const fs = rowH >= 80 ? 20 : rowH >= 64 ? 18 : rowH >= 52 ? 16 : 14;
      const lineH = Math.round(fs * 1.12);
      const maxNameLines = rowH >= 56 ? 2 : 1;
      const chipH = Math.min(rowH - 10, rowH >= 78 ? 44 : rowH >= 60 ? 36 : 28);
      const chipW = chipH >= 38 ? 62 : chipH >= 32 ? 52 : 44;
      const barH = rowH >= 64 ? 8 : 5;
      const barGap = rowH >= 64 ? 7 : 4;
      const cascade = n > 1 ? Math.min(0.22, 1.8 / (n - 1)) : 0;
      ctx.save();
      ctx.globalAlpha = panelA;
      ctx.fillStyle = 'rgba(8,10,16,0.88)';
      rr(ctx, px, py, pw, ph, 16);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.14)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.fillStyle = '#d61f2b';
      rr(ctx, px, py, 8, ph, 4);
      ctx.fill();
      ctx.save();
      ctx.beginPath();
      rr(ctx, px, py, pw, ph, 16);
      ctx.clip();
      ctx.fillStyle = 'rgba(255,255,255,0.6)';
      ctx.font = 'bold 20px Arial, sans-serif';
      ctx.fillText('TOP FELT INTENSITIES', px + 26, py + (headH <= 50 ? 33 : 38));
      ctx.textAlign = 'right';
      ctx.fillStyle = 'rgba(255,255,255,0.45)';
      ctx.font = 'bold 16px Arial, sans-serif';
      ctx.fillText(`TOP ${n}`, px + pw - 20, py + 37);
      ctx.textAlign = 'left';
      shakes.forEach((r, i) => {
        const rp = easeOutCubic(clamp01((t - (tl.feltStart + 0.15 + cascade * i)) / 0.45));
        if (rp <= 0) return;
        const ry = py + headH + i * rowH;
        ctx.save();
        ctx.globalAlpha = panelA * rp;
        ctx.translate(-40 * (1 - rp), 0);
        // Intensity chip, vertically centered in the row.
        const color = shakeChipColor(r.intensity);
        const chipY = ry + (rowH - chipH) / 2;
        ctx.fillStyle = color;
        rr(ctx, px + 24, chipY, chipW, chipH, 8);
        ctx.fill();
        ctx.fillStyle = '#05070c';
        ctx.font = `bold ${Math.round(chipH * 0.5)}px Arial, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(r.intensity.toUpperCase(), px + 24 + chipW / 2, chipY + chipH / 2);
        ctx.textAlign = 'left';
        // Place name (up to 2 lines when the row is tall enough).
        ctx.fillStyle = '#ffffff';
        ctx.font = `bold ${fs}px Arial, sans-serif`;
        const nameLines = wrapText(ctx, panelArea(r.area), pw - 128).slice(0, maxNameLines);
        const contentH = nameLines.length * lineH + barGap + barH;
        const startY = ry + Math.max(4, (rowH - contentH) / 2);
        nameLines.forEach((l, li) => ctx.fillText(l, px + 100, startY + li * lineH + lineH / 2));
        ctx.textBaseline = 'alphabetic';
        // Shake bar.
        const lvl = rank[r.intensity.toUpperCase()] ?? 0;
        const barY = startY + nameLines.length * lineH + barGap;
        ctx.fillStyle = 'rgba(255,255,255,0.12)';
        rr(ctx, px + 100, barY, pw - 128, barH, barH / 2);
        ctx.fill();
        ctx.fillStyle = color;
        rr(ctx, px + 100, barY, (pw - 128) * (lvl / 10) * rp, barH, barH / 2);
        ctx.fill();
        ctx.restore();
      });
      ctx.restore(); // close the clip
      ctx.restore(); // panel alpha
    }
  }

  // ===== outro end card (S5) =====
  const outroP = easeOutCubic(clamp01((t - (tl.s5 + 0.4)) / 0.6));
  if (outroP > 0) {
    ctx.save();
    ctx.globalAlpha = outroP;
    const bw = 560;
    const bh = 124;
    const bx = (W - bw) / 2;
    const by = H - 330 + 24 * (1 - outroP);
    ctx.fillStyle = 'rgba(8,10,16,0.85)';
    rr(ctx, bx, by, bw, bh, 16);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.14)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 40px Arial, sans-serif';
    ctx.fillText('TERRA GUARD', W / 2, by + 50);
    ctx.fillStyle = '#d61f2b';
    ctx.fillRect(W / 2 - 30, by + 66, 60, 5);
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    ctx.font = 'bold 26px Arial, sans-serif';
    ctx.fillText('terraguard-ph.pages.dev', W / 2, by + 104);
    ctx.textAlign = 'left';
    ctx.restore();
  }

  // ===== subtitles (the reporter script) =====
  const line = script.find((l) => t >= l.start && t < l.end);
  if (line) {
    const a = clamp01((t - line.start) / 0.25) * clamp01((line.end - t) / 0.25);
    ctx.save();
    ctx.globalAlpha = a;
    // Auto-fit: long lines (e.g. the top-3 felt sentence) drop a size and
    // gain a line instead of being cut off.
    const maxW = W - 96 - 66;
    let lh = 50;
    let lines: string[] = [];
    for (const [fs, lineH, maxLines] of [[38, 50, 4], [34, 46, 5], [30, 42, 6]] as const) {
      ctx.font = `bold ${fs}px Arial, sans-serif`;
      const wrapped = wrapText(ctx, line.text, maxW);
      lh = lineH;
      lines = wrapped.slice(0, maxLines);
      if (wrapped.length <= maxLines) break;
    }
    const padY = 24;
    const bh = lines.length * lh + padY * 2;
    const bx = 48;
    const by = H - 46 - bh;
    ctx.fillStyle = 'rgba(5,7,12,0.85)';
    rr(ctx, bx, by, W - 96, bh, 16);
    ctx.fill();
    ctx.fillStyle = '#d61f2b';
    rr(ctx, bx, by, 10, bh, 5);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.textBaseline = 'middle';
    lines.forEach((l, i) => ctx.fillText(l, bx + 38, by + padY + lh * i + lh / 2, maxW));
    ctx.textBaseline = 'alphabetic';
    ctx.restore();
  }

  // ===== progress bar =====
  ctx.fillStyle = 'rgba(255,255,255,0.12)';
  ctx.fillRect(0, H - 6, W, 6);
  ctx.fillStyle = '#ef4444';
  ctx.fillRect(0, H - 6, W * clamp01(t / tl.dur), 6);

  ctx.restore();
}

// ─────────────────────────────────────────────────────────────
// In-browser preview modal — opened from the Details "News report" menu
// item (admin-only). Mirrors VideoReportModal: tiles load once, the
// canvas loops the scripted timeline, and the news script is spoken with
// the browser's voices (like /news-video-debug). In-browser narration
// cannot be captured by MediaRecorder, so the recorded file carries video
// only — the Facebook-bound render is built headlessly with the Andrew
// voice (scripts/news-video-entry.ts).
// ─────────────────────────────────────────────────────────────

function speakLine(text: string) {
  try {
    const synth = window.speechSynthesis;
    if (!synth) return;
    const u = new SpeechSynthesisUtterance(text);
    const voices = synth.getVoices();
    const pick =
      voices.find((v) => /en[-_]PH/i.test(v.lang)) ||
      voices.find((v) => /en[-_](US|GB)/i.test(v.lang)) ||
      voices.find((v) => /^en/i.test(v.lang));
    if (pick) u.voice = pick;
    u.rate = 1;
    u.pitch = 1;
    synth.speak(u);
  } catch {
    /* speech unsupported — the preview stays silent */
  }
}

// Re-time the script for the browser voice (~1.7 words/s, a stand-in for
// the measured Edge TTS pace) so subtitles track the speech roughly.
function retimeForBrowserVoice(script: NewsScriptLine[]): NewsScriptLine[] {
  if (script.length === 0) return script;
  let cursor = script[0].start;
  return script.map((l) => {
    const words = l.text.split(/\s+/).filter(Boolean).length;
    const d = Math.max(1.6, words / 1.7 + 0.35);
    const start = Math.max(l.start, cursor);
    const end = start + d;
    cursor = end + 0.3;
    return {
      ...l,
      start: Math.round(start * 100) / 100,
      end: Math.round(end * 100) / 100,
    };
  });
}

function pickNewsMime(): string {
  const cands = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'];
  if (typeof MediaRecorder === 'undefined') return '';
  for (const c of cands) {
    try {
      if (MediaRecorder.isTypeSupported(c)) return c;
    } catch {
      /* ignore */
    }
  }
  return '';
}

type NewsPhase = 'loading' | 'preview' | 'recording' | 'done' | 'unsupported';

export function NewsVideoReportModal({
  earthquake,
  intensity,
  tsunamiThreat,
  shakes,
  source,
  onClose,
}: {
  earthquake: PhivolcsEarthquake;
  intensity?: string;
  tsunamiThreat?: string;
  shakes?: ShakeRow[];
  source?: string;
  onClose: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const musicRef = useRef<HTMLAudioElement | null>(null);
  const recRef = useRef<MediaRecorder | null>(null);
  const viewRef = useRef<MosaicView | null>(null);
  const contoursRef = useRef<MmiContour[]>([]);
  const dyfiRef = useRef<DyfiPoint[]>([]);
  const spokenRef = useRef<Set<number>>(new Set());
  const lastTRef = useRef(-1);
  // Content-time clock: baseRef accumulates completed segments; runStartRef
  // is the performance.now() at which the current running segment began.
  // Unlike per-frame deltas this survives rAF throttling in background tabs.
  const baseRef = useRef(0);
  const runStartRef = useRef(0);
  const pausedRef = useRef(false);
  const voiceRef = useRef(true);
  const videoUrlRef = useRef<string>('');

  const [phase, setPhase] = useState<NewsPhase>('loading');
  const [paused, setPaused] = useState(false);
  const [voiceOn, setVoiceOn] = useState(true);
  const [mapError, setMapError] = useState('');
  const [videoUrl, setVideoUrl] = useState('');
  const [mime, setMime] = useState('');

  // Pre-warm the voices list so the first utterance gets the preferred
  // en-PH / en-US / en-GB voice instead of whatever loads by default.
  useEffect(() => {
    try {
      window.speechSynthesis?.getVoices();
      const synth = window.speechSynthesis;
      const onVoices = () => synth?.getVoices();
      synth?.addEventListener?.('voiceschanged', onVoices);
      return () => synth?.removeEventListener?.('voiceschanged', onVoices);
    } catch {
      return undefined;
    }
  }, []);

  const meta = useMemo<NewsMeta>(() => {
    const topShakes = (shakes ?? []).slice(0, NEWS_MAX_FELT_ROWS);
    return {
      // Keep the headline intensity at least as high as the felt rows.
      intensity: maxIntensityLabel(intensity, ...topShakes.map((r) => r.intensity)),
      threat: tsunamiThreat ?? '',
      source: source ?? 'usgs',
      shakes: topShakes,
    };
  }, [intensity, tsunamiThreat, shakes, source]);
  const metaRef = useRef(meta);
  useEffect(() => {
    metaRef.current = meta;
  }, [meta]);

  const script = useMemo(
    () => retimeForBrowserVoice(buildNewsScript(earthquake, meta)),
    [earthquake, meta],
  );
  const dur = useMemo(() => newsTimeline(script).dur, [script]);
  const scriptRef = useRef(script);
  const durRef = useRef(dur);
  useEffect(() => {
    scriptRef.current = script;
    durRef.current = dur;
  }, [script, dur]);

  // Load map tiles once (same Esri mosaic the headless renderer uses).
  useEffect(() => {
    let cancelled = false;
    const urls = esriTileUrls(earthquake);
    Promise.all(
      urls.map(
        (src) =>
          new Promise<HTMLImageElement | null>((resolve) => {
            const img = new Image();
            img.crossOrigin = 'anonymous';
            img.onload = () => resolve(img);
            img.onerror = () => resolve(null);
            img.src = src;
          }),
      ),
    ).then((results) => {
      if (cancelled) return;
      if (results.every((r) => !r)) {
        setMapError('Map tiles failed to load — showing the news overlay on a dark background.');
      }
      const mosaic = document.createElement('canvas');
      mosaic.width = COLS * TILE;
      mosaic.height = ROWS * TILE;
      const mctx = mosaic.getContext('2d');
      if (mctx) {
        mctx.fillStyle = '#0a0d12';
        mctx.fillRect(0, 0, mosaic.width, mosaic.height);
        results.forEach((img, i) => {
          if (!img) return;
          mctx.drawImage(img, (i % COLS) * TILE, Math.floor(i / COLS) * TILE, TILE, TILE);
        });
      }
      const { epx, epy } = epicenterMosaicPx(earthquake);
      viewRef.current = {
        mosaic,
        exD: (W - COLS * TILE * MOSAIC_D) / 2 + epx * MOSAIC_D,
        eyD: (H - ROWS * TILE * MOSAIC_D) / 2 + epy * MOSAIC_D,
      };
      setPhase('preview');
    });
    return () => {
      cancelled = true;
    };
  }, [earthquake]);

  // USGS map overlays for the preview: MMI contours + DYFI response points.
  // Both are optional; a failure or missing product just draws nothing.
  useEffect(() => {
    let cancelled = false;
    contoursRef.current = [];
    dyfiRef.current = [];
    const query = {
      datetime: earthquake.datetime,
      source: source ?? 'usgs',
      latitude: earthquake.latitude,
      longitude: earthquake.longitude,
    };
    Promise.all([
      fetchMmiContours(query).catch(() => []),
      fetchDyfiPoints(query).catch(() => []),
    ]).then(([cs, pts]) => {
      if (cancelled) return;
      contoursRef.current = cs;
      dyfiRef.current = pts;
    });
    return () => {
      cancelled = true;
    };
  }, [earthquake, source]);

  // Render loop: preview loops forever; recording runs once and stops.
  useEffect(() => {
    if (phase !== 'preview' && phase !== 'recording') return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    baseRef.current = 0;
    runStartRef.current = performance.now();
    lastTRef.current = -1;
    let raf = 0;
    const tick = (now: number) => {
      const tRaw = baseRef.current + (pausedRef.current ? 0 : (now - runStartRef.current) / 1000);
      if (phase === 'recording' && tRaw >= durRef.current) {
        const tEnd = durRef.current;
        drawNewsFrame(ctx, viewRef.current, earthquake, metaRef.current, scriptRef.current, tEnd, contoursRef.current, dyfiRef.current);
        recRef.current?.stop();
        return;
      }
      const t = phase === 'preview' ? tRaw % durRef.current : Math.min(tRaw, durRef.current);
      // Wrap-around (or a manual restart): re-arm the spoken lines.
      if (t < lastTRef.current - 0.4) {
        try {
          window.speechSynthesis?.cancel();
        } catch {
          /* ignore */
        }
        spokenRef.current.clear();
      }
      lastTRef.current = t;
      if (voiceRef.current && !pausedRef.current) {
        const lines = scriptRef.current;
        for (let i = 0; i < lines.length; i++) {
          const l = lines[i];
          if (!spokenRef.current.has(i) && t >= l.start && t < l.start + 0.45) {
            spokenRef.current.add(i);
            speakLine(l.text);
          }
        }
      }
      drawNewsFrame(ctx, viewRef.current, earthquake, metaRef.current, scriptRef.current, t, contoursRef.current, dyfiRef.current);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  // Background music (same track the headless renderer mixes in): quiet,
  // loops, mirrors pause/restart. Autoplay is best-effort — if the browser
  // blocks it, the preview is simply silent music-wise.
  useEffect(() => {
    const a = musicRef.current;
    if (!a) return;
    a.volume = 0.18;
    a.loop = true;
    a.play().catch(() => { /* blocked — preview keeps going without music */ });
    return () => {
      a.pause();
      a.currentTime = 0;
    };
  }, []);

  // Stop the music when the recording finishes.
  useEffect(() => {
    if (phase === 'done') musicRef.current?.pause();
  }, [phase]);

  // Stop speech and free resources on unmount/close.
  useEffect(() => {
    return () => {
      try {
        window.speechSynthesis?.cancel();
      } catch {
        /* ignore */
      }
      if (recRef.current && recRef.current.state !== 'inactive') {
        try {
          recRef.current.stop();
        } catch {
          /* ignore */
        }
      }
      if (videoUrlRef.current) URL.revokeObjectURL(videoUrlRef.current);
    };
  }, []);

  const currentContentT = () =>
    pausedRef.current ? baseRef.current : baseRef.current + (performance.now() - runStartRef.current) / 1000;

  const restart = () => {
    baseRef.current = 0;
    runStartRef.current = performance.now();
    lastTRef.current = -1;
    spokenRef.current.clear();
    const a = musicRef.current;
    if (a) {
      a.currentTime = 0;
      a.play().catch(() => { /* ignore */ });
    }
    try {
      window.speechSynthesis?.cancel();
    } catch {
      /* ignore */
    }
    pausedRef.current = false;
    setPaused(false);
  };

  const togglePause = () => {
    setPaused((prev) => {
      const next = !prev;
      if (next) {
        baseRef.current = currentContentT();
        pausedRef.current = true;
        const a = musicRef.current;
        if (a) a.pause();
        try {
          window.speechSynthesis?.pause();
        } catch {
          /* ignore */
        }
      } else {
        runStartRef.current = performance.now();
        pausedRef.current = false;
        const a = musicRef.current;
        if (a) a.play().catch(() => { /* ignore */ });
        try {
          window.speechSynthesis?.resume();
        } catch {
          /* ignore */
        }
      }
      return next;
    });
  };

  const toggleVoice = () => {
    setVoiceOn((prev) => {
      const next = !prev;
      voiceRef.current = next;
      if (!next) {
        try {
          window.speechSynthesis?.cancel();
        } catch {
          /* ignore */
        }
      }
      return next;
    });
  };

  const startRecording = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const stream = typeof canvas.captureStream === 'function' ? canvas.captureStream(30) : null;
    if (!stream) {
      setPhase('unsupported');
      return;
    }
    const type = pickNewsMime();
    if (!type) {
      setPhase('unsupported');
      return;
    }
    const chunks: Blob[] = [];
    const rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 24_000_000 });
    rec.ondataavailable = (e: BlobEvent) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    };
    rec.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      const blob = new Blob(chunks, { type: type.split(';')[0] });
      if (videoUrlRef.current) URL.revokeObjectURL(videoUrlRef.current);
      const url = URL.createObjectURL(blob);
      videoUrlRef.current = url;
      setVideoUrl(url);
      setPhase('done');
    };
    recRef.current = rec;
    setMime(type);
    restart();
    setPhase('recording');
    rec.start(250);
  };

  const ext = mime.includes('mp4') ? 'mp4' : 'webm';

  return (
    <div className="video-modal-backdrop" onClick={onClose}>
      <div className="video-modal" role="dialog" aria-modal="true" aria-label="News report preview" onClick={(e) => e.stopPropagation()}>
        <div className="video-modal-head">
          <span className="flex-center" style={{ gap: '8px' }}>
            <Newspaper size={18} />
            News Report
          </span>
          <button type="button" className="action-btn flex-center" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>
        {phase === 'loading' && <p className="text-muted">Loading map…</p>}
        {mapError && <p className="text-muted" style={{ color: '#f59e0b' }}>{mapError}</p>}
        {phase === 'unsupported' && <p className="text-muted">Video recording is not supported in this browser.</p>}
        <canvas ref={canvasRef} width={W} height={H} className="video-canvas" />
        <audio ref={musicRef} src="/sounds/news-bg-music.mp3" loop preload="auto" />
        {phase === 'preview' && (
          <div className="flex-center" style={{ gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
            <button type="button" className="action-btn flex-center" onClick={togglePause}>
              {paused ? <Play size={16} /> : <Pause size={16} />}
              <span>{paused ? 'Resume' : 'Pause'}</span>
            </button>
            <button type="button" className="action-btn flex-center" onClick={toggleVoice} aria-pressed={voiceOn}>
              {voiceOn ? <Volume2 size={16} /> : <VolumeX size={16} />}
              <span>Voice {voiceOn ? 'on' : 'off'}</span>
            </button>
            <button type="button" className="action-btn flex-center" onClick={restart}>
              <RotateCcw size={16} />
              <span>Restart</span>
            </button>
            <button type="button" className="action-btn flex-center" onClick={startRecording}>
              <Clapperboard size={16} />
              <span>Record video</span>
            </button>
          </div>
        )}
        {phase === 'recording' && <p className="text-muted">Recording… keep this tab visible.</p>}
        <p className="text-muted" style={{ fontSize: 11, textAlign: 'center', margin: 0 }}>
          Preview speech uses your browser's voice and is not captured — recordings are silent.
          The Facebook post is rendered headlessly with the Andrew voice.
        </p>
        {phase === 'done' && videoUrl && (
          <div className="video-result">
            <video src={videoUrl} controls playsInline className="video-preview" />
            <a className="action-btn flex-center" href={videoUrl} download={`terraguard-news-report.${ext}`}>
              <Download size={16} />
              <span>Download .{ext}</span>
            </a>
          </div>
        )}
      </div>
    </div>
  );
}
