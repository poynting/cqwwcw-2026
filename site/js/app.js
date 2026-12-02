// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Justin McAllister K5EM
// Page wiring: loads the basemap, then the spots; creates the map view, the line layer and the timeline bar; runs
// the single replay loop (lines, night overlay, HUD, bar) and the end card. The filters (antenna, unverified, band)
// are kept in the URL and apply to the lines, the band chart, the counts and the zone / DXCC bars alike.
import { parseParams, decodeSpots, makeTimeline, histogram, spotMask, cumulative, countsAt, antennaSet, DEFAULT_SPEED } from './replay-core.js';
import { loadGeo, createMapView } from './mapview.js';
import { drawNight } from './night.js';
import { createLineLayer, themeVars } from './lines.js';
import { createControls, HIST_BIN_MS } from './controls.js';
import { createBandChart } from './bands.js';
import { entityFeature } from './entities.js';
import { createCountBars } from './counts.js';
import { createTrends } from './trends.js';

const DATA_FILE = 'cqww-cw-2026.json';
const $ = id => document.getElementById(id);
const embedded = window.self !== window.top;
document.documentElement.classList.toggle('embedded', embedded);
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const NUM = new Intl.NumberFormat('en-US');

const params = parseParams(location.search);
const replay = (window.__replay = { view: null, embedded });

// ---- status line with an optional Retry ----
let retryFn = null;
function setStatus(text, retry = null) {
  const st = $('status');
  st.hidden = !text;
  st.classList.toggle('error', !!retry);
  $('status-text').textContent = text || '';
  retryFn = retry;
  $('status-retry').hidden = !retry;
}
$('status-retry').addEventListener('click', () => { if (retryFn) retryFn(); });

// ---- HUD ----
const UTC_PARTS = new Intl.DateTimeFormat('en-US', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const PACIFIC = new Intl.DateTimeFormat('en-US', {
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'America/Los_Angeles', timeZoneName: 'short',
});
// "Sat 28 Nov 17:42Z · 09:42 PST"
function clockText(ms) {
  const d = new Date(ms);
  const p = Object.fromEntries(UTC_PARTS.formatToParts(d).map(x => [x.type, x.value]));
  return `${p.weekday} ${p.day} ${p.month} ${d.toISOString().slice(11, 16)}Z · ${PACIFIC.format(d)}`;
}
// The HUD's box for the map's fits: the HUD and the trend charts (top right).
const hudRect = () => {
  const a = $('hud').getBoundingClientRect(), b = $('trends').getBoundingClientRect();
  if (!b.width) return a;
  return { left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right),
    bottom: Math.max(a.bottom, b.bottom) };
};
const hudBox = () => {
  const m = $('main').getBoundingClientRect(), r = hudRect();
  return { left: r.left - m.left, top: r.top - m.top, right: r.right - m.left, bottom: r.bottom - m.top };
};

// ---- perf=1: deltas between consecutive rendered frames, and the line layer's render times ----
const perf = { deltas: [], renders: [] };
function perfFrame(dt, prevRendered, ms) {
  const keep = a => { if (a.length > 6000) a.splice(0, a.length - 6000); };
  if (prevRendered && dt > 0) { perf.deltas.push(dt); keep(perf.deltas); }
  perf.renders.push(ms); keep(perf.renders);
}
if (params.perf) {
  const q = (s, p) => s.length ? +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(2) : null;
  Object.defineProperty(replay, 'stats', {
    enumerable: true,
    get() {
      const s = [...perf.deltas].sort((a, b) => a - b), r = [...perf.renders].sort((a, b) => a - b);
      const l = replay.lines ? replay.lines.stats : { lines: 0, strokes: 0, ms: 0 };
      return { lines: l.lines, strokes: l.strokes, ms: +l.ms.toFixed(2), p50: q(s, 0.5), p95: q(s, 0.95),
        frames: s.length, renderP50: q(r, 0.5), renderP95: q(r, 0.95) };
    },
  });
}

// ---- state ----
let view = null, controls = null;
let cur = null;           // { data, timeline, lines, keep, cum, hist }
let t = 0, playing = false, heldPlaying = null, ended = false, dirty = true;
let docHidden = document.visibilityState === 'hidden', offscreen = false;
const settings = { speed: params.speed, loop: params.loop, band: params.band, proj: params.proj, grid: params.grid,
  ant: params.ant, unverified: params.unverified };
const BAND_EVERY_MS = 250;
let bandAt = -Infinity, bandDirty = true;
const bandChart = createBandChart($('legend'), { onPick: band => pickBand(settings.band === band ? null : band) });
const countBars = createCountBars($('counts'));
const trends = createTrends($('trends'));

// Sets (or, for null, removes) one URL parameter in place.
function setUrlParam(key, value) {
  const u = new URL(location.href);
  if (value) u.searchParams.set(key, value); else u.searchParams.delete(key);
  try { history.replaceState(history.state, '', u); } catch { /* e.g. a sandboxed frame */ }
}

// The filters: which antenna, unverified spots or not, and one band or all. The line layer gets the antenna and
// label mask and the band; the HUD counts, zone and DXCC bars, trend charts and the scrubber's histogram are
// recomputed for them.
function applyFilters() {
  if (!cur) return;
  const { data } = cur;
  if (!cur.keep || cur.keepKey !== `${settings.ant}|${settings.unverified}`) {
    cur.keep = spotMask(data, settings.ant, settings.unverified);
    cur.keepKey = `${settings.ant}|${settings.unverified}`;
  }
  const band = settings.band ? data.bands.indexOf(settings.band) : -1;
  cur.cum = cumulative(data, cur.keep, band);
  cur.hist = histogram(cur.cum.times, data.start, data.end, HIST_BIN_MS);
  if (controls) controls.setTimeline(cur.timeline, cur.hist);
  cur.lines.setFilter(settings.band, cur.keep);
  countBars.setTotals(cur.cum.entities.length);
  trends.setSeries(cur.cum, data.start, data.end);
  if (ended) showEnd(true); // the end card's totals follow the filters
  hud.count = -1;
  bandDirty = true;
  dirty = true;
}

function pickBand(band) {
  settings.band = band;
  setUrlParam('band', band);
  applyFilters();
}
function pickAntenna(key) {
  settings.ant = antennaSet(key).key;
  setUrlParam('ant', settings.ant === 'all' ? null : settings.ant);
  applyFilters();
}
function pickUnverified(on) {
  settings.unverified = !!on;
  setUrlParam('unverified', on ? '1' : null);
  applyFilters();
}

// The map's projection ('globe', the default, 'azi' or 'merc'), kept in the URL as ?proj=azi or ?proj=merc. Time,
// play state, filters and theme carry on; the view refits.
const projButtons = [...document.querySelectorAll('#proj-toggle [data-proj]')];
const showProj = () => { for (const b of projButtons) b.setAttribute('aria-pressed', String(b.dataset.proj === settings.proj)); };
function pickProj(kind) {
  settings.proj = kind;
  showProj();
  showTip(false);
  if (view) view.setProjection(kind);
  setUrlParam('proj', kind === 'globe' ? null : kind);
  dirty = true;
}
showProj();
for (const b of projButtons) b.addEventListener('click', () => pickProj(b.dataset.proj));

// The grid (as cwskimviz's map): lat/long lines on Merc and Globe, range rings and bearings from K5EM on Azi. On by
// default; turned off, it is kept in the URL as ?grid=0.
const gridBtn = $('grid-btn');
function pickGrid(on) {
  settings.grid = on;
  gridBtn.setAttribute('aria-pressed', String(on));
  if (view) view.setGrid(on);
  setUrlParam('grid', on ? null : '0');
  dirty = true;
}
gridBtn.addEventListener('click', () => pickGrid(!settings.grid));
gridBtn.setAttribute('aria-pressed', String(settings.grid));

// Light/dark theme: js/theme.js set it before the first paint (?theme=, else the system setting). The toggle shows
// the icon of the theme it switches to and keeps the choice in the URL as ?theme=; time and play state carry on.
// The SVG basemap and the HTML restyle through CSS; the canvases (lines, fills, night) repaint here.
const theme = window.skimTheme; // js/theme.js, loaded first
const themeBtn = $('theme-toggle');
function showTheme() {
  const label = `Switch to ${theme.get() === 'dark' ? 'light' : 'dark'} mode`;
  themeBtn.title = label;
  themeBtn.setAttribute('aria-label', label);
}
theme.onChange(() => {
  showTheme();
  if (view) paintNight();
  dirty = true;
});
if (params.theme && params.theme !== theme.explicit()) theme.set(params.theme);
showTheme();
themeBtn.addEventListener('click', () => {
  const next = theme.get() === 'dark' ? 'light' : 'dark';
  theme.set(next);
  setUrlParam('theme', next);
});

const running = () => playing && !docHidden && !offscreen && heldPlaying === null;

function showEnd(on) {
  ended = on;
  $('endcard').hidden = !on;
  if (on && cur) {
    const c = countsAt(cur.cum, cur.data.end);
    $('endcard-main').textContent = `${NUM.format(c.spots)} spots · ${c.zones} zones · ${c.entities} DXCC`;
    $('endcard-sub').textContent = `${cur.data.title} · ${antennaSet(settings.ant).label}`;
  }
}
function seek(ms) {
  if (!cur) return;
  t = Math.min(Math.max(+ms, cur.data.start), cur.data.end);
  loopHold = 0;
  if (ended) showEnd(false);
  dirty = true;
  bandDirty = true; // the band chart follows a seek at once, not at its next 250 ms refresh
}
function setPlaying(on) {
  if (on && cur && t >= cur.data.end) t = cur.data.start;
  playing = !!on;
  if (playing) showEnd(false);
  dirty = true;
}

const handlers = {
  playPause() {
    if (heldPlaying === null) { setPlaying(!playing); return; }
    // Held only by touch gestures that have ended and are waiting to resume: the tap wins (Pause stays paused, Play
    // plays). Held by a gesture still in progress or by the scrubber: ignored.
    if ([...holds].every(o => resumeTimers.has(o))) {
      const was = heldPlaying;
      clearHolds();
      setPlaying(!was);
    }
  },
  seekFrac(f) { if (cur) seek(cur.timeline.fromFrac(f)); },
  step(dir) { if (cur) seek(cur.timeline.step(t, dir)); },
  setSpeed(key) {
    settings.speed = key;
    setUrlParam('speed', key === DEFAULT_SPEED ? null : key);
    if (!cur) return;
    cur.timeline = makeTimeline(cur.data.start, cur.data.end, key);
    controls.setTimeline(cur.timeline, cur.hist);
    dirty = true;
  },
  setLoop(on) {
    settings.loop = !!on;
    setUrlParam('loop', on ? null : '0');
    if (!on && loopHold > 0) { loopHold = 0; playing = false; showEnd(true); } // turned off in the pause at the end
  },
  setAntenna(key) { pickAntenna(key); },
  setUnverified(on) { pickUnverified(on); },
  dragStart() { hold('scrub'); },
  dragEnd() { release('scrub'); },
};

// Holding the replay: each owner (the scrubber, a touch gesture on the map) holds it while active; the first hold
// saves the play state (heldPlaying), and it resumes only when every owner has released.
const holds = new Set(), resumeTimers = new Map();
function hold(owner) {
  if (resumeTimers.has(owner)) { clearTimeout(resumeTimers.get(owner)); resumeTimers.delete(owner); }
  if (!holds.size) { heldPlaying = playing; playing = false; }
  holds.add(owner);
}
function release(owner) {
  if (!holds.delete(owner) || holds.size) return;
  const was = heldPlaying;
  heldPlaying = null;
  if (was) setPlaying(true);
  dirty = true;
}
function clearHolds() {
  for (const tm of resumeTimers.values()) clearTimeout(tm);
  resumeTimers.clear();
  holds.clear();
  heldPlaying = null;
}
// Touch gestures on the map (pan, pinch, globe rotate) hold the replay; each releases TOUCH_GRACE_MS after its
// gesture ends, so a quick second gesture does not restart and stop it. Mouse and wheel do not hold it.
const TOUCH_GRACE_MS = 400;
const onMapTouch = owner => active => {
  if (active) { hold(owner); return; }
  if (!holds.has(owner)) return;
  clearTimeout(resumeTimers.get(owner));
  resumeTimers.set(owner, setTimeout(() => { resumeTimers.delete(owner); release(owner); }, TOUCH_GRACE_MS));
};

// The fill shape for each place (entities.js), or null (a few small islands have no polygon at this scale).
function entityFeatures(locs, regions) {
  const admin = new Map(geo.admin1.features.map(f => [`${f.properties.country}:${f.properties.code}`, f]));
  const country = new Map(geo.countries.features.map(f => [f.properties.name, f]));
  const look = { admin: k => admin.get(k), country: n => country.get(n) };
  // One feature object per shape (a call area, a province or an entity), shared by its places: the line layer fills
  // each shape once.
  const byShape = new Map();
  return locs.map(l => {
    const key = l.region || l.name;
    if (!byShape.has(key)) byShape.set(key, entityFeature(l, regions, look));
    return byShape.get(key);
  });
}

function peakTime(data, hist) {
  let best = 0;
  for (let i = 1; i < hist.length; i++) if (hist[i] > hist[best]) best = i;
  return Math.min(data.start + (best + 1) * HIST_BIN_MS, data.end);
}

function install(json) {
  const data = decodeSpots(json);
  const timeline = makeTimeline(data.start, data.end, settings.speed);
  const lines = createLineLayer(view, data, { fadeMs: params.fade * 60000, entities: entityFeatures(data.locs, json.regions),
    entityFill: params.efill });
  cur = { data, timeline, lines, keep: null, keepKey: '', cum: null, hist: null };
  if (settings.band && !data.bands.includes(settings.band)) { settings.band = null; setUrlParam('band', null); }
  bandChart.setBands(data.bands);
  applyFilters();
  t = params.t !== null ? Math.min(Math.max(params.t, data.start), data.end)
    : reduceMotion ? peakTime(data, cur.hist) : data.start;
  playing = params.autoplay && !reduceMotion;
  $('title').textContent = `${data.title} — K5EM skimmers`;
  document.title = `${data.title}: K5EM skimmer replay`;
  // "All" fits every place heard, weighted by its spots (the globe's tie-break).
  const n = new Uint32Array(data.locs.length);
  for (let i = 0; i < data.loc.length; i++) if (!data.unv[i]) n[data.loc[i]]++;
  const used = data.locs.map((l, i) => i).filter(i => n[i] > 0);
  view.setAllPoints(used.map(i => [data.locs[i].lon, data.locs[i].lat]), used.map(i => n[i]));
  controls = createControls($('bar'), { timeline, hist: cur.hist, state: settings, on: handlers });
  view.relayout(); // the HUD has grown (band chart, count bars): refit
  hud.min = -1; hud.count = -1;
  replay.nightMs = NaN; // repaint on the next frame
  dirty = true;
  Object.assign(replay, { data, timeline, lines });
}

// The spots download (about 5.5 MB) starts with the page, alongside the basemap's; a retry starts it again.
const fetchSpots = () => {
  const req = fetch('data/' + DATA_FILE).then(r => {
    if (!r.ok) throw new Error(`${DATA_FILE}: HTTP ${r.status}`);
    return r.json();
  });
  req.catch(() => {}); // a failure is reported when loadData awaits it
  return req;
};
let spotsReq = fetchSpots();
async function loadData() {
  setStatus('Loading spots…');
  try {
    const json = await spotsReq;
    setStatus('');
    install(json);
  } catch (err) {
    setStatus(`Could not load the spots (${err.message}).`, () => { spotsReq = fetchSpots(); loadData(); });
  }
}

// ---- the projection tip ----
// On the globe the far side is hidden. When a playing replay passes TIP_AT (Sunday 03Z, as the European spots trail
// off), a bubble over the Azi button points to the flat views, which show every spot at once. It fades after TIP_MS,
// or as soon as any control (or the map) is used; it shows again on the next pass.
const TIP_AT = Date.parse('2026-11-29T03:00:00Z'), TIP_MS = 10000, TIP_FADE_MS = 400;
const tipEl = $('proj-tip'), aziBtn = document.querySelector('#proj-toggle [data-proj="azi"]');
let tipTimer = 0;
function placeTip() {
  const b = aziBtn.getBoundingClientRect(), w = tipEl.offsetWidth, mid = b.left + b.width / 2;
  const x = Math.min(Math.max(mid - w / 2, 8), window.innerWidth - w - 8);
  tipEl.style.left = `${x}px`;
  tipEl.style.bottom = `${window.innerHeight - b.top + 12}px`;
  tipEl.style.setProperty('--arrow-x', `${mid - x}px`); // the arrow points at the button's middle
}
function showTip(on) {
  clearTimeout(tipTimer);
  aziBtn.classList.toggle('tip-target', on);
  if (on) {
    tipEl.hidden = false;
    tipEl.classList.remove('fading');
    placeTip();
    tipTimer = setTimeout(() => showTip(false), TIP_MS);
  } else if (!tipEl.hidden) {
    tipEl.classList.add('fading'); // CSS fades it out; then it is hidden
    tipTimer = setTimeout(() => { tipEl.hidden = true; tipEl.classList.remove('fading'); }, TIP_FADE_MS);
  }
}
// Any use of the page (a click or tap anywhere, the bubble included, or a key) fades it.
for (const type of ['pointerdown', 'keydown', 'wheel']) {
  document.addEventListener(type, () => { if (!tipEl.hidden && !tipEl.classList.contains('fading')) showTip(false); },
    { capture: true, passive: true });
}
window.addEventListener('resize', () => { if (!tipEl.hidden) placeTip(); });

// ---- the replay loop ----
const LOOP_PAUSE_MS = 2000; // with Loop on, the end is held this long (real time) before the replay starts again
let loopHold = 0;           // the rest of that pause, in real ms (0: not pausing)
const hud = { min: -1, count: -1 };
let last = 0, prevRendered = false;
replay.nightMs = 0;

function frame(ts) {
  requestAnimationFrame(frame);
  const dt = last ? ts - last : 0;
  last = ts;
  if (!cur) return;
  if (running()) {
    if (replay.firstAdvanceAt === undefined && dt > 0) replay.firstAdvanceAt = performance.now();
    if (loopHold > 0) { // looping: the end stays on screen for LOOP_PAUSE_MS, then the replay starts again
      loopHold -= dt;
      if (loopHold <= 0) { loopHold = 0; t = cur.data.start; dirty = true; }
    } else {
      const was = t;
      t = cur.timeline.advance(t, dt);
      if (settings.proj === 'globe' && was < TIP_AT && t >= TIP_AT) showTip(true);
      if (t >= cur.data.end) {
        t = cur.data.end;
        if (settings.loop) loopHold = LOOP_PAUSE_MS;
        else { playing = false; showEnd(true); }
      }
      dirty = true;
    }
  }
  let rendered = false;
  if (dirty) {
    dirty = false;
    rendered = true;
    cur.lines.render(t, cur.timeline);
    const min = Math.floor(t / 60000);
    if (min !== hud.min) { hud.min = min; $('clock').textContent = clockText(t); }
    const c = countsAt(cur.cum, t);
    trends.update(t, c);
    if (c.spots !== hud.count) {
      hud.count = c.spots;
      $('count').textContent = `${NUM.format(c.spots)} spots`;
      countBars.update(c);
    }
  }
  controls.update(t, playing || heldPlaying === true);
  if (bandDirty || ts - bandAt >= BAND_EVERY_MS) {
    bandDirty = false;
    bandAt = ts;
    bandChart.update(cur.lines.stats.bandCounts, settings.band);
  }
  // The night overlay repaints on every frame the time moves (its canvas is low-resolution, so this is cheap; view
  // changes repaint it at once through onChange).
  if (t !== replay.nightMs) {
    replay.nightMs = t;
    paintNight();
  }
  if (params.perf && rendered) perfFrame(dt, prevRendered, cur.lines.stats.ms);
  prevRendered = rendered;
}
const paintNight = () => {
  const th = themeVars();
  view.paint(view.nightCtx, path => drawNight(view.nightCtx, path, replay.nightMs, th.nightAlpha, th.nightRgb));
};

// ---- pause while hidden or scrolled out of view ----
function resumeClock() { last = 0; } // the next frame starts a fresh dt instead of jumping
document.addEventListener('visibilitychange', () => {
  docHidden = document.visibilityState === 'hidden';
  if (!docHidden) resumeClock();
});
if ('IntersectionObserver' in window) {
  new IntersectionObserver(entries => {
    for (const e of entries) offscreen = !e.isIntersecting;
    if (!offscreen) resumeClock();
  }).observe($('main'));
}

// ---- start-up: the basemap, then the spots (both downloading from the start) ----
let geo = null;
async function init() {
  if (!geo) {
    setStatus('Loading map…');
    try {
      geo = await loadGeo('geo/');
    } catch (err) {
      setStatus(`Could not load the map (${err.message}).`, init);
      return;
    }
    view = createMapView($('main'), { geo, embedded, hud: hudBox, proj: settings.proj });
    view.setGrid(settings.grid);
    replay.view = view;
    // The fitted view depends on the HUD's box: refit (only while fitted) when it changes, e.g. once the band chart,
    // count bars and trend charts fill in, so a later relayout gives the same view.
    let lastHud = '';
    const refit = () => {
      const r = hudRect(), key = [r.right, r.bottom].map(Math.round).join();
      if (key === lastHud) return;
      lastHud = key;
      if (view.fitted) view.relayout();
    };
    if ('ResizeObserver' in window) { const ro = new ResizeObserver(refit); ro.observe($('hud')); ro.observe($('trends')); }
    for (const b of document.querySelectorAll('#zoom-to [data-zoom]')) b.addEventListener('click', () => view.zoomTo(b.dataset.zoom));
    // Phones: Zoom To opens the zoom-to row (CSS shows it while aria-expanded); it stays open until Zoom To again, a
    // tap on the map, Escape or leaving the phone layout. Focus inside the closing row moves back to Zoom To.
    const zoomMenu = $('zoom-menu');
    const setZoomOpen = on => {
      if (!on && $('zoom-to').contains(document.activeElement)) zoomMenu.focus();
      zoomMenu.setAttribute('aria-expanded', String(on));
    };
    zoomMenu.addEventListener('click', () => setZoomOpen(zoomMenu.getAttribute('aria-expanded') !== 'true'));
    $('main').addEventListener('click', () => setZoomOpen(false)); // d3.zoom swallows the click that ends a drag
    document.addEventListener('keydown', e => { if (e.key === 'Escape') setZoomOpen(false); });
    window.matchMedia('(max-width: 699px)').addEventListener('change', () => setZoomOpen(false));
    view.onTouchGesture(onMapTouch('touch-main'));
    view.onChange(() => { paintNight(); dirty = true; });
    paintNight();
    requestAnimationFrame(frame);
  }
  await loadData();
}

replay.seek = ms => seek(ms);
replay.play = on => setPlaying(on);
replay.time = () => t;
replay.counts = () => (cur ? countsAt(cur.cum, t) : null);
replay.state = () => ({
  speed: settings.speed, loop: settings.loop, playing, held: heldPlaying !== null, ended, t, running: running(),
  loopHold,
  // the scrubber histogram's total and the filtered spots' (they match)
  hist: cur && cur.hist ? cur.hist.reduce((x, y) => x + y, 0) : 0, filtered: cur && cur.cum ? cur.cum.times.length : 0,
  docHidden, offscreen, band: settings.band, ant: settings.ant, unverified: settings.unverified, proj: settings.proj,
  grid: settings.grid, theme: theme.get(),
});
Object.defineProperty(replay, 'ready', {
  configurable: true, enumerable: true,
  get: () => !!cur && !!view,
  set() {},
});
init();
