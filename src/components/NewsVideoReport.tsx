// News-style earthquake report: made for the future headless "news
// earthquake" renderer (Facebook-only auto post). DEMO ONLY for now:
// previewed at /news-video-debug. Nothing here is wired to posting, and the
// existing quake-video pipeline (VideoReport.tsx + video-entry.ts) is
// untouched.
import type { PhivolcsEarthquake } from '../api/phivolcs';
import {
  W, H, COLS, ROWS, TILE, MOSAIC_D,
  countryOf, severityWord, hasTsunamiThreat, threatColor, shakeChipColor,
  type MosaicView,
} from './VideoReport';
import { estimateAffectedRadiusKm, estimateDamage, isKnownIntensity } from '../lib/videoMeta';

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
  const [date, time] = (eq.datetime || '').split(' - ');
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
  if (dmg) l4.push(`Early estimates point to ${dmg.losses} in possible losses.`);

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

export function drawNewsFrame(
  ctx: CanvasRenderingContext2D,
  view: MosaicView | null,
  eq: PhivolcsEarthquake,
  meta: NewsMeta,
  script: NewsScriptLine[],
  t: number,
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
  if (dmg) cards.push({ label: 'EST. LOSSES', value: dmg.losses, color: '#f59e0b' });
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

  // ===== top felt intensities (list panel, timed to its script line) =====
  // Shown only when the agency published place-specific felt reports. Each
  // row cascades in under the info cards: intensity chip, place name and a
  // shake-amplitude bar. Kept on screen through its sentence, then fades.
  const shakes = (meta.shakes ?? []).filter((r) => r.area && r.intensity).slice(0, 3);
  if (shakes.length > 0 && tl.feltStart >= 0) {
    const panelA = clamp01((t - (tl.feltStart - 0.3)) / 0.4) * (1 - clamp01((t - (tl.feltEnd + 0.2)) / 0.5));
    if (panelA > 0) {
      const rank: Record<string, number> = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8, IX: 9, X: 10, XI: 11, XII: 12 };
      const pw = 400;
      const rowH = 94;
      const headH = 64;
      const ph = headH + shakes.length * rowH + 14;
      const px = W - 48 - pw;
      const py = Math.min(170 + 4 * (86 + 14) + 26, H - 420 - ph);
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
      ctx.fillText('TOP FELT INTENSITIES', px + 26, py + 38);
      shakes.forEach((r, i) => {
        const rp = easeOutCubic(clamp01((t - (tl.feltStart + 0.15 + 0.22 * i)) / 0.45));
        if (rp <= 0) return;
        const ry = py + headH + i * rowH;
        ctx.save();
        ctx.globalAlpha = panelA * rp;
        ctx.translate(-40 * (1 - rp), 0);
        // Intensity chip.
        const color = shakeChipColor(r.intensity);
        ctx.fillStyle = color;
        rr(ctx, px + 24, ry + 14, 62, 44, 9);
        ctx.fill();
        ctx.fillStyle = '#05070c';
        ctx.font = 'bold 22px Arial, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(r.intensity.toUpperCase(), px + 55, ry + 37);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
        // Place name (up to 2 lines so long "City, Province" labels fit).
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 20px Arial, sans-serif';
        const nameLines = wrapText(ctx, panelArea(r.area), pw - 128).slice(0, 2);
        nameLines.forEach((l, li) => ctx.fillText(l, px + 100, ry + 20 + li * 25));
        // Shake bar.
        const lvl = rank[r.intensity.toUpperCase()] ?? 0;
        const barY = ry + 24 + nameLines.length * 25;
        ctx.fillStyle = 'rgba(255,255,255,0.12)';
        rr(ctx, px + 100, barY, pw - 128, 8, 4);
        ctx.fill();
        ctx.fillStyle = color;
        rr(ctx, px + 100, barY, (pw - 128) * (lvl / 10) * rp, 8, 4);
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
