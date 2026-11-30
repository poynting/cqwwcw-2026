// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Justin McAllister K5EM
// Pure timeline / fade / filter logic. No DOM, no d3.

export const BAND_COLORS = {
  '160m': '#7cfc00', '80m': '#e550e5', '60m': '#00008b', '40m': '#5959ff',
  '30m': '#62d962', '20m': '#f2c40c', '17m': '#f2f261', '15m': '#cca166',
  '12m': '#b22222', '10m': '#ff69b4', '6m': '#ff0000', '2m': '#ff1493',
};
// Light theme: the PSKReporter colours, deepened only where a band would be faint on the light land or ocean (each
// at least 1.8:1 on both; 160m, 30m, 17m, 20m, 10m most), keeping its hue (within 15 degrees) so it reads as its
// own band; 15m is a darker tan than 20m's gold, so the two stay apart (CIEDE2000 >= 20). No outline or halo.
// tests/band-colors.test.mjs checks the rules.
export const BAND_COLORS_LIGHT = {
  '160m': '#48a000', '80m': '#e44ce4', '60m': '#00008b', '40m': '#5959ff',
  '30m': '#22883a', '20m': '#b08a00', '17m': '#889400', '15m': '#7a5c36',
  '12m': '#b22222', '10m': '#f054a4', '6m': '#ff0000', '2m': '#d8006e',
};
export const bandColor = (band, theme = 'dark') =>
  (theme === 'light' ? BAND_COLORS_LIGHT[band] : BAND_COLORS[band]) || (theme === 'light' ? '#555555' : '#999999');

// The skimmers' home: K5EM's grid square. maidenhead() gives a locator's centre as [lon, lat].
export const HOME_GRID = 'CN87UQ';
export function maidenhead(grid) {
  const g = String(grid).toUpperCase();
  if (!/^[A-R]{2}(\d\d([A-X]{2})?)?$/.test(g)) throw new Error(`bad grid locator: ${grid}`);
  const A = 'A'.charCodeAt(0);
  let lon = -180 + (g.charCodeAt(0) - A) * 20, lat = -90 + (g.charCodeAt(1) - A) * 10, w = 20, h = 10;
  if (g.length >= 4) { lon += +g[2] * 2; lat += +g[3]; w = 2; h = 1; }
  if (g.length >= 6) { lon += (g.charCodeAt(4) - A) * w / 24; lat += (g.charCodeAt(5) - A) * h / 24; w /= 24; h /= 24; }
  return [lon + w / 2, lat + h / 2];
}
export const HOME = maidenhead(HOME_GRID);

// The antenna choices (?ant=): both antennas, or one. Each antenna's spots are those of both skimmer programs on it:
// cwskimd-a and cws7300 on rp-a's 40 m vertical, cwskimd-b and cws7301 on rp-b's 40 m EFHW.
export const ANTENNAS = [
  { key: 'all', label: 'All antennas', stations: ['cwskimd-a', 'cwskimd-b', 'cws7300', 'cws7301'] },
  { key: 'vert', label: '40m Vertical', stations: ['cwskimd-a', 'cws7300'] },
  { key: 'efhw', label: '40m EFHW', stations: ['cwskimd-b', 'cws7301'] },
];
export const antennaSet = key => ANTENNAS.find(a => a.key === key) || ANTENNAS[0];

export const SPEEDS = { '1m': 60000, '2m': 120000, '5m': 300000, '10m': 600000 };
export const DEFAULT_SPEED = '2m';
// A line is born at START_ALPHA, grows over the first GROW_FRAC of its life, then fades linearly to 0 at the fade
// window (contest minutes).
export const DEFAULT_FADE_MIN = 15;
export const START_ALPHA = 0.5;
export const GROW_FRAC = 0.1;
export const MAX_DT_MS = 100;
const STEP_MS = 30 * 60000;
export const ZONES = 40;

// The data file (tools/build_data.py render) -> the window (start, end: epoch ms) and columns: t (epoch ms,
// ascending), loc, band, station (indexes), unv (1: an unverified spot) and call (an opaque id per heard call, for
// counting unique calls). locs: { lon, lat, zone, ent (index into entities), region, name }; points: each loc's
// [lon, lat], then HOME (index locs.length), the start of every line.
export function decodeSpots(json) {
  const [start, end] = json.window.map(Date.parse);
  const sp = json.spots, n = sp.t.length;
  const t = new Float64Array(n), loc = new Uint16Array(n), band = new Uint8Array(n), station = new Uint8Array(n);
  const unv = new Uint8Array(n), call = Uint32Array.from(sp.c);
  let s = 0;
  for (let i = 0; i < n; i++) {
    s += sp.t[i];
    t[i] = start + s * 1000;
    loc[i] = sp.loc[i];
    const f = sp.f[i];
    band[i] = f >> 4; station[i] = (f >> 1) & 7; unv[i] = f & 1;
  }
  const locs = json.locs.map(([lon, lat, zone, ent, region]) =>
    ({ lon, lat, zone, ent, region, name: json.entities[ent] }));
  return {
    title: json.title, start, end,
    bands: json.bands, stations: json.stations, entities: json.entities, locs,
    points: [...locs.map(l => [l.lon, l.lat]), HOME], home: locs.length,
    t, loc, band, station, unv, call, nCalls: call.reduce((m, c) => Math.max(m, c + 1), 0),
  };
}

// keep[i] = 1 for the spots the antenna choice and the unverified setting show (the band filter is separate).
export function spotMask(data, antKey, unverified) {
  const want = new Set(antennaSet(antKey).stations);
  const on = data.stations.map(s => want.has(s));
  const keep = new Uint8Array(data.t.length);
  for (let i = 0; i < keep.length; i++) keep[i] = on[data.station[i]] && (unverified || !data.unv[i]) ? 1 : 0;
  return keep;
}

// The shown spots' times (ascending) and the first time each CQ zone, DXCC entity and call was heard, under keep
// and a band index (-1: all bands): the HUD counts and the trend charts are binary searches in these.
export function cumulative(data, keep, band = -1) {
  const times = [], zoneT = [], entT = [], callT = [];
  const zone = new Uint8Array(ZONES + 1), ent = new Uint8Array(data.entities.length), call = new Uint8Array(data.nCalls);
  for (let i = 0; i < data.t.length; i++) {
    if (!keep[i] || (band >= 0 && data.band[i] !== band)) continue;
    const ti = data.t[i], l = data.locs[data.loc[i]];
    times.push(ti);
    if (!zone[l.zone]) { zone[l.zone] = 1; zoneT.push(ti); }
    if (!ent[l.ent]) { ent[l.ent] = 1; entT.push(ti); }
    if (!call[data.call[i]]) { call[data.call[i]] = 1; callT.push(ti); }
  }
  return { times: Float64Array.from(times), zones: Float64Array.from(zoneT), entities: Float64Array.from(entT),
    calls: Float64Array.from(callT) };
}

// Counts up to t (inclusive): spots, distinct zones, entities and calls.
export const countsAt = (cum, t) => ({
  spots: bound(cum.times, t, true), zones: bound(cum.zones, t, true), entities: bound(cum.entities, t, true),
  calls: bound(cum.calls, t, true),
});

// A cumulative series of sorted times on bins of binMs from start to end: n[k] = the count up to start + k * binMs.
export function cumulativeSeries(times, start, end, binMs) {
  const n = new Uint32Array(Math.ceil((end - start) / binMs) + 1);
  for (let k = 0; k < n.length; k++) n[k] = bound(times, Math.min(start + k * binMs, end), true);
  return n;
}

// The replay's clock over the window [start, end] (epoch ms): the whole window plays in SPEEDS[speedKey] of real
// time. toFrac / fromFrac map a time to the scrubber's 0-1 and back; elapsed(t) is contest ms since the start.
export function makeTimeline(start, end, speedKey) {
  const key = SPEEDS[speedKey] ? speedKey : DEFAULT_SPEED;
  const span = end - start, rate = span / SPEEDS[key]; // contest ms per real ms
  const clamp = (x, lo, hi) => Math.min(Math.max(x, lo), hi);
  return {
    speed: key, start, end,
    elapsed: t => t - start,
    toFrac: t => clamp((t - start) / span, 0, 1),
    fromFrac: f => start + clamp(f, 0, 1) * span,
    advance: (t, dt) => Math.min(t + Math.min(dt, MAX_DT_MS) * rate, end),
    step: (t, dir) => clamp(t + (dir < 0 ? -STEP_MS : STEP_MS), start, end),
  };
}

// First index with t[i] >= x (strict=false) or t[i] > x (strict=true).
function bound(ts, x, strict) {
  let lo = 0, hi = ts.length;
  while (lo < hi) {
    const m = (lo + hi) >>> 1;
    if (strict ? ts[m] <= x : ts[m] < x) lo = m + 1; else hi = m;
  }
  return lo;
}

// [i0, i1): the spots whose age at t is in [0, fadeMs].
export function visibleRange(data, t, fadeMs = DEFAULT_FADE_MIN * 60000) {
  return [bound(data.t, t - fadeMs, false), bound(data.t, t, true)];
}

export function lineState(ageActiveMs, fadeMs = DEFAULT_FADE_MIN * 60000) {
  const grow = Math.min(Math.max(ageActiveMs / (GROW_FRAC * fadeMs), 0), 1);
  const alpha = Math.min(Math.max(START_ALPHA * (1 - ageActiveMs / fadeMs), 0), START_ALPHA);
  return { grow, alpha };
}

// A contact's endpoint dots linger DOT_FADE_MULT times as long as its line: born at START_ALPHA, fading linearly to 0
// at DOT_FADE_MULT * fadeMs.
export const DOT_FADE_MULT = 2;
export function dotAlpha(ageActiveMs, fadeMs = DEFAULT_FADE_MIN * 60000) {
  return Math.min(Math.max(START_ALPHA * (1 - ageActiveMs / (DOT_FADE_MULT * fadeMs)), 0), START_ALPHA);
}

// Place fills (the inset's counties, the main map's states, provinces and DXCC entities): "active recently", over
// FILL_FADE_MULT times the line fade (45 active minutes by default). Each contact's weight eases in over
// FILL_EASE_MS (smoothstep, so a new contact never steps the fill) and then falls linearly to 0 at the fill fade;
// a place's level is 1 - exp(-sum / FILL_S0) of its contacts' weights, so one contact lights it to about 70% of
// the cap and busier places grow gently toward it.
export const FILL_FADE_MULT = 3, FILL_EASE_MS = 60000, FILL_S0 = 0.83;
export function fillEase(ageActiveMs) {
  const x = Math.min(Math.max(ageActiveMs / FILL_EASE_MS, 0), 1);
  return x * x * (3 - 2 * x);
}
export function fillWeight(ageActiveMs, fillFadeMs = FILL_FADE_MULT * DEFAULT_FADE_MIN * 60000) {
  if (!(ageActiveMs >= 0) || ageActiveMs >= fillFadeMs) return 0;
  return fillEase(ageActiveMs) * (1 - ageActiveMs / fillFadeMs);
}
export const fillLevel = sum => (sum > 0 ? 1 - Math.exp(-sum / FILL_S0) : 0);

// The sum of fillWeight over one place's contacts with row < i1, from its index: row (ascending), tau (their active
// times, non-decreasing) and pre (prefix sums of tau, length + 1). Two binary searches and the few contacts still
// easing in, instead of a scan of the window: sum over (now - F, now] of (1 - age / F) = n - (n * now - sum tau) / F.
export function fillSum({ row, tau, pre }, now, i1, fillFadeMs) {
  let lo = 0, hi = row.length;
  while (lo < hi) { const m = (lo + hi) >>> 1; if (row[m] < i1) lo = m + 1; else hi = m; }
  const j1 = lo;
  lo = 0;
  while (lo < hi) { const m = (lo + hi) >>> 1; if (tau[m] <= now - fillFadeMs) lo = m + 1; else hi = m; }
  const j0 = lo, n = j1 - j0;
  if (n <= 0) return 0;
  let sum = n - (n * now - (pre[j1] - pre[j0])) / fillFadeMs;
  for (let j = j1 - 1; j >= j0 && now - tau[j] < FILL_EASE_MS; j--) {
    const age = now - tau[j];
    sum += (age < 0 ? -1 : fillEase(age) - 1) * (1 - age / fillFadeMs); // a contact not yet reached weighs 0
  }
  return Math.max(0, sum);
}

export function histogram(times, start, end, binMs) {
  const bins = new Uint32Array(Math.max(1, Math.ceil((end - start) / binMs)));
  for (const t of times) bins[Math.min(Math.floor((t - start) / binMs), bins.length - 1)]++;
  return bins;
}

export function parseParams(search) {
  const q = new URLSearchParams(search);
  const flag = (k, d) => (q.get(k) === '0' ? false : q.get(k) === '1' ? true : d);
  const tm = q.get('t') && q.get('t').replace(' ', '+'); // unescaped + decodes as a space
  const tv = tm && /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)?$/.test(tm)
    ? Date.parse(/(Z|[+-]\d\d:\d\d)$/.test(tm) ? tm : tm + 'Z') : NaN;
  const sp = q.get('speed'), has = (o, k) => Object.prototype.hasOwnProperty.call(o, k || '');
  return {
    speed: has(SPEEDS, sp) ? sp : DEFAULT_SPEED,
    loop: flag('loop', true),
    autoplay: flag('autoplay', true),
    t: Number.isNaN(tv) ? null : tv,
    perf: q.get('perf') === '1',
    efill: q.get('efill') !== '0', // the entity fills (?efill=0 turns them off)
    band: has(BAND_COLORS, q.get('band')) ? q.get('band') : null,
    ant: ANTENNAS.some(a => a.key === q.get('ant')) ? q.get('ant') : 'all',
    unverified: flag('unverified', false), // unverified spots too (?unverified=1)
    fade: /^\d{1,2}$/.test(q.get('fade') || '') && +q.get('fade') >= 1 && +q.get('fade') <= 30
      ? +q.get('fade') : DEFAULT_FADE_MIN,
    proj: ['merc', 'azi'].includes(q.get('proj')) ? q.get('proj') : 'globe',
    grid: flag('grid', true), // the map's grid (on unless ?grid=0)
    theme: q.get('theme') === 'light' || q.get('theme') === 'dark' ? q.get('theme') : null, // null: follow the system
  };
}
