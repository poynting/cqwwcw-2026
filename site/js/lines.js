// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Justin McAllister K5EM
// Spot lines: a great-circle line from K5EM (data.home) to each place heard on a band within the fade window,
// coloured by band. A place is heard many times on one band (every skimmer, every CQ), so it gets one line, as
// bright as its newest spot and fading out by that spot's age in contest time; its end dot lingers twice as long. Every
// place with recent spots (a US call area's states, a province, a DXCC entity) is filled with one highlight colour,
// over a longer window than the lines (replay-core fillWeight / fillLevel). Uses the global d3.
import { visibleRange, lineState, dotAlpha, bandColor, DEFAULT_FADE_MIN, FILL_FADE_MULT, fillSum, fillLevel } from './replay-core.js';

const LINE_W = 2.1, DOT_R = 2.5; // css px
const BUCKETS = 16, SUBS = 6;
const DOT_ALPHA = 0.8;       // end dots, source-over

// The theme's canvas colours, from CSS custom properties on <html> (css/app.css), re-read only when data-theme
// changes. placeFill: the activity fill of a place (dark: a slate blue a step above the land; light: a muted grey
// tint). fillMax: cap on a place's fill alpha. blend: line compositing ("lighter" glows on dark land; on light land
// it washes out, so the light theme uses source-over). night: the night overlay's rgb and alpha per ring.
const DEFAULTS = { placeFill: '#3a5f86', fillMax: 0.3, blend: 'lighter', nightRgb: '0, 2, 10', nightAlpha: 0.045,
  light: false };
let themeKey, themeVals = DEFAULTS;
export function themeVars() {
  if (typeof document === 'undefined') return DEFAULTS;
  const root = document.documentElement, key = root.getAttribute('data-theme');
  if (key === themeKey) return themeVals;
  themeKey = key;
  const cs = getComputedStyle(root), v = n => cs.getPropertyValue(n).trim();
  const num = (n, d) => (Number.isFinite(parseFloat(v(n))) ? parseFloat(v(n)) : d);
  themeVals = {
    placeFill: v('--place-fill') || DEFAULTS.placeFill,
    fillMax: num('--place-fill-max', DEFAULTS.fillMax),
    blend: v('--line-blend') === 'source-over' ? 'source-over' : 'lighter',
    nightRgb: v('--night-rgb') || DEFAULTS.nightRgb,
    nightAlpha: num('--night-alpha', DEFAULTS.nightAlpha),
    light: key === 'light', // the band colours' light-theme variants
  };
  return themeVals;
}

// data: decodeSpots(). opts.fadeMs: the fade window in contest ms. opts.entities: per loc, the feature filled while
// the loc has recent spots, or null; opts.entityFill: false turns the fills off (?efill=0).
export function createLineLayer(view, data, { fadeMs = DEFAULT_FADE_MIN * 60000, entities = null, entityFill = true } = {}) {
  const nLoc = data.locs.length, nBand = Math.max(1, data.bands.length), home = data.home;
  const ll = data.points, nPt = ll.length;
  const colorsDark = data.bands.map(b => bandColor(b)), colorsLight = data.bands.map(b => bandColor(b, 'light'));
  let colors = colorsDark;
  const feat = entityFill && entities ? entities : data.locs.map(() => null);
  // The fills are per shape, not per place: every station in a call area, province or entity shares its fill. A
  // shape is one feature object (app.js gives the places of a shape the same object); groupOf[loc] is its index.
  const shapes = [], groupOf = new Int32Array(nLoc).fill(-1);
  {
    const seen = new Map();
    feat.forEach((f, loc) => {
      if (!f) return;
      if (!seen.has(f)) { seen.set(f, shapes.length); shapes.push(f); }
      groupOf[loc] = seen.get(f);
    });
  }
  const nShape = shapes.length;
  const nSlots = nBand * BUCKETS * SUBS;
  const interps = new Map();
  const interp = b => {
    let f = interps.get(b);
    if (!f) interps.set(b, (f = d3.geoInterpolate(ll[home], ll[b])));
    return f;
  };

  // Frame state. The arc cache holds Path2Ds in unzoomed projection coordinates; it is rebuilt only when the view is
  // resized or reprojected (a new projection object, or a globe rotation: view.projectionVersion), never on zoom or
  // pan. While the globe is rotating (view.rotating) every line is drawn uncached through the paint() geoPath, and
  // the cache refills once the rotation stops. pts: each point projected, or null on the globe's far side.
  const S = {
    proj: null, ver: -1, live: false, w: 0, h: 0, cache: new Map(), pts: null, geo: null,
    groups: new Array(nSlots), grows: new Array(nSlots), used: [], growUsed: [],
    stamp: new Int32Array(nSlots), growStamp: new Int32Array(nSlots), frame: 0,
    dotA: new Float32Array(nPt), dotB: new Uint8Array(nPt), dotList: [],
    fillList: [], fills: new Map(), // fillList: the shapes filled this frame; fills: their Path2Ds
  };

  // Returns false when the view cannot be drawn (no projection yet, or hidden).
  function prepare() {
    const p = view.projection;
    if (!p || view.width < 2 || view.height < 2) return false;
    const ver = view.projectionVersion || 0;
    if (p !== S.proj || ver !== S.ver || view.width !== S.w || view.height !== S.h) {
      S.proj = p; S.ver = ver; S.w = view.width; S.h = view.height;
      S.cache.clear();
      S.fills.clear();
      S.geo = d3.geoPath(p); // built outside paint(), so it clips to the projection's base extent
      // A clip angle of 90 or less (the globe) hides the far hemisphere: no dots there.
      const ca = p.clipAngle ? p.clipAngle() : null, r = p.rotate();
      const centre = [-r[0], -r[1]], horizon = ca && ca <= 90 ? ca * Math.PI / 180 : Infinity;
      S.pts = ll.map(x => (horizon === Infinity || d3.geoDistance(x, centre) < horizon ? p(x) : null));
    }
    S.live = !!view.rotating;
    S.frame++;
    S.used.length = 0; S.growUsed.length = 0; S.dotList.length = 0; S.fillList.length = 0;
    return true;
  }

  function arc(b) {
    let p = S.cache.get(b);
    if (p === undefined) {
      const d = S.geo({ type: 'LineString', coordinates: [ll[home], ll[b]] });
      p = d ? new Path2D(d) : null;
      S.cache.set(b, p);
    }
    return p;
  }

  function dot(pt, alpha, band) {
    if (S.dotA[pt] === 0) S.dotList.push(pt);
    if (alpha >= S.dotA[pt]) { S.dotA[pt] = alpha; S.dotB[pt] = band; } // the newest (brightest) spot sets the colour
  }

  // da: the dots' alpha (they outlast the line, replay-core dotAlpha). A spot whose line has faded keeps its dot.
  function addLine(i, b, band, alpha, grow, da) {
    const bucket = Math.ceil(alpha * BUCKETS);
    if (bucket <= 0) {
      if (da > 0) dot(b, da, band);
      return;
    }
    const slot = (band * BUCKETS + bucket - 1) * SUBS + (i % SUBS);
    if (grow < 1 || S.live) { // growing, or the globe is rotating: drawn uncached
      let g = S.grows[slot];
      if (S.growStamp[slot] !== S.frame) {
        S.growStamp[slot] = S.frame;
        S.grows[slot] = g = [];
        S.growUsed.push(slot);
      }
      g.push(b, grow);
      if (grow >= 1) dot(b, da, band);
    } else {
      const p = arc(b);
      if (!p) return;
      let g = S.groups[slot];
      if (S.stamp[slot] !== S.frame) {
        S.stamp[slot] = S.frame;
        S.groups[slot] = g = new Path2D();
        S.used.push(slot);
      }
      g.addPath(p);
      dot(b, da, band);
    }
  }

  // Fill levels from a per-shape index (rebuilt when the timeline or a filter changes): each shape's spots (row,
  // active time) in time order with prefix sums of the times, so a frame needs two binary searches per shape
  // (replay-core fillSum), not a scan of the fill window.
  const fillFadeMs = FILL_FADE_MULT * fadeMs, level = new Float32Array(nShape);
  let fillIdx = null;
  function buildFillIndex() {
    const lists = Array.from({ length: nShape }, () => []);
    for (let i = 0; i < data.t.length; i++) {
      const g = groupOf[data.loc[i]];
      if (g >= 0 && shown(i)) lists[g].push(i);
    }
    fillIdx = lists.map(l => {
      if (!l.length) return null;
      const row = Int32Array.from(l), tau = Float64Array.from(l, i => act[i]), pre = new Float64Array(l.length + 1);
      for (let j = 0; j < l.length; j++) pre[j + 1] = pre[j] + tau[j];
      return { row, tau, pre };
    });
  }
  function fillLevels(now, i1) {
    for (let g = 0; g < nShape; g++) {
      const x = fillIdx[g];
      level[g] = 0;
      if (!x) continue;
      const v = fillLevel(fillSum(x, now, i1, fillFadeMs));
      if (v <= 0.002) continue;
      level[g] = v;
      S.fillList.push(g);
      fillPath(g); // built here, outside view.paint(): see fillPath
    }
  }
  // A shape's fill as a Path2D, cached per projection. It must be built outside view.paint(): paint() clips the
  // projection to the visible area while it runs, and a path built then would keep that cut (a country half on
  // screen at the first paint stays cut after a pan or zoom out).
  function fillPath(g) {
    let p = S.fills.get(g);
    if (p === undefined) {
      const d = S.geo(shapes[g]);
      p = d ? new Path2D(d) : null;
      S.fills.set(g, p);
    }
    return p;
  }

  // The fills, each shape once with its level's alpha, on their own canvas under the night overlay (which therefore
  // shades them too). Returns the number of fill calls.
  function drawFills(ctx, th) {
    let calls = 0;
    ctx.fillStyle = th.placeFill;
    for (const g of S.fillList) {
      const p = fillPath(g);
      if (!p) continue;
      ctx.globalAlpha = th.fillMax * level[g];
      ctx.fill(p);
      calls++;
    }
    ctx.globalAlpha = 1;
    return calls;
  }

  // Draws the collected frame; returns the number of stroke/fill calls.
  function draw() {
    let calls = 0;
    const ctx = view.linesCtx, th = themeVars();
    if (view.fillsCtx) view.paint(view.fillsCtx, () => { calls += drawFills(view.fillsCtx, th); });
    view.paint(ctx, (path, k) => {
      colors = th.light ? colorsLight : colorsDark;
      ctx.lineJoin = 'round';
      const bandOf = slot => Math.floor(slot / (BUCKETS * SUBS));
      const alphaOf = slot => Math.min(1, (Math.floor(slot / SUBS) % BUCKETS + 1) / BUCKETS);
      const growPath = slot => {
        const g = S.grows[slot];
        ctx.beginPath();
        for (let j = 0; j < g.length; j += 2) {
          const b = g[j];
          path({ type: 'LineString', coordinates: [ll[home], g[j + 1] >= 1 ? ll[b] : interp(b)(g[j + 1])] });
        }
      };
      ctx.lineWidth = LINE_W / k;
      ctx.globalCompositeOperation = th.blend;
      const style = slot => { ctx.strokeStyle = colors[bandOf(slot)]; ctx.globalAlpha = alphaOf(slot); };
      for (const slot of S.used) { style(slot); ctx.stroke(S.groups[slot]); calls++; }
      for (const slot of S.growUsed) { style(slot); growPath(slot); ctx.stroke(); calls++; }
      ctx.globalCompositeOperation = 'source-over';
      const r = DOT_R / k;
      const dotPath = pt => {
        const xy = S.pts[pt];
        if (!xy) return;
        ctx.moveTo(xy[0] + r, xy[1]);
        ctx.arc(xy[0], xy[1], r, 0, 2 * Math.PI);
      };
      calls += batched(ctx, S.dotList, S.dotA, S.dotB, dotPath, (band, a) => {
        ctx.fillStyle = colors[band]; ctx.globalAlpha = a * DOT_ALPHA; ctx.fill();
      });
      // K5EM: a ring in the text colour, so home reads on every theme.
      const hp = S.pts[home];
      if (hp) {
        ctx.globalAlpha = 1;
        ctx.strokeStyle = th.light ? '#1a1a18' : '#ffffff';
        ctx.lineWidth = 1.6 / k;
        ctx.beginPath();
        ctx.arc(hp[0], hp[1], 4 / k, 0, 2 * Math.PI);
        ctx.stroke();
        calls++;
      }
      ctx.globalAlpha = 1;
    });
    for (const pt of S.dotList) S.dotA[pt] = 0;
    return calls;
  }

  // Groups points by (band, alpha bucket): one path and one finish() per group.
  function batched(ctx, list, A, B, add, finish) {
    const groups = new Map();
    for (const pt of list) {
      const key = B[pt] * BUCKETS + Math.ceil(A[pt] * BUCKETS) - 1;
      if (A[pt] <= 0) continue;
      let g = groups.get(key);
      if (!g) groups.set(key, (g = []));
      g.push(pt);
    }
    for (const [key, pts] of groups) {
      const band = Math.floor(key / BUCKETS), a = (key % BUCKETS + 1) / BUCKETS;
      ctx.beginPath();
      for (const pt of pts) add(pt);
      finish(band, a);
    }
    return groups.size;
  }

  // keep: spotMask() (antenna choice and unverified setting), or null for every spot; only: the band index to show,
  // or -1 for all bands. Per (place, band) this frame: the newest spot's row, alpha and dot alpha, and the longest
  // grow of its spots whose lines are still showing (so a line already drawn does not grow again, while a new line
  // after an older one has faded does).
  let tl = null, act = null, keep = null, only = -1;
  const pairRow = new Int32Array(nLoc * nBand).fill(-1), pairA = new Float32Array(nLoc * nBand);
  const pairGrow = new Float32Array(nLoc * nBand), pairDa = new Float32Array(nLoc * nBand), pairs = [];
  const shown = i => (!keep || keep[i]) && (only < 0 || data.band[i] === only);
  // lines: spots drawn this frame (after every filter); bandCounts[k]: spots on data.bands[k] within the fade window
  // (after the antenna filter, before the band filter).
  const stats = { lines: 0, strokes: 0, ms: 0, bandCounts: new Uint32Array(nBand), fills: 0 };

  function render(t, timeline) {
    const t0 = performance.now();
    if (timeline !== tl) { tl = timeline; act = Float64Array.from(data.t, x => timeline.elapsed(x)); fillIdx = null; }
    if (!fillIdx) buildFillIndex();
    const [i0, i1] = visibleRange(data, t, 2 * fadeMs); // the dots outlast the lines
    const now = timeline.elapsed(t);
    const counts = stats.bandCounts;
    counts.fill(0);
    let drawn = 0;
    if (!prepare()) { stats.ms = performance.now() - t0; return; }
    pairs.length = 0;
    for (let i = i0; i < i1; i++) {
      if (keep && !keep[i]) continue;
      const age = now - act[i];
      const { grow, alpha } = lineState(age, fadeMs), da = dotAlpha(age, fadeMs);
      if (da <= 0) continue;
      const band = data.band[i];
      if (alpha > 0) counts[band]++;
      if (only >= 0 && band !== only) continue;
      if (alpha > 0) drawn++;
      const k = data.loc[i] * nBand + band; // rows come in time order: a later one is newer
      if (pairRow[k] < 0) { pairs.push(k); pairGrow[k] = 0; }
      pairRow[k] = i; pairA[k] = alpha; pairDa[k] = da;
      if (alpha > 0 && grow > pairGrow[k]) pairGrow[k] = grow;
    }
    for (const k of pairs) {
      addLine(pairRow[k], Math.floor(k / nBand), k % nBand, pairA[k], pairGrow[k], pairDa[k]);
      pairRow[k] = -1;
    }
    if (!S.live) fillLevels(now, i1); // the fills pause while the globe turns (their paths rebuild)
    stats.strokes = draw();
    stats.lines = drawn;
    stats.ms = performance.now() - t0;
  }

  // band: a band name in data.bands, or null for all; mask: spotMask() or null.
  function setFilter(band, mask) {
    const o = band ? data.bands.indexOf(band) : -1;
    if (o !== only || mask !== keep) { only = o; keep = mask; fillIdx = null; }
  }

  return { render, stats, setFilter };
}
