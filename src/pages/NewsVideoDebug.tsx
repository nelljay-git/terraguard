import { useEffect, useMemo, useRef, useState } from 'react';
import { drawNewsFrame, buildNewsScript, newsTimeline, NEWS_MAX_FELT_ROWS, type NewsMeta, type NewsScriptLine } from '../components/NewsVideoReport';
import { W, H, COLS, ROWS, TILE, MOSAIC_D, esriTileUrls, epicenterMosaicPx, type MosaicView } from '../components/VideoReport';
import { fetchDyfiPoints, fetchDyfiShakeText, fetchMmiContours, fetchUsgsCityShakeText, type DyfiPoint, type MmiContour } from '../lib/dyfi';
import { extractShakeRows, maxIntensityLabel } from '../lib/videoMeta';
import type { PhivolcsEarthquake } from '../api/phivolcs';

// DEMO ONLY — preview page for the upcoming "news earthquake" video
// (Facebook-only reporter-style report). Nothing here posts anywhere; the
// existing quake-video pipeline is untouched. Same pattern as
// /remembering-debug: load a USGS event (or use the built-in demo event),
// tiles render into the shared mosaic, and drawNewsFrame() animates the
// reporter timeline (scene boundaries follow the script) with subtitles,
// info cards and the top felt-intensity panel.

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function parseEventId(raw: string): string {
  const m = /eventpage\/([A-Za-z0-9]+)/i.exec(raw);
  if (m) return m[1];
  return raw.trim();
}

// Demo voiceover: Web Speech API. Prefers a Philippine English voice when
// the OS has one, then en-US/en-GB, else the browser default. The rendered
// MP4 uses Microsoft Edge TTS (en-US-AndrewNeural) instead.
function speakLine(text: string) {
  try {
    const synth = window.speechSynthesis;
    if (!synth) return;
    const u = new SpeechSynthesisUtterance(text);
    const voices = synth.getVoices();
    const pick =
      voices.find((v) => /en[-_]PH/i.test(v.lang)) ||
      voices.find((v) => /en[-_](US|GB)/i.test(v.lang));
    if (pick) u.voice = pick;
    u.rate = 1.0;
    u.pitch = 1;
    synth.speak(u);
  } catch {
    /* speech unsupported — the demo stays silent */
  }
}

async function fetchUsgsEvent(id: string): Promise<{ quake: PhivolcsEarthquake; eventId: string } | null> {
  try {
    const res = await fetch(`https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&eventid=${encodeURIComponent(id)}`);
    if (!res.ok) return null;
    const data = await res.json();
    const f = Array.isArray(data?.features) ? data.features[0] : data;
    const p = f?.properties;
    const c = f?.geometry?.coordinates;
    if (!p || !Array.isArray(c)) return null;
    const d = new Date(p.time);
    const day = String(d.getUTCDate()).padStart(2, '0');
    const month = MONTHS[d.getUTCMonth()];
    const year = d.getUTCFullYear();
    let hour = d.getUTCHours();
    const min = String(d.getUTCMinutes()).padStart(2, '0');
    const ampm = hour >= 12 ? 'PM' : 'AM';
    if (hour === 0) hour = 12;
    else if (hour > 12) hour -= 12;
    const datetime = `${day} ${month} ${year} - ${hour}:${min} ${ampm}`;
    const quake: PhivolcsEarthquake = {
      datetime,
      latitude: String(c[1]),
      longitude: String(c[0]),
      depth: String(c[2] ?? ''),
      magnitude: String(p.mag ?? ''),
      location: String(p.place ?? '').toUpperCase(),
      link: '',
    };
    (quake as { tsunami?: number }).tsunami = typeof p.tsunami === 'number' ? p.tsunami : 0;
    return { quake, eventId: String(f?.id ?? id) };
  } catch {
    return null;
  }
}

const SAMPLE: PhivolcsEarthquake = {
  datetime: '14 September 2026 - 05:22 PM',
  latitude: '6.45',
  longitude: '126.12',
  depth: '10',
  magnitude: '6.9',
  location: 'GENERAL SANTOS, MINDANAO, PHILIPPINES',
  link: '',
};

// The built-in sample matches public/news-voice/andrew-demo.* exactly, so the
// demo can play the real Edge (Andrew) voiceover with perfect sync.
const SAMPLE_META: NewsMeta = {
  intensity: 'VII',
  threat: 'None',
  source: 'usgs',
  shakes: [
    { area: 'General Santos City, South Cotabato', intensity: 'VII' },
    { area: 'Koronadal City, South Cotabato', intensity: 'VI' },
    { area: 'Davao City, Davao del Sur', intensity: 'V' },
  ],
};

interface DemoVoiceTrack {
  voice: string;
  dur: number;
  lines: NewsScriptLine[];
}

type VoiceMode = 'off' | 'andrew' | 'browser';

function mmss(s: number): string {
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
}

export default function NewsVideoDebug() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const viewRef = useRef<MosaicView | null>(null);
  const contoursRef = useRef<MmiContour[]>([]);
  const dyfiRef = useRef<DyfiPoint[]>([]);
  const tRef = useRef(0);
  const t0Ref = useRef(0);
  const pausedRef = useRef(false);

  const [quake, setQuake] = useState<PhivolcsEarthquake>(SAMPLE);
  const [inputValue, setInputValue] = useState('');
  const [status, setStatus] = useState('demo event — paste a USGS id for live data');
  const [loading, setLoading] = useState(false);
  const [meta, setMeta] = useState<NewsMeta>(SAMPLE_META);
  const [paused, setPaused] = useState(false);
  const [tNow, setTNow] = useState(0);
  const [voiceMode, setVoiceMode] = useState<VoiceMode>('off');
  const [demoVoice, setDemoVoice] = useState<DemoVoiceTrack | null>(null);
  const [isLive, setIsLive] = useState(false);
  const eventIdRef = useRef<string>('');
  const voiceModeRef = useRef<VoiceMode>('off');
  const spokenRef = useRef<Set<number>>(new Set());
  const lastTRef = useRef(-1);

  // Real Edge (Andrew) voiceover for the built-in sample event. Generated by
  // scripts/news-video-entry.ts, so the demo can play exactly what Facebook
  // will get — with the measured line timings.
  useEffect(() => {
    let cancelled = false;
    fetch('/news-voice/andrew-demo.json')
      .then((r) => (r.ok ? r.json() : null))
      .then((t: DemoVoiceTrack | null) => {
        if (!cancelled && t?.lines?.length) setDemoVoice(t);
      })
      .catch(() => { /* optional */ });
    return () => { cancelled = true; };
  }, []);

  const script = useMemo(() => buildNewsScript(quake, meta), [quake, meta]);
  // Voice modes: 'andrew' plays the real Edge clip (sample event only, and
  // drives the clock from the audio); 'browser' speaks with the OS voice,
  // re-timed from a word-count estimate (~1.7 words/s ≈ measured Edge pace).
  const activeScript = useMemo(() => {
    if (voiceMode === 'andrew') return demoVoice?.lines ?? script;
    if (voiceMode !== 'browser' || script.length === 0) return script;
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
  }, [script, voiceMode, demoVoice]);
  const dur = useMemo(
    () => (voiceMode === 'andrew' && demoVoice ? demoVoice.dur : newsTimeline(activeScript).dur),
    [voiceMode, demoVoice, activeScript],
  );
  const scriptRef = useRef(activeScript);
  const metaRef = useRef(meta);
  const durRef = useRef(dur);
  useEffect(() => {
    scriptRef.current = activeScript;
    metaRef.current = meta;
    durRef.current = dur;
  }, [activeScript, meta, dur]);

  // Load tiles (+ MMI contours when a real USGS id is loaded) per event.
  useEffect(() => {
    let cancelled = false;
    const urls = esriTileUrls(quake);
    // Tile IO status — the same synchronous-on-mount pattern as
    // RememberingDebug.tsx.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true);
    setStatus('loading tiles...');
    viewRef.current = null;
    contoursRef.current = [];
    dyfiRef.current = [];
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
    ).then(async (results) => {
      if (cancelled) return;
      const mosaic = document.createElement('canvas');
      mosaic.width = COLS * TILE;
      mosaic.height = ROWS * TILE;
      const mctx = mosaic.getContext('2d');
      if (mctx) {
        mctx.fillStyle = '#0a0d12';
        mctx.fillRect(0, 0, mosaic.width, mosaic.height);
        results.forEach((img, i) => {
          if (!img) return;
          const c = i % COLS;
          const r = Math.floor(i / COLS);
          mctx.drawImage(img, c * TILE, r * TILE, TILE, TILE);
        });
      }
      const { epx, epy } = epicenterMosaicPx(quake);
      viewRef.current = {
        mosaic,
        exD: (W - COLS * TILE * MOSAIC_D) / 2 + epx * MOSAIC_D,
        eyD: (H - ROWS * TILE * MOSAIC_D) / 2 + epy * MOSAIC_D,
      };
      // Reset per-event meta; threat from the USGS tsunami flag.
      const tsunami = (quake as { tsunami?: number }).tsunami;
      if (eventIdRef.current) {
        setMeta({ intensity: '', threat: tsunami ? 'Tsunami Advisory' : 'None', source: 'usgs' });
      } else {
        // Built-in sample: keep the data the shipped Andrew voice reads.
        setMeta(SAMPLE_META);
      }
      setStatus('preview running');
      setLoading(false);

      if (!eventIdRef.current) return;
      // Top felt reports (strongest first) — DYFI first, PAGER as fallback,
      // the same products the Details page uses. Never blocks the preview.
      let rows: ReturnType<typeof extractShakeRows> = [];
      try {
        let text = await fetchDyfiShakeText(eventIdRef.current);
        if (!text) text = await fetchUsgsCityShakeText(eventIdRef.current);
        if (cancelled) return;
        rows = extractShakeRows(text, NEWS_MAX_FELT_ROWS);
        if (rows.length > 0) {
          // Keep the headline intensity at least as high as the felt rows.
          setMeta((m) => ({
            ...m,
            shakes: rows,
            intensity: maxIntensityLabel(m.intensity, ...rows.map((r) => r.intensity)),
          }));
        }
      } catch {
        /* felt reports are optional */
      }
      try {
        const [cs, pts] = await Promise.all([
          fetchMmiContours({ usgsEventId: eventIdRef.current }),
          fetchDyfiPoints({
            usgsEventId: eventIdRef.current,
            datetime: quake.datetime,
            source: 'usgs',
            latitude: quake.latitude,
            longitude: quake.longitude,
          }),
        ]);
        if (cancelled) return;
        contoursRef.current = cs;
        dyfiRef.current = pts;
        const maxV = cs.reduce((a, c) => Math.max(a, c.value || 0), 0);
        const roman = cs.length > 0 && maxV > 0
          ? ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'][Math.max(1, Math.min(12, Math.round(maxV)))] || ''
          : '';
        const best = maxIntensityLabel(roman, ...rows.map((r) => r.intensity));
        if (best) setMeta((m) => ({ ...m, intensity: best }));
        setStatus(`preview running (contours: ${cs.length}, dyfi: ${pts.length})`);
      } catch {
        setStatus('preview running (contours: err)');
      }
    });
    return () => {
      cancelled = true;
    };
  }, [quake]);

  // Animation loop. Time keeps running through ref state so pause/restart
  // don't need to re-subscribe; ?t= freezes a single still like the other
  // debug pages.
  useEffect(() => {
    if (!canvasRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const audioEl = audioRef.current;
    const freezeParam = new URLSearchParams(window.location.search).get('t');
    const freeze = freezeParam != null && !isNaN(parseFloat(freezeParam)) ? parseFloat(freezeParam) : null;
    t0Ref.current = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      if (!viewRef.current) {
        t0Ref.current = now;
        raf = requestAnimationFrame(tick);
        return;
      }
      const audio = audioRef.current;
      if (freeze != null) tRef.current = freeze;
      else if (voiceModeRef.current === 'andrew' && audio) tRef.current = Math.min(audio.currentTime, durRef.current);
      else if (!pausedRef.current) tRef.current = ((now - t0Ref.current) / 1000) % durRef.current;
      const tt = tRef.current;
      // Browser-voice mode speaks each line as its subtitle appears. A
      // rewind (loop wrap / restart) cancels pending speech. Andrew mode is
      // driven by the audio element, so no scheduling is needed.
      if (freeze == null && voiceModeRef.current === 'browser' && !pausedRef.current) {
        if (tt < lastTRef.current - 0.4) {
          window.speechSynthesis.cancel();
          spokenRef.current.clear();
        }
        const lines = scriptRef.current;
        for (let i = 0; i < lines.length; i++) {
          const l = lines[i];
          if (!spokenRef.current.has(i) && tt >= l.start && tt < l.start + 0.45) {
            spokenRef.current.add(i);
            speakLine(l.text);
          }
        }
      }
      lastTRef.current = tt;
      drawNewsFrame(ctx, viewRef.current, quake, metaRef.current, scriptRef.current, tt, contoursRef.current, dyfiRef.current);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      window.speechSynthesis.cancel();
      audioEl?.pause();
    };
  }, [quake]);

  // Refresh the script-panel highlight + timecode a few times a second.
  useEffect(() => {
    const id = window.setInterval(() => setTNow(tRef.current), 250);
    return () => window.clearInterval(id);
  }, []);

  const handleLoad = async () => {
    const id = parseEventId(inputValue);
    if (!id) return;
    setLoading(true);
    setStatus(`fetching USGS event ${id}...`);
    const res = await fetchUsgsEvent(id);
    if (!res) {
      setStatus(`could not load event "${id}"`);
      setLoading(false);
      return;
    }
    if (voiceModeRef.current === 'andrew') {
      audioRef.current?.pause();
      voiceModeRef.current = 'off';
      setVoiceMode('off');
    }
    setIsLive(true);
    eventIdRef.current = res.eventId;
    const tsunami = (res.quake as { tsunami?: number }).tsunami;
    setMeta({ intensity: '', threat: tsunami ? 'Tsunami Advisory' : 'None', source: 'usgs' });
    setQuake(res.quake);
  };

  const stopVoices = () => {
    window.speechSynthesis.cancel();
    spokenRef.current.clear();
    lastTRef.current = -1;
    const a = audioRef.current;
    if (a) {
      a.pause();
      a.currentTime = 0;
    }
  };

  const handleVoiceMode = (next: VoiceMode) => {
    stopVoices();
    t0Ref.current = performance.now();
    tRef.current = 0;
    if (next === 'andrew' && (isLive || !demoVoice)) {
      voiceModeRef.current = 'browser';
      setVoiceMode('browser');
      setStatus('Andrew’s clip is for the demo event — switched to your browser voice');
      return;
    }
    voiceModeRef.current = next;
    setVoiceMode(next);
    if (next === 'andrew') {
      const a = audioRef.current;
      if (a) {
        a.currentTime = 0;
        void a.play().catch(() => setStatus('click the video area, then pick Andrew again to allow audio'));
      }
      setStatus('preview running — Andrew (Edge) voiceover');
    } else {
      setStatus('preview running');
    }
  };

  const t = tNow;
  const activeIdx = activeScript.findIndex((l) => t >= l.start && t < l.end);

  return (
    <div style={{ padding: 16, fontFamily: 'sans-serif' }}>
      <h2>News Earthquake Video — Demo</h2>
      <p style={{ margin: '4px 0', fontSize: 13, color: '#b91c1c', fontWeight: 600 }}>
        DEMO PREVIEW ONLY — nothing is posted to Facebook or anywhere else. The existing quake video is untouched.
      </p>
      <p style={{ margin: '4px 0', fontSize: 13, color: '#666' }}>
        Subtitles show the script. Voice: <strong>Andrew</strong> plays the real Edge TTS clip rendered
        for this demo event; <em>Browser voice</em> speaks live events with your OS voice. The MP4 always uses Andrew.
      </p>
      <div style={{ display: 'flex', gap: 8, marginBottom: 8, alignItems: 'center' }}>
        <input
          type="text"
          value={inputValue}
          onChange={(e) => setInputValue(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') handleLoad(); }}
          placeholder="USGS event id or eventpage URL (blank = demo event)"
          style={{ flex: 1, padding: '6px 8px', fontSize: 14 }}
        />
        <button onClick={handleLoad} disabled={loading} style={{ padding: '6px 12px', fontSize: 14 }}>
          {loading ? 'Loading...' : 'Load'}
        </button>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 14 }}>
          Voice
          <select
            value={voiceMode}
            onChange={(e) => handleVoiceMode(e.target.value as VoiceMode)}
            style={{ padding: '6px 8px', fontSize: 14 }}
          >
            <option value="off">Off</option>
            <option value="andrew" disabled={!demoVoice || isLive}>
              Andrew (Edge, demo event)
            </option>
            <option value="browser">Browser voice</option>
          </select>
        </label>
        <button
          onClick={() => {
            const nextPaused = !pausedRef.current;
            pausedRef.current = nextPaused;
            setPaused(nextPaused);
            if (voiceModeRef.current === 'andrew') {
              const a = audioRef.current;
              if (a) {
                if (nextPaused) a.pause();
                else void a.play().catch(() => { /* ignored */ });
              }
            } else if (voiceModeRef.current === 'browser') {
              if (nextPaused) window.speechSynthesis.pause();
              else window.speechSynthesis.resume();
            }
          }}
          style={{ padding: '6px 12px', fontSize: 14 }}
        >
          {paused ? 'Play' : 'Pause'}
        </button>
        <button
          onClick={() => {
            const a = audioRef.current;
            if (a) {
              a.currentTime = 0;
              if (voiceModeRef.current === 'andrew' && !pausedRef.current) {
                void a.play().catch(() => { /* ignored */ });
              }
            }
            window.speechSynthesis.cancel();
            spokenRef.current.clear();
            lastTRef.current = -1;
            t0Ref.current = performance.now();
            tRef.current = 0;
          }}
          style={{ padding: '6px 12px', fontSize: 14 }}
        >
          Restart
        </button>
      </div>
      <p style={{ margin: '4px 0' }}>{status} — t = {mmss(t)} / {mmss(dur)}</p>
      <p style={{ margin: '4px 0', fontSize: 12, color: '#666' }}>
        Current: {quake.magnitude} M — {quake.location} ({quake.latitude}, {quake.longitude}) @ {quake.datetime}
        {meta.intensity ? ` — Intensity ${meta.intensity}` : ''}
        {` — Tsunami: ${meta.threat}`}
      </p>
      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <canvas ref={canvasRef} width={W} height={H} style={{ width: 360, height: 480, border: '1px solid #333', borderRadius: 8 }} />
        <audio ref={audioRef} src="/news-voice/andrew-demo.mp3" loop preload="auto" style={{ display: 'none' }} />
        <div style={{ minWidth: 300, flex: 1, maxWidth: 560 }}>
          <h3 style={{ margin: '0 0 6px' }}>Reporter script</h3>
          <ol style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 6 }}>
            {activeScript.map((l, i) => (
              <li
                key={i}
                style={{
                  padding: '8px 10px',
                  borderRadius: 8,
                  border: `1px solid ${i === activeIdx ? '#ef4444' : '#333'}`,
                  background: i === activeIdx ? 'rgba(239,68,68,0.08)' : 'transparent',
                  opacity: activeIdx >= 0 && i < activeIdx ? 0.45 : 1,
                  fontSize: 13,
                }}
              >
                <div style={{ color: '#888', fontSize: 11, marginBottom: 2 }}>
                  {mmss(l.start)} – {mmss(l.end)} {i === activeIdx ? '• speaking' : ''}
                </div>
                {l.text}
              </li>
            ))}
          </ol>
        </div>
      </div>
    </div>
  );
}
