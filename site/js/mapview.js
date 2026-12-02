// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Justin McAllister K5EM
// The map view: rotated Mercator, azimuthal equidistant centred on K5EM, or an orthographic globe. It is an SVG
// basemap (one <g> moved by the zoom transform, non-scaling strokes) under three canvases (fills, night, lines) that
// callers redraw through view.paint() whenever view.onChange fires. Uses the globals d3 and topojson.
import { HOME } from './replay-core.js';

const [HOME_LON, HOME_LAT] = HOME;
// The fit box's corners and edges, sampled every 5 degrees: in the azimuthal projection the box is curved, so its
// corners alone do not bound it.
const fitBox = (w, e, s, n) => {
  const pts = [[w, s], [e, s], [w, n], [e, n]];
  for (let x = w; x <= e; x += 5) pts.push([x, s], [x, n]);
  for (let y = s; y <= n; y += 5) pts.push([w, y], [e, y]);
  return { type: 'MultiPoint', coordinates: pts };
};
// Longitude east of home's meridian, -180..180: Mercator (centred on home) is cut where it reaches +-180.
const fromHome = ([lon]) => ((lon - HOME_LON) % 360 + 540) % 360 - 180;
// A region across Mercator's cut (points more than 90 degrees both east and west of home) keeps the side spanning
// more longitude (AS: all but the Middle East).
function mercSide(pts) {
  const east = pts.filter(q => fromHome(q) > 90), west = pts.filter(q => fromHome(q) < -90);
  if (!east.length || !west.length) return pts;
  const span = s => d3.max(s, fromHome) - d3.min(s, fromHome);
  return span(east) >= span(west) ? pts.filter(q => fromHome(q) >= -90) : pts.filter(q => fromHome(q) <= 90);
}
// The centre of points on the sphere (weights: per point, default 1), as [lon, lat]; null for an empty or balanced set.
function sphereMean(pts, wgt = []) {
  let X = 0, Y = 0, Z = 0;
  pts.forEach(([lo, la], i) => {
    const w = wgt[i] || 1, l = lo * Math.PI / 180, f = la * Math.PI / 180;
    X += w * Math.cos(f) * Math.cos(l); Y += w * Math.cos(f) * Math.sin(l); Z += w * Math.sin(f);
  });
  return Math.hypot(X, Y, Z) > 1e-9 ? [Math.atan2(Y, X) * 180 / Math.PI, Math.atan2(Z, Math.hypot(X, Y)) * 180 / Math.PI] : null;
}
const MAIN_CORNERS = fitBox(-170, -50, 15, 72);
// Portrait screens are width-limited: fit a narrower box (Anchorage to the US east coast) so North America is
// larger, and centre it below the HUD.
const PORTRAIT_CORNERS = fitBox(-152, -62, 17, 68);
// Azi on landscape screens also fits western Europe (over the pole from home), so the polar paths to Europe are in
// the first view. Portrait keeps PORTRAIT_CORNERS: its framing already reaches Europe.
const AZI_MAIN_CORNERS = { type: 'MultiPoint',
  coordinates: [...MAIN_CORNERS.coordinates, [-8, 49], [0, 48], [10, 50], [14, 54]] };
const MERC_N = 80, MERC_S = -72, AZI_CLIP = 179.9;
// The globe's default view: centred on 37N 72W, over the western Atlantic, so home, the US, the paths over the pole to
// Europe and South America are all on the front hemisphere; the whole globe fills the view.
const GLOBE_ROT = [72, -37, 0];
// "All" on the globe: the centre within GLOBE_ALL_NEAR_DEG of the places' spot-weighted centre, and the places shown
// within GLOBE_ALL_MAX_DEG of it.
const GLOBE_ALL_NEAR_DEG = 15, GLOBE_ALL_MAX_DEG = 80;
// Zoom-to regions, as the points a zoom-to fits: NA and EU a lon/lat box's edges; AF, AS, OC and SA the outline of the
// stations heard there (cty.dat's continents, so OC includes Hawaii; a few misplaced or one-spot places left out).
const REGIONS = {
  na: MAIN_CORNERS.coordinates,
  eu: fitBox(-11, 35, 35, 71).coordinates,
  af: [[-5.3, 35.9], [-17, 32.8], [-25, 16.9], [-9.5, 6.4], [-5.7, -16], [18.4, -33.9], [29.2, -26.5], [57.7, -20.1],
    [45.3, 2], [18.2, 15.8]],
  as: [[27.8, 39.9], [33, 35], [58.5, 23.6], [76, 11], [101.7, 2.7], [108.2, 10.9], [121.5, 25], [130, 32],
    [143.2, 43], [143.1, 47], [101.6, 56.2], [65.5, 57.1]],
  oc: [[105.6, -10.5], [120.5, 18.2], [145.8, 15.2], [-158, 21.4], [-155, 19.5], [-171.7, -2.8], [-175.2, -21.2],
    [171, -45.1], [147, -42.7], [115.9, -32]],
  sa: [[-91.1, -0.8], [-80, -2.7], [-77, -12.2], [-73.5, -43.1], [-67.5, -45.8], [-54, -34.9], [-35.3, -7.5],
    [-52.3, 5.8], [-61.5, 10.3], [-70, 12.6]],
};
// A region on the globe is seen from straight above its centre (GLOBE_CENTRE's [lon, lat] where given, else the
// middle of its points), and fitted to the free area.
// NA: the contiguous USA's centre; SA: the continent's middle (the stations' mean sits north, in the Caribbean).
const GLOBE_CENTRE = { na: [-98.6, 39.8], sa: [-65, -15] };
// A region's zoom-to (not All) shows it at this fraction of its tightest fit, so the paths round it stay in view.
const REGION_ZOOM = 0.7;
// The projections, unfitted: 'merc' (rotated Mercator), 'azi' (azimuthal equidistant from home) and
// 'globe' (orthographic, the back hemisphere clipped away).
const PROJECTIONS = {
  merc: () => d3.geoMercator().rotate([-HOME_LON, 0]),
  azi: () => d3.geoAzimuthalEquidistant().rotate([-HOME_LON, -HOME_LAT]).clipAngle(AZI_CLIP),
  globe: () => d3.geoOrthographic().rotate(GLOBE_ROT).clipAngle(90),
};
const MAX_K = 12, GLOBE_MAX_K = 8;

// The grid (on by default; as cwskimviz's map): a 15-degree lat/long graticule on the Mercator and the
// globe; on the azimuthal, range rings round home (every 1,000 mi for en-US/GB browsers, else 2,000 km) and bearing
// lines every 30 degrees. gridGeometry returns the lines (GeoJSON) and the labels ([lon, lat], text, anchor).
const R_KM = 6371.0088, RAD = Math.PI / 180;
const GRID_UNITS = { km: { km: 1, ring: 2000 }, mi: { km: 1.609344, ring: 1000 } };
const gridUnits = () => (/^en-(US|GB|LR|MM)$/.test((typeof navigator !== 'undefined' && navigator.language) || '') ? 'mi' : 'km');
// The point dist radians from [lon, lat] on the initial bearing deg (degrees from north).
function destination([lon, lat], deg, dist) {
  const p1 = lat * RAD, b = deg * RAD;
  const p2 = Math.asin(Math.sin(p1) * Math.cos(dist) + Math.cos(p1) * Math.sin(dist) * Math.cos(b));
  const l2 = lon * RAD + Math.atan2(Math.sin(b) * Math.sin(dist) * Math.cos(p1), Math.cos(dist) - Math.sin(p1) * Math.sin(p2));
  return [((l2 / RAD + 540) % 360) - 180, p2 / RAD];
}
const ns = lat => (lat > 0 ? `${lat}°N` : lat < 0 ? `${-lat}°S` : '0°');
const ew = lon => (lon > 0 && lon < 180 ? `${lon}°E` : lon < 0 ? `${-lon}°W` : lon === 0 ? '0°' : '180°');
function gridGeometry(kind, units = gridUnits()) {
  const home = [HOME_LON, HOME_LAT];
  if (kind !== 'azi') {
    const lines = d3.geoGraticule().step([15, 15]).extentMinor([[-180, -75.01], [180, 75.01]])();
    // Labels: latitudes along a meridian and longitudes along a parallel (the view picks where; see placeGrid).
    const lats = [], lons = [];
    for (let lat = -75; lat <= 75; lat += 15) lats.push(lat);
    for (let lon = -180; lon < 180; lon += 15) lons.push(lon);
    return { lines, lats, lons, labels: [] };
  }
  const U = GRID_UNITS[units], rings = [], labels = [];
  for (let n = U.ring; n * U.km < 20000; n += U.ring) {
    const d = n * U.km / R_KM;
    rings.push(d3.geoCircle().center(home).radius(d / RAD).precision(2)().coordinates);
    labels.push([destination(home, 0, d), `${n.toLocaleString('en-US')} ${units}`, 'start', 3, -3]);
  }
  const spokes = [];
  for (let b = 0; b < 360; b += 30) {
    spokes.push([home, destination(home, b, Math.PI / 2), destination(home, b, Math.PI * 0.995)]);
    labels.push([destination(home, b, Math.PI * 0.93), `${b}°`, 'middle', 0, 3]);
  }
  return {
    lines: { type: 'GeometryCollection', geometries: [
      { type: 'MultiLineString', coordinates: rings.flat() }, { type: 'MultiLineString', coordinates: spokes }] },
    lats: [], lons: [], labels,
  };
}
// The globe is "rotating" from the first rotation of a gesture until it ends, or ROT_IDLE_MS after the last rotation
// if that is later: meanwhile the basemap is coarse and the line layer draws uncached; then both go back to full
// detail and the arc cache is rebuilt once.
const ROT_IDLE_MS = 120;
const FIT_PAD = 12;
// Azi's default view, once setAllPoints() has given the places: home in the middle, at the largest zoom that shows
// every station heard, clear of the HUD (aziSpotFit).
const AZI_MARGIN = 0.96; // that fit's scale times this, so the farthest dots sit just inside the view, not on its edge
const HINT_TEXT = 'Ctrl + scroll to zoom · two fingers on touch';
const SPHERE = { type: 'Sphere' };
// Thinning tolerances (degrees) for the globe's basemap while it rotates, coarsest first.
const THIN_LEVELS = [0.4, 0.2, 0.1, 0.05, 0.025];

// A copy of a GeoJSON object with each line or ring thinned: a vertex is kept only once it is tol degrees (east-west
// distance scaled by cos(lat)) from the last kept one; the ends are always kept. A ring is dropped when it is left
// with fewer than 4 points or when thinning flipped its orientation (on the sphere a small ring wound the other way
// is the rest of the world: d3 would fill the whole hemisphere); a polygon whose outer ring goes is dropped.
const inverted = ring => d3.geoArea({ type: 'Polygon', coordinates: [ring] }) > 2 * Math.PI;
const origInverted = new WeakMap(); // the original rings' orientation, shared by all the levels
const wasInverted = ring => {
  let v = origInverted.get(ring);
  if (v === undefined) origInverted.set(ring, (v = inverted(ring)));
  return v;
};
function thin(obj, tol) {
  const t2 = tol * tol, RAD = Math.PI / 180;
  const line = (cs, ring) => {
    const n = cs.length;
    if (n <= 2) return ring ? null : cs;
    const out = [cs[0]];
    let [px, py] = cs[0];
    for (let i = 1; i < n - 1; i++) {
      const [x, y] = cs[i], dx = (x - px) * Math.cos(y * RAD), dy = y - py;
      if (dx * dx + dy * dy >= t2) { out.push(cs[i]); px = x; py = y; }
    }
    out.push(cs[n - 1]);
    if (!ring) return out;
    return out.length < 4 || inverted(out) !== wasInverted(cs) ? null : out;
  };
  const poly = rs => {
    const outer = line(rs[0], true);
    return outer ? [outer, ...rs.slice(1).map(r => line(r, true)).filter(Boolean)] : null;
  };
  const geom = g => {
    if (!g) return g;
    switch (g.type) {
      case 'LineString': return { type: g.type, coordinates: line(g.coordinates, false) };
      case 'MultiLineString': return { type: g.type, coordinates: g.coordinates.map(l => line(l, false)) };
      case 'Polygon': { const c = poly(g.coordinates); return c ? { type: g.type, coordinates: c } : null; }
      case 'MultiPolygon': return { type: g.type, coordinates: g.coordinates.map(poly).filter(Boolean) };
      case 'GeometryCollection': return { type: g.type, geometries: g.geometries.map(geom).filter(Boolean) };
      default: return g;
    }
  };
  if (obj.type === 'FeatureCollection') {
    return { type: obj.type, features: obj.features.map(f => ({ type: 'Feature', properties: f.properties, geometry: geom(f.geometry) })) };
  }
  if (obj.type === 'Feature') return { type: 'Feature', properties: obj.properties, geometry: geom(obj.geometry) };
  return geom(obj);
}
let hintShown = false; // the embedded-gesture hint shows once per page, on the first blocked gesture of any view

export async function loadGeo(base = 'geo/') {
  const get = async f => {
    const r = await fetch(base + f);
    if (!r.ok) throw new Error(`${f}: HTTP ${r.status}`);
    return r.json();
  };
  const [world, lakes, admin1, glaciers] = await Promise.all([
    get('countries-50m-2.0.2.json'), get('lakes-50m-v5.1.2.json'), get('admin1-us-ca.json'),
    get('glaciers-110m-v5.1.2.json').catch(() => null), // light theme's land cover hint; the map works without it
  ]);
  return {
    land: topojson.feature(world, world.objects.land),
    borders: topojson.mesh(world, world.objects.countries, (a, b) => a !== b),
    countries: topojson.feature(world, world.objects.countries),
    lakes,
    glaciers,
    admin1,
    admin1Lines: interiorLines(admin1),
  };
}

// The edges shared by two state/province polygons (their common borders, not coasts), as one MultiLineString.
// Natural Earth admin-1 polygons share identical vertices along common borders, so a segment that occurs twice
// is interior.
function interiorLines(fc) {
  const rings = [];
  for (const f of fc.features) {
    const g = f.geometry;
    const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
    for (const p of polys) for (const r of p) rings.push(r);
  }
  const key = (a, b) => (a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]))
    ? `${a[0]},${a[1]},${b[0]},${b[1]}` : `${b[0]},${b[1]},${a[0]},${a[1]}`;
  const count = new Map();
  for (const r of rings) {
    for (let i = 0; i + 1 < r.length; i++) {
      const k = key(r[i], r[i + 1]);
      count.set(k, (count.get(k) || 0) + 1);
    }
  }
  const lines = [], done = new Set();
  for (const r of rings) {
    let run = null;
    for (let i = 0; i + 1 < r.length; i++) {
      const k = key(r[i], r[i + 1]);
      if (count.get(k) >= 2 && !done.has(k)) {
        done.add(k);
        if (!run) { run = [r[i]]; lines.push(run); }
        run.push(r[i + 1]);
      } else run = null;
    }
  }
  return { type: 'MultiLineString', coordinates: lines };
}

const el = (tag, cls, parent) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  parent.append(e);
  return e;
};

function showHintOnce(hintEl) {
  if (hintShown) return;
  hintShown = true;
  hintEl.textContent = HINT_TEXT;
  hintEl.classList.add('show');
  setTimeout(() => hintEl.classList.remove('show'), 2000);
}

// The map. geo: loadGeo()'s layers. embedded: in an iframe (a plain wheel or one-finger drag scrolls the host page).
// hud: a function returning the HUD's box in the container's coordinates (the fits and zoom-to keep clear of it, and
// grid labels under it are hidden). proj: 'merc', 'azi' or 'globe'; view.setProjection() switches it.
export function createMapView(container, { geo, embedded = false, hud = null, proj: projKind = 'globe' } = {}) {
  if (!Object.prototype.hasOwnProperty.call(PROJECTIONS, projKind)) projKind = 'globe';
  const cbs = new Set();
  container.classList.add('mv');

  const svg = d3.select(container).append('svg').attr('class', 'mv-base').attr('aria-hidden', 'true');
  const g = svg.append('g');
  // The place fills' canvas sits under the night overlay (so night shades them) and the lines.
  const fillsC = el('canvas', 'mv-fills', container), fillsCtx = fillsC.getContext('2d');
  const nightC = el('canvas', 'mv-night', container), linesC = el('canvas', 'mv-lines', container);
  const nightCtx = nightC.getContext('2d'), linesCtx = linesC.getContext('2d');

  const layers = [['mv-sphere', SPHERE], ['mv-land', geo.land], ['mv-glacier', geo.glaciers], ['mv-lake', geo.lakes],
    ['mv-grid', { type: 'Sphere' }], ['mv-admin', geo.admin1Lines], ['mv-border', geo.borders]];
  const paths = layers.filter(([, obj]) => obj).map(([cls, obj]) => [g.append('path').attr('class', cls), obj]);
  // The grid layer's lines follow the projection and the on/off setting (drawBase uses them, never a thinned copy).
  const gridIdx = layers.filter(([, obj]) => obj).findIndex(([cls]) => cls === 'mv-grid');
  let gridOn = false, grid = null;
  const gridLabelG = svg.append('g').attr('class', 'mv-grid-labels');
  function buildGrid() {
    grid = gridOn ? gridGeometry(projKind) : null;
    gridLabelG.selectAll('text').remove();
    if (!grid) return;
    const mk = (cls, text, anchor) => gridLabelG.append('text').attr('class', cls).attr('text-anchor', anchor).text(text);
    grid.nodes = grid.labels.map(([ll, text, anchor, dx, dy]) => ({ ll, dx, dy, node: mk('mv-grid-label', text, anchor) }));
    grid.latNodes = grid.lats.map(lat => ({ lat, node: mk('mv-grid-label', ns(lat), 'start') }));
    grid.lonNodes = grid.lons.map(lon => ({ lon, node: mk('mv-grid-label', ew(lon), 'middle') }));
  }
  // Grid labels in screen space. Azimuthal: each at its point. Mercator: latitudes at the right edge and longitudes
  // at the top edge. Globe: latitudes along the meridian through the disc's centre and longitudes along a parallel
  // south of it (they move as it turns). Labels behind the globe, off the view or under the HUD are hidden.
  function placeGrid() {
    if (!grid || !proj) return;
    const hb = hud ? hud() : null;
    // and the page's corner controls (the theme toggle, the zoom-to and projection buttons), in view coordinates
    const cr = container.getBoundingClientRect();
    const ctl = [...document.querySelectorAll('#theme-toggle, #main-tools > *')].map(e => e.getBoundingClientRect())
      .map(r => ({ left: r.left - cr.left, right: r.right - cr.left, top: r.top - cr.top, bottom: r.bottom - cr.top }));
    // a label's box (about 6 px a character, 10 px tall) against those boxes
    const blocked = (x, y, node) => {
      const w = 6 * node.text().length, anc = node.attr('text-anchor');
      const l = anc === 'end' ? x - w : anc === 'middle' ? x - w / 2 : x;
      return [hb, ...ctl].some(o => o && o.right > 0 && l < o.right + 3 && l + w > o.left - 3 && y > o.top - 3 && y - 10 < o.bottom + 3);
    };
    const put = (node, ll, dx, dy, fixX = null, fixY = null) => {
      let p = null;
      if (!isGlobe() || d3.geoDistance(ll, [-rot[0], -rot[1]]) < Math.PI / 2 - 0.05) p = proj(ll);
      if (p) p = transform.apply(p);
      let x = p ? (fixX ?? p[0]) + dx : 0, y = p ? (fixY ?? p[1]) + dy : 0;
      const show = p && x > 2 && x < W - 2 && y > 10 && y < H - 2 && !blocked(x, y, node);
      node.attr('x', x.toFixed(1)).attr('y', y.toFixed(1)).attr('display', show ? null : 'none');
    };
    for (const l of grid.nodes) put(l.node, l.ll, l.dx, l.dy);
    if (projKind === 'merc') {
      const mid = transform.invert([W / 2, H / 2]), c = proj.invert(mid) || [HOME_LON, 0];
      for (const l of grid.latNodes) { l.node.attr('text-anchor', 'end'); put(l.node, [c[0], l.lat], -4, -3, W); }
      for (const l of grid.lonNodes) put(l.node, [l.lon, c[1]], 0, 0, null, 14);
    } else {
      const cl = -rot[0], ct = Math.max(-75, Math.min(75, -rot[1]));
      // longitudes along a parallel about 40 degrees south of the centre (not bunched up near the pole)
      const pl = Math.round(cl / 15) * 15 + 7.5, pt = Math.max(-67.5, Math.round((ct - 40) / 15) * 15 + 7.5);
      for (const l of grid.latNodes) put(l.node, [pl, l.lat], 0, -3);
      for (const l of grid.lonNodes) put(l.node, [l.lon, pt], 0, -3);
    }
  }
  buildGrid();
  let W = 0, H = 0, dpr = 1, proj = null, bounds = null, worldWidth = 0, worldK = 1, fitted = true;
  let transform = d3.zoomIdentity, raf = 0, internal = false;
  // Globe state: the rotation, a version bumped on every rotation (the line layer's cache key), whether the globe is
  // rotating, and the previous zoom event's transform (drags turn its translation deltas into rotation).
  let rot = GLOBE_ROT.slice(), rotVersion = 0, rotating = false, rotDirty = false, rotTimer = 0, prevT = d3.zoomIdentity;
  let resetAnim = 0, gesture = false, fitRot = GLOBE_ROT.slice(), globeWhole = { s: 1, c: [0, 0] };
  const isGlobe = () => projKind === 'globe';
  // The globe's shown transform: zoom scales about the disc's centre, which sits on screen at anchor.d from
  // anchor.k up (the default view: the projection's translate at k = 1; a zoom-to sets its own), and below anchor.k
  // slides to the whole-globe position, reached at k = worldK.
  let anchor = { k: 1, d: null };
  const discAt = k => {
    const c = proj ? proj.translate() : [0, 0], d = anchor.d || c;
    if (k >= anchor.k || anchor.k <= worldK) return d;
    const u = Math.min(1, (anchor.k - k) / (anchor.k - worldK));
    return [d[0] + (globeWhole.c[0] - d[0]) * u, d[1] + (globeWhole.c[1] - d[1]) * u];
  };
  const centred = k => {
    const [cx, cy] = proj ? proj.translate() : [0, 0], [dx, dy] = discAt(k);
    return d3.zoomIdentity.translate(dx - k * cx, dy - k * cy).scale(k);
  };

  // ---- zoom: the handler only stores the transform; one rAF applies it ----
  // On the globe, d3.zoom still tracks gestures, but its translation is not shown: a gesture's change in translation
  // becomes a change in rotation (yaw and pitch, pitch clamped to +-90), and the shown transform is the centred one at
  // the gesture's scale. So a drag turns the globe, and a wheel, double-click or pinch zooms toward the pointer by
  // turning it there. A zoom at the disc's centre (within half a pixel) only scales, so the projection, and the line layer's cache, stay
  // valid; internal transforms never rotate.
  // A touch gesture that moves the view (pan, pinch, globe rotate) is reported to the onTouchGesture listeners: true
  // at its first move, false when it ends. A tap that does not move, mouse and wheel gestures are not reported.
  let touchActive = false;
  const touchCbs = new Set();
  const zoom = d3.zoom()
    .on('zoom', ev => {
      const se = ev.sourceEvent;
      if (se && !internal && !touchActive && (se.type.startsWith('touch') || se.pointerType === 'touch')) {
        touchActive = true;
        for (const cb of touchCbs) cb(true);
      }
      if (isGlobe()) {
        const t = ev.transform, src = ev.sourceEvent;
        if (src && !internal && proj) {
          // How far the gesture moved the point that was under the disc's centre: a drag moves it by the pointer's
          // movement, a pinch centred on the disc not at all.
          const [cx, cy] = discAt(prevT.k);
          const wx = (cx - prevT.x) / prevT.k, wy = (cy - prevT.y) / prevT.k;
          const dx = t.k * wx + t.x - cx, dy = t.k * wy + t.y - cy;
          const deg = 180 / Math.PI / (proj.scale() * t.k);
          if (resetAnim) { cancelAnimationFrame(resetAnim); resetAnim = 0; }
          if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) setRotation([rot[0] + dx * deg, rot[1] - dy * deg, 0]);
        }
        prevT = t;
        transform = centred(t.k);
      } else {
        transform = ev.transform;
        if (projKind === 'merc') zoom.translateExtent(extentAt(transform.k));
      }
      if (ev.sourceEvent && !internal) fitted = false;
      if (!raf) raf = requestAnimationFrame(apply);
    })
    // A drag that pauses with the pointer still down stays "rotating" (coarse basemap, uncached lines) until it ends.
    .on('start', ev => { if (ev.sourceEvent) gesture = true; })
    .on('end', () => {
      if (touchActive) { touchActive = false; for (const cb of touchCbs) cb(false); }
      gesture = false;
      if (rotating && !rotTimer) settle();
    });
  function settle() {
    rotTimer = 0;
    if (gesture) return; // the 'end' handler settles
    rotating = false;
    rotDirty = true; // the basemap goes back to full detail, and listeners repaint once more, with the arc cache
    if (!raf) raf = requestAnimationFrame(apply);
  }
  // d3.zoom tracks every finger on the page (event.touches), but a finger's later events go only to the element it
  // started on: with one finger on each map, a map can miss the end of its gesture. When the last finger anywhere
  // lifts, any touch gesture still open here has ended.
  const allUp = ev => { if (!ev.touches.length && touchActive) { touchActive = false; for (const cb of touchCbs) cb(false); } };
  window.addEventListener('touchend', allUp, { passive: true, capture: true }); // capture: d3 stops propagation
  window.addEventListener('touchcancel', allUp, { passive: true, capture: true });
  // Sets the globe's rotation (yaw wrapped to +-180, pitch clamped to +-90); the next apply() reprojects.
  function setRotation(r) {
    rot = [((r[0] + 180) % 360 + 360) % 360 - 180, Math.max(-90, Math.min(90, r[1])), 0];
    rotDirty = true;
    rotating = true;
    clearTimeout(rotTimer);
    rotTimer = setTimeout(settle, ROT_IDLE_MS);
    if (!raf) raf = requestAnimationFrame(apply);
  }
  if (embedded) {
    const hintEl = document.getElementById('hint');
    const blocked = () => { if (hintEl) showHintOnce(hintEl); };
    zoom.filter(ev => {
      if (ev.type === 'wheel') {
        if (ev.ctrlKey || ev.metaKey) return true;
        blocked();
        return false;
      }
      if (ev.type.startsWith('touch')) {
        return ev.touches.length >= 2; // a one-finger touch scrolls the page; the hint waits for a touchmove
      }
      return !ev.ctrlKey && !ev.button;
    });
    container.addEventListener('touchmove', ev => { if (ev.touches.length === 1) blocked(); }, { passive: true });
  }
  const sel = d3.select(container).call(zoom);
  container.style.touchAction = embedded ? 'pan-y' : 'none';

  // Keyboard, with the map focused: the arrows pan (turn the globe), + and - zoom. The page's own arrow keys (a time
  // step) wait for focus elsewhere: this handler marks the event handled.
  container.tabIndex = 0;
  container.setAttribute('role', 'region');
  container.setAttribute('aria-label', 'Map: arrow keys pan, + and - zoom');
  container.addEventListener('keydown', ev => {
    if (ev.ctrlKey || ev.metaKey || ev.altKey || !proj) return;
    const pan = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[ev.key];
    const scale = { '+': 1.25, '=': 1.25, '-': 0.8, '_': 0.8 }[ev.key];
    if (!pan && !scale) return;
    ev.preventDefault();
    fitted = false;
    if (scale) sel.call(zoom.scaleBy, scale);
    else if (isGlobe()) setRotation([rot[0] + 10 * pan[0], rot[1] - 10 * pan[1], 0]);
    else sel.call(zoom.translateBy, 80 * pan[0] / transform.k, 80 * pan[1] / transform.k);
  });

  function apply() {
    raf = 0;
    if (rotDirty && proj) {
      rotDirty = false;
      const r = proj.rotate();
      if (r[0] !== rot[0] || r[1] !== rot[1]) { proj.rotate(rot); rotVersion++; }
      drawBase(rotating);
    }
    g.attr('transform', transform.toString());
    clipNight();
    placeGrid();
    for (const cb of cbs) cb(view);
  }
  function setTransform(t) {
    internal = true;
    try { sel.interrupt().call(zoom.transform, t); } finally { internal = false; }
  }

  // ---- layout ----
  const cornersFor = (w, h) => (isGlobe() ? SPHERE : h > w * 1.15 ? PORTRAIT_CORNERS
    : projKind === 'azi' ? AZI_MAIN_CORNERS : MAIN_CORNERS);
  // The box the whole-map fits use: the view less a margin, and in portrait below the HUD (up to 30% of the height).
  function wholeMapBox(w, h) {
    const hb = hud ? hud() : null;
    const top = h > w * 1.15 && hb ? Math.min(Math.max(FIT_PAD, hb.bottom + 4), h * 0.3) : FIT_PAD;
    return [[FIT_PAD, top], [w - FIT_PAD, h - FIT_PAD]];
  }

  // The free area: the view less the HUD (the bar is outside the view). mx, my: margins; underHud: let the box reach
  // under the HUD (the globe's default framing has Japan there; home is kept clear of it separately). Returns the HUD's
  // box (hb), the full box, and cands: the usable boxes (the full one, and the one right of the HUD), for the fits and
  // zoomTo to pick the one with the largest scale.
  function freeArea(w = W, h = H, { mx = FIT_PAD, my = FIT_PAD, underHud = false } = {}) {
    const h0 = hud ? hud() : null, hb = h0 && h0.bottom > 0 && h0.right > 0 ? h0 : null;
    const full = [[mx, !underHud && hb ? hb.bottom + 4 : my], [w - mx, h - my]];
    const ok = ([[l, t], [r, b]]) => r - l > 40 && b - t > 40;
    return { hb, full, cands: [full, ...(hb ? [[[hb.right + mx, my], [w - mx, h - my]]] : [])].filter(ok) };
  }
  // Searches the rotation (centre lon/lat on a 4-degree grid, then 1 degree round the best) for the largest scale at
  // which d3's fitExtent puts pts inside box, with every point within maxDeg of the centre (so none sits on the
  // limb) and the centre within within[1] degrees of within[0] if given.
  function searchGlobe(box, pts, { lon = [-180, 180], lat = [-60, 80], maxDeg = 80, step = 4, within = null } = {}) {
    const mp = { type: 'MultiPoint', coordinates: pts };
    let best = null;
    const tryAt = (cl, ct) => {
      const centre = [cl, ct];
      if (within && d3.geoDistance(within[0], centre) > within[1] * Math.PI / 180) return;
      for (const q of pts) if (d3.geoDistance(q, centre) > maxDeg * Math.PI / 180) return;
      const p = d3.geoOrthographic().clipAngle(90).rotate([-cl, -ct, 0]).fitExtent(box, mp);
      if (!best || p.scale() > best.scale) best = { scale: p.scale(), translate: p.translate(), rot: [-cl, -ct, 0] };
    };
    for (let cl = lon[0]; cl <= lon[1]; cl += step) for (let ct = lat[0]; ct <= lat[1]; ct += step) tryAt(cl, ct);
    if (best) {
      const [bl, bt] = [-best.rot[0], -best.rot[1]];
      for (let cl = bl - step; cl <= bl + step; cl++) for (let ct = bt - step; ct <= bt + step; ct++) tryAt(cl, ct);
    }
    return best;
  }
  // The globe seen from straight above c, pts fitted to box.
  function globeAround(box, pts, c) {
    const rot = [-c[0], -c[1], 0];
    const p = d3.geoOrthographic().clipAngle(90).rotate(rot).fitExtent(box, { type: 'MultiPoint', coordinates: pts });
    return { scale: p.scale(), translate: p.translate(), rot };
  }
  // The default globe view: GLOBE_ROT, the whole globe fitted to the view (below the HUD in portrait).
  function globeFit(w, h) {
    const p = PROJECTIONS.globe().fitExtent(wholeMapBox(w, h), SPHERE);
    return { scale: p.scale(), translate: p.translate(), rot: GLOBE_ROT.slice() };
  }

  // Azi's default fit: home (the projection's centre) in the middle of whichever free box clear of the HUD (freeArea)
  // gives the larger scale, at the largest scale that keeps every place in setAllPoints() (every station heard) in the
  // box, times AZI_MARGIN. Returns the projection, or null.
  function aziSpotFit(w, h) {
    const unit = PROJECTIONS.azi().scale(1).translate([0, 0]); // home at (0, 0)
    const xy = allPoints.map(q => unit(q));
    const rx = d3.max(xy, p => Math.abs(p[0])) || 1e-9, ry = d3.max(xy, p => Math.abs(p[1])) || 1e-9;
    let best = null;
    for (const [[l, t], [r, b]] of freeArea(w, h).cands) {
      const s = Math.min((r - l) / 2 / rx, (b - t) / 2 / ry);
      if (!best || s > best.s) best = { s, c: [(l + r) / 2, (t + b) / 2] };
    }
    if (!best || !Number.isFinite(best.s)) return null;
    return PROJECTIONS.azi().scale(best.s * AZI_MARGIN).translate(best.c);
  }

  // The pan limits at scale k. Mercator may pan its north edge (80N) down to the HUD's bottom, so a zoom-to can put
  // the Arctic below the HUD; the allowance is in screen pixels (the HUD's height), so it is updated as k changes.
  function extentAt(k) {
    const hudB = projKind === 'merc' && hud ? Math.max(0, hud().bottom) : 0;
    return [[bounds[0][0], bounds[0][1] - hudB / k], bounds[1]];
  }

  function buildProjection(w, h) {
    if (isGlobe()) {
      thinAll();
      // k = 1 is the fitted default view (globeFit); zooming out stops when the whole globe fits the free area
      // (k = worldK), with the disc's centre moving to the whole-globe position on the way (centred()).
      const whole = PROJECTIONS.globe().fitExtent(wholeMapBox(w, h), SPHERE);
      globeWhole = { s: whole.scale(), c: whole.translate() };
      const fit = globeFit(w, h);
      fitRot = fit.rot;
      if (fitted) rot = fitRot.slice();
      const p = PROJECTIONS.globe().rotate(rot).scale(fit.scale).translate(fit.translate);
      const r = p.scale(), [cx, cy] = p.translate();
      bounds = [[cx - r - 2, cy - r - 2], [cx + r + 2, cy + r + 2]];
      worldWidth = 2 * Math.PI * r;
      // Zooming out always reaches the whole globe in the free area (at least a little below k = 1, even where the
      // default view is no bigger than the whole globe but sits elsewhere).
      worldK = Math.min(0.95, globeWhole.s / r);
      return p.clipExtent(bounds);
    }
    if (projKind === 'azi') {
      // The whole globe is a disc of radius pi * scale round home; zooming out stops when the disc fits.
      const p = (allPoints.length && aziSpotFit(w, h)) || PROJECTIONS.azi().fitExtent(wholeMapBox(w, h), cornersFor(w, h));
      // The pan limits: the disc's box, grown to the whole view at k = 1, so a fit narrower than the view (a landscape
      // phone zoomed out to show the spots) is not re-centred by d3's constraint.
      const r = Math.PI * p.scale(), [cx, cy] = p.translate();
      bounds = [[Math.min(cx - r, 0), Math.min(cy - r, 0)], [Math.max(cx + r, w), Math.max(cy + r, h)]];
      worldWidth = 2 * r;
      worldK = Math.min(w / (2 * r), h / (2 * r), 1);
      return p.clipExtent(bounds);
    }
    const p = PROJECTIONS.merc().fitExtent(wholeMapBox(w, h), cornersFor(w, h));
    const s = p.scale(), tx = p.translate()[0];
    const top = p([HOME_LON, MERC_N])[1], bottom = p([HOME_LON, MERC_S])[1];
    bounds = [[tx - Math.PI * s, top], [tx + Math.PI * s, bottom]];
    worldWidth = 2 * Math.PI * s;
    worldK = Math.min(w / worldWidth, h / (bottom - top), 1);
    return p.clipExtent(bounds);
  }

  function sizeCanvas(c, ctx, r = dpr) {
    c.width = Math.max(1, Math.round(W * r));
    c.height = Math.max(1, Math.round(H * r));
    c.style.width = W + 'px';
    c.style.height = H + 'px';
    ctx.setTransform(r, 0, 0, r, 0, 0); // resizing resets the context
  }
  // The night overlay is a soft gradient: its canvas has about 360 device pixels across (at least 1/4 of the CSS
  // size, at most the full resolution), stretched by CSS with smoothing, so repainting it every frame is cheap. On the
  // globe and azi its CSS clip-path is the disc, so the stretched edge never spills past the limb.
  let nightRes = 1;
  function clipNight() {
    if (!proj || projKind === 'merc') { if (nightC.style.clipPath) nightC.style.clipPath = ''; return; }
    const t = transform, [cx, cy] = t.apply(proj.translate()), r = proj.scale() * t.k * (projKind === 'azi' ? Math.PI : 1);
    nightC.style.clipPath = `circle(${r.toFixed(1)}px at ${cx.toFixed(1)}px ${cy.toFixed(1)}px)`;
  }

  function layout(force) {
    // A relayout during a globe animation (reset or zoom-to) ends it: a fitted view jumps to the new fit, any other
    // stays where the animation had got to.
    if (resetAnim && force) { cancelAnimationFrame(resetAnim); resetAnim = 0; }
    const w = Math.round(container.clientWidth), h = Math.round(container.clientHeight);
    container.classList.toggle('mv-azi', projKind === 'azi');
    container.classList.toggle('mv-globe', isGlobe());
    if (w < 2 || h < 2) return;
    const d = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(8e6 / (w * h)));
    if (!force && w === W && h === H && d === dpr) return;
    // Keep the geographic centre and zoom across a resize once the user has moved the map.
    const centre = !fitted && proj && !isGlobe() ? proj.invert(transform.invert([W / 2, H / 2])) : null;
    const k = transform.k;
    W = w; H = h; dpr = d;
    proj = buildProjection(W, H);
    rotDirty = false;
    drawBase();
    nightRes = Math.min(dpr, Math.max(0.25, 360 / W));
    sizeCanvas(nightC, nightCtx, nightRes);
    sizeCanvas(linesC, linesCtx);
    sizeCanvas(fillsC, fillsCtx);
    const globe = isGlobe();
    zoom.extent([[0, 0], [W, H]]).translateExtent(globe ? [[-Infinity, -Infinity], [Infinity, Infinity]] : extentAt(k))
      .scaleExtent(globe ? [worldK, GLOBE_MAX_K] : [worldK, MAX_K]);
    let t = d3.zoomIdentity;
    if (globe) { anchor = { k: 1, d: null }; t = centred(fitted ? 1 : k); } // the rotation is kept as it is
    else if (centre && centre.every(Number.isFinite)) {
      const p = proj(centre);
      t = d3.zoomIdentity.translate(W / 2 - k * p[0], H / 2 - k * p[1]).scale(k);
    }
    t = zoom.constrain()(t, [[0, 0], [W, H]], zoom.translateExtent());
    setTransform(t);
    if (raf) cancelAnimationFrame(raf);
    apply();
  }

  // The basemap's SVG paths, reprojected (on layout, and on the globe after a rotation).
  // coarse (the globe while rotating): the layers thinned to about two screen pixels at the current zoom, clipped to
  // the visible area and written with one decimal, so a drag frame stays cheap; full detail comes back when the
  // rotation stops.
  const thinned = new Map(); // tolerance (deg) -> the layers' thinned objects, all built once on the first globe layout
  function thinAll() {
    if (thinned.size) return;
    for (const tol of THIN_LEVELS) thinned.set(tol, paths.map(([, obj]) => thin(obj, tol)));
  }
  function drawBase(coarse = false) {
    let objs = paths.map(([, obj]) => obj);
    const saved = proj.clipExtent();
    if (coarse) {
      const t = transform, px = 180 / Math.PI / (proj.scale() * t.k); // degrees per screen pixel at the centre
      const tol = THIN_LEVELS.find(l => l <= 2 * px);
      if (tol) objs = thinned.get(tol);
      const pad = 8 / t.k;
      proj.clipExtent([
        [Math.max(bounds[0][0], -t.x / t.k - pad), Math.max(bounds[0][1], -t.y / t.k - pad)],
        [Math.min(bounds[1][0], (W - t.x) / t.k + pad), Math.min(bounds[1][1], (H - t.y) / t.k + pad)],
      ]);
    }
    if (gridIdx >= 0) { objs = objs.slice(); objs[gridIdx] = grid ? grid.lines : null; }
    try {
      const path = d3.geoPath(proj);
      if (coarse && path.digits) path.digits(1);
      paths.forEach(([p], i) => p.attr('d', (objs[i] && path(objs[i])) || ''));
    } finally { proj.clipExtent(saved); }
  }

  // ---- canvas painting ----
  // Clears ctx and calls fn(path, k) with ctx transformed so projection coordinates land under the zoom
  // transform, and the projection clipped to the visible area.
  function paint(ctx, fn) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    if (!proj) return;
    const t = transform, pad = 4 / t.k, r = ctx === nightCtx ? nightRes : dpr;
    ctx.setTransform(r * t.k, 0, 0, r * t.k, r * t.x, r * t.y);
    const saved = proj.clipExtent();
    proj.clipExtent([
      [Math.max(bounds[0][0], -t.x / t.k - pad), Math.max(bounds[0][1], -t.y / t.k - pad)],
      [Math.min(bounds[1][0], (W - t.x) / t.k + pad), Math.min(bounds[1][1], (H - t.y) / t.k + pad)],
    ]);
    try { fn(d3.geoPath(proj, ctx), t.k); } finally {
      proj.clipExtent(saved);
      ctx.setTransform(r, 0, 0, r, 0, 0);
    }
  }

  function resetView() {
    fitted = true;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    sel.interrupt();
    if (isGlobe()) return resetGlobe(reduce);
    if (reduce) setTransform(d3.zoomIdentity);
    else sel.transition().duration(400).call(zoom.transform, d3.zoomIdentity);
  }

  // The globe's reset: back to the fitted rotation and scale (k = 1), over 400 ms (yaw the short way round).
  function resetGlobe(reduce) { animateGlobe(fitRot, 1, reduce, 400, proj.translate()); }
  // Animates the globe to rotation rotTo at scale k1 with the disc's centre at screen point dTo.
  function animateGlobe(rotTo, k1, reduce, ms, dTo) {
    if (resetAnim) cancelAnimationFrame(resetAnim);
    resetAnim = 0;
    const r0 = rot.slice(), k0 = transform.k, d0 = discAt(k0);
    const dYaw = ((rotTo[0] - r0[0]) % 360 + 540) % 360 - 180, dPitch = rotTo[1] - r0[1];
    const at = e => {
      const k = k0 + (k1 - k0) * e;
      anchor = { k, d: [d0[0] + (dTo[0] - d0[0]) * e, d0[1] + (dTo[1] - d0[1]) * e] };
      setRotation([r0[0] + dYaw * e, r0[1] + dPitch * e, 0]);
      setTransform(centred(k));
    };
    if (reduce || (Math.abs(dYaw) < 1e-6 && Math.abs(dPitch) < 1e-6 && Math.abs(k0 - k1) < 1e-6
      && Math.hypot(dTo[0] - d0[0], dTo[1] - d0[1]) < 0.5)) { at(1); return; }
    const start = performance.now();
    const step = now => {
      const e = Math.min(1, (now - start) / ms);
      at(d3.easeCubicInOut(e));
      resetAnim = e < 1 ? requestAnimationFrame(step) : 0;
    };
    resetAnim = requestAnimationFrame(step);
  }

  // ---- zoom to a region ----
  // A region's points (REGIONS; on Mercator only one side of its cut), or 'all': the points set by setAllPoints().
  let allPoints = [], allWeights = [];
  const regionPoints = r => {
    if (r === 'all') return allPoints;
    const pts = Object.prototype.hasOwnProperty.call(REGIONS, r) ? REGIONS[r] : null;
    return pts && projKind === 'merc' ? mercSide(pts) : pts;
  };
  function zoomTo(region, { duration = 600 } = {}) {
    const pts = regionPoints(region);
    if (!proj || !pts || !pts.length) return null;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const boxes = freeArea().cands, mp = { type: 'MultiPoint', coordinates: pts };
    fitted = false;
    sel.interrupt();
    if (isGlobe()) return zoomGlobe(region, pts, boxes, reduce, duration);
    const [[x0, y0], [x1, y1]] = d3.geoPath(proj).bounds(mp);
    // Each free box gives a scale (clamped to the zoom limits) and a placement (centred, or the region's top or bottom
    // at the box's edge), constrained to the pan limits. Take the largest scale that leaves no point under the HUD; if none does, shrink the scale (by 10% steps, down to the limit) and try again; failing that, the
    // placement with the fewest points left under them.
    const [lo, hi] = zoom.scaleExtent();
    const hb = hud ? hud() : null;
    const pp = pts.map(q => proj(q)).filter(Boolean);
    const under = t => pp.reduce((n, xy) => {
      const [x, y] = t.apply(xy);
      return n + (hb && x > hb.left && x < hb.right && y > hb.top && y < hb.bottom ? 1 : 0);
    }, 0);
    const place = (k, box) => {
      if (projKind === 'merc') zoom.translateExtent(extentAt(k));
      const bx = (box[0][0] + box[1][0]) / 2, b0 = box[0][1], b1 = box[1][1];
      let out = null;
      for (const [cy, sy] of [[(y0 + y1) / 2, (b0 + b1) / 2], [y0, b0], [y1, b1]]) {
        const t = zoom.constrain()(d3.zoomIdentity.translate(bx - k * (x0 + x1) / 2, sy - k * cy).scale(k), [[0, 0], [W, H]], zoom.translateExtent());
        const n = under(t);
        if (!out || n < out.n) out = { t, n, k, box };
        if (!n) break;
      }
      return out;
    };
    const room = region === 'all' ? 1 : REGION_ZOOM;
    const fits = boxes.map(b => ({ b, k: Math.max(lo, Math.min(hi, room * Math.min((b[1][0] - b[0][0]) / Math.max(1e-6, x1 - x0),
      (b[1][1] - b[0][1]) / Math.max(1e-6, y1 - y0)))) })).sort((p, q) => q.k - p.k);
    if (!fits.length) return null;
    let pick = null;
    for (let shrink = 1; !pick || pick.n; shrink *= 0.9) {
      for (const f of fits) {
        const r = place(Math.max(lo, f.k * shrink), f.b);
        if (!pick || r.n < pick.n || (r.n === pick.n && r.k > pick.k)) pick = r;
        if (!r.n) break;
      }
      if (fits.every(f => f.k * shrink <= lo)) break;
    }
    const t = pick.t, k = pick.k, best = { b: pick.box };
    if (projKind === 'merc') zoom.translateExtent(extentAt(k));
    if (reduce || !duration) setTransform(t);
    else sel.transition().duration(duration).call(zoom.transform, t);
    return { k, box: best.b };
  }
  // The globe: a region turns to its centre (GLOBE_CENTRE, else the middle of its points), fits the free area that
  // shows it largest, and is shown at REGION_ZOOM of that fit. 'all' keeps the centre near home and fits the places
  // within reach of it (see below).
  function zoomGlobe(region, pts, boxes, reduce, duration) {
    let best = null;
    if (region === 'all') {
      // No hemisphere holds every place heard (stations on all continents), and keeping the most places drags the
      // centre to Europe's many stations, home on the limb. So the centre stays within GLOBE_ALL_NEAR_DEG of the
      // spot-weighted centre of the places: of those centres, the one dropping the fewest spots (places beyond GLOBE_ALL_MAX_DEG
      // of it; ties: the most places kept, then the nearest the default view's centre); then the rotation, near there and
      // still within reach of the weighted centre, whose fit of the kept places is largest.
      const home = [-fitRot[0], -fitRot[1]], wgt = pts.map((q, i) => allWeights[i] || 1);
      const HOME = sphereMean(pts, wgt) || [HOME_LON, HOME_LAT];
      const lim = GLOBE_ALL_MAX_DEG * Math.PI / 180, homeLim = GLOBE_ALL_NEAR_DEG * Math.PI / 180;
      let top = null;
      for (let cl = -180; cl < 180; cl += 4) {
        for (let ct = -60; ct <= 80; ct += 4) {
          if (d3.geoDistance([cl, ct], HOME) > homeLim) continue;
          let n = 0, lost = 0;
          pts.forEach((q, i) => { if (d3.geoDistance(q, [cl, ct]) <= lim) n++; else lost += wgt[i]; });
          const near = d3.geoDistance([cl, ct], home);
          if (!top || lost < top.lost || (lost === top.lost && (n > top.n || (n === top.n && near < top.near)))) top = { n, lost, near, c: [cl, ct] };
        }
      }
      const keep = pts.filter(q => d3.geoDistance(q, top.c) <= lim);
      const [tl, tt] = top.c;
      for (const b of boxes) {
        const f = searchGlobe(b, keep, { lon: [tl - 8, tl + 8], lat: [tt - 8, tt + 8], maxDeg: GLOBE_ALL_MAX_DEG, within: [HOME, GLOBE_ALL_NEAR_DEG] });
        if (f && (!best || f.scale > best.scale)) best = { ...f, box: b, kept: keep.length };
      }
    } else {
      const c = GLOBE_CENTRE[region] || sphereMean(pts);
      for (const b of boxes) {
        const f = globeAround(b, pts, c);
        if (!best || f.scale > best.scale) best = { ...f, box: b, kept: pts.length };
      }
    }
    if (!best) return null;
    if (region !== 'all') {
      // REGION_ZOOM: scale down about the free box's centre, where the fit put the region's middle
      const [[bx0, by0], [bx1, by1]] = best.box, c = [(bx0 + bx1) / 2, (by0 + by1) / 2];
      best = { ...best, scale: best.scale * REGION_ZOOM, translate: best.translate.map((v, i) => c[i] + (v - c[i]) * REGION_ZOOM) };
    }
    const k = Math.max(worldK, Math.min(GLOBE_MAX_K, best.scale / proj.scale()));
    animateGlobe(best.rot, k, reduce || !duration, duration, best.translate);
    return { k, box: best.box, rot: best.rot, kept: best.kept, of: pts.length };
  }

  // ---- resize and resolution changes ----
  let resizeRaf = 0;
  const relayout = () => { if (!resizeRaf) resizeRaf = requestAnimationFrame(() => { resizeRaf = 0; layout(false); }); };
  new ResizeObserver(relayout).observe(container);
  let dprMQ = null;
  const watchDpr = () => {
    if (dprMQ) { if (dprMQ.removeEventListener) dprMQ.removeEventListener('change', onDpr); else if (dprMQ.removeListener) dprMQ.removeListener(onDpr); }
    dprMQ = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    if (dprMQ.addEventListener) dprMQ.addEventListener('change', onDpr); else if (dprMQ.addListener) dprMQ.addListener(onDpr);
  };
  function onDpr() { watchDpr(); relayout(); }
  watchDpr();

  // Switches the projection and resets its zoom to the new fit. The new projection object makes the
  // line layer rebuild its cache; onChange listeners repaint (night overlay).
  function setProjection(k) {
    if (!Object.prototype.hasOwnProperty.call(PROJECTIONS, k) || k === projKind) return;
    projKind = k;
    fitted = true;
    sel.interrupt();
    if (resetAnim) { cancelAnimationFrame(resetAnim); resetAnim = 0; }
    clearTimeout(rotTimer);
    rotTimer = 0;
    rotating = false; // layout() sets the fitted rotation
    rotVersion++;
    buildGrid();
    layout(true);
  }
  // The grid on or off: rebuilds its lines and labels for the current projection and redraws.
  function setGrid(on) {
    if (!!on === gridOn) return;
    gridOn = !!on;
    buildGrid();
    if (proj) { drawBase(); apply(); }
  }

  const view = {
    get projectionKind() { return projKind; },
    get projection() { return proj; },
    get transform() { return transform; },
    get width() { return W; },
    get height() { return H; },
    get dpr() { return dpr; },
    // Whether the globe is rotating (the line layer then draws uncached) and a version bumped on every rotation (the
    // line layer's cache key, with the projection object and size).
    get rotating() { return rotating; },
    get projectionVersion() { return rotVersion; },
    get fitted() { return fitted; },
    linesCtx, nightCtx, fillsCtx,
    onChange(cb) { cbs.add(cb); return () => cbs.delete(cb); },
    onTouchGesture(cb) { touchCbs.add(cb); return () => touchCbs.delete(cb); },
    paint, setProjection, setGrid,
    resetView, // no button: the default view comes back with a projection switch; tools/shot.mjs uses it
    // Zoom to 'na', 'eu', 'af', 'as', 'oc', 'sa' or 'all' (the points given to setAllPoints); returns the fit chosen, or null.
    // setAllPoints(points, weights): the places 'all' fits, and each one's spot count (the azimuthal 98% fit's weights).
    zoomTo, setAllPoints: (pts, w = []) => { allPoints = pts; allWeights = w; },
    relayout: () => layout(true),
  };
  layout(true);
  return view;
}
