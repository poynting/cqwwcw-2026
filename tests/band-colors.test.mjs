// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Justin McAllister K5EM
// Light-theme band colours: close to PSKReporter's, visible on the light basemap (WCAG contrast >= 1.8:1, no halo),
// distinct from each other (CIEDE2000), and recognisable as their own band (hue, chroma, and not closer to another
// band's PSKReporter colour).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BAND_COLORS, BAND_COLORS_LIGHT } from '../site/js/replay-core.js';

// The light theme's --land and --ocean, from css/app.css.
const lightCss = readFileSync(new URL('../site/css/app.css', import.meta.url), 'utf8').match(/:root\[data-theme="light"\] \{[^}]*\}/)[0];
const LAND = lightCss.match(/--land: (#[0-9a-f]{6})/)[1], OCEAN = lightCss.match(/--ocean: (#[0-9a-f]{6})/)[1];
const lin = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const rgb = h => { const n = parseInt(h.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255].map(lin); };
const lum = h => { const [r, g, b] = rgb(h); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
function lab(h) {
  const [r, g, b] = rgb(h);
  const X = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047, Y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const Z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883;
  const f = t => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  return [116 * f(Y) - 16, 500 * (f(X) - f(Y)), 200 * (f(Y) - f(Z))];
}
// CIEDE2000 (Sharma, Wu, Dalal 2005) on Lab triples; kL weights lightness (Infinity: hue and chroma only).
function de2000([L1, a1, b1], [L2, a2, b2], kL = 1) {
  const R = Math.PI / 180, C1 = Math.hypot(a1, b1), C2 = Math.hypot(a2, b2), Cb = (C1 + C2) / 2;
  const G = 0.5 * (1 - Math.sqrt(Cb ** 7 / (Cb ** 7 + 25 ** 7)));
  const a1p = (1 + G) * a1, a2p = (1 + G) * a2, C1p = Math.hypot(a1p, b1), C2p = Math.hypot(a2p, b2);
  const hue = (b, a) => (b === 0 && a === 0 ? 0 : (Math.atan2(b, a) / R + 360) % 360);
  const h1p = hue(b1, a1p), h2p = hue(b2, a2p);
  let dh = 0;
  if (C1p * C2p) { dh = h2p - h1p; if (dh > 180) dh -= 360; else if (dh < -180) dh += 360; }
  const dL = L2 - L1, dC = C2p - C1p, dH = 2 * Math.sqrt(C1p * C2p) * Math.sin(dh / 2 * R);
  const Lb = (L1 + L2) / 2, Cbp = (C1p + C2p) / 2;
  let hb = h1p + h2p;
  if (C1p * C2p) hb = Math.abs(h1p - h2p) > 180 ? (hb < 360 ? (hb + 360) / 2 : (hb - 360) / 2) : hb / 2;
  const T = 1 - 0.17 * Math.cos((hb - 30) * R) + 0.24 * Math.cos(2 * hb * R) + 0.32 * Math.cos((3 * hb + 6) * R)
    - 0.2 * Math.cos((4 * hb - 63) * R);
  const dT = 30 * Math.exp(-(((hb - 275) / 25) ** 2)), Rc = 2 * Math.sqrt(Cbp ** 7 / (Cbp ** 7 + 25 ** 7));
  const SL = 1 + 0.015 * (Lb - 50) ** 2 / Math.sqrt(20 + (Lb - 50) ** 2), SC = 1 + 0.045 * Cbp, SH = 1 + 0.015 * Cbp * T;
  const RT = -Math.sin(2 * dT * R) * Rc;
  return Math.sqrt((dL / (kL * SL)) ** 2 + (dC / SC) ** 2 + (dH / SH) ** 2 + RT * (dC / SC) * (dH / SH));
}

test('CIEDE2000 matches the Sharma et al. reference pairs', () => {
  const ref = [
    [[50, 2.6772, -79.7751], [50, 0, -82.7485], 2.0425], [[50, -1, 2], [50, 0, 0], 2.3669],
    [[50, 2.5, 0], [73, 25, -18], 27.1492], [[60.2574, -34.0099, 36.2677], [60.4626, -34.1751, 39.4387], 1.2644],
    [[22.7233, 20.0904, -46.694], [23.0331, 14.973, -42.5619], 2.0373], [[2.0776, 0.0795, -1.135], [0.9033, -0.0636, -0.5514], 0.9082],
  ];
  for (const [a, b, d] of ref) assert.ok(Math.abs(de2000(a, b) - d) < 1e-3, `${a} ${b}: ${de2000(a, b)} vs ${d}`);
});

const L = k => lab(BAND_COLORS_LIGHT[k]), K = k => lab(BAND_COLORS[k]);
const lch = ([l, a, b]) => [l, Math.hypot(a, b), (Math.atan2(b, a) * 180 / Math.PI + 360) % 360];

// 20m/15m: the light basemap caps how light a line can be (1.8:1 on the ocean: L <= 59), and 20m's gold sits at that
// cap, so 15m is a darker tan (20m also the more saturated). Pairs >= 12, or at least as far apart as the PSKReporter
// colours themselves where those are closer (10m/2m 9.8, 160m/30m 11.7); both pass 12 here anyway.
test('light band colours: every band has one, 20m/15m dE >= 20, pairs dE >= 12, contrast >= 1.8 on land and ocean', () => {
  assert.deepEqual(Object.keys(BAND_COLORS_LIGHT).sort(), Object.keys(BAND_COLORS).sort());
  const ks = Object.keys(BAND_COLORS_LIGHT);
  assert.ok(de2000(L('20m'), L('15m')) >= 20, `20m/15m ${de2000(L('20m'), L('15m'))}`);
  assert.ok(lch(L('20m'))[1] >= lch(L('15m'))[1] + 10, '20m more saturated than 15m');
  for (let i = 0; i < ks.length; i++) {
    for (let j = i + 1; j < ks.length; j++) {
      const d = de2000(L(ks[i]), L(ks[j])), floor = Math.min(12, de2000(K(ks[i]), K(ks[j])));
      assert.ok(d >= floor, `${ks[i]}/${ks[j]} dE ${d.toFixed(1)} < ${floor.toFixed(1)}`);
    }
    for (const bg of [LAND, OCEAN]) {
      const c = contrast(BAND_COLORS_LIGHT[ks[i]], bg);
      assert.ok(c >= 1.8, `${ks[i]} on ${bg}: ${c.toFixed(2)}`);
    }
  }
});

// Hue fidelity: each light variant keeps its PSKReporter hue (CIELCh, within 15 degrees) and at least 45% of its
// chroma, so the hue shows. No PSKReporter band colour is near-neutral (the least chromatic, 15m's tan, has C 38),
// so no band is exempt.
test('light band colours keep their PSKReporter hue and enough chroma', () => {
  for (const k of Object.keys(BAND_COLORS)) {
    const [, c, h] = lch(L(k)), [, c0, h0] = lch(K(k));
    const dh = Math.abs(((h - h0 + 540) % 360) - 180);
    assert.ok(dh <= 15, `${k} hue ${h.toFixed(0)} vs ${h0.toFixed(0)}`);
    assert.ok(c >= 0.45 * c0, `${k} chroma ${c.toFixed(0)} vs ${c0.toFixed(0)}`);
  }
});

// No impersonation: each light variant is nearer its own PSKReporter colour than any other band's, with a margin.
// Measured on hue and chroma only (kL = Infinity), since the variants are deepened (lightness changes by design).
// Margin: 8, or a third of the two PSKReporter colours' own distance when they are already close (10m/2m 5.3,
// 60m/40m 5.9, 12m/6m 8.9, ...), since no variant can be further from the other than its original is.
// Exception (searched: no 1.8:1 colour in 160m's hue meets it), kept apart by the pairwise dE instead: 160m vs 30m,
// a deepened lime loses chroma toward 30m's green (at best about 1.3 nearer 30m; this one 3.4).
const IMPERSONATION_EXCEPTIONS = new Set(['160m>30m']);
test('light band colours do not impersonate another band (nearest PSKReporter colour is their own)', () => {
  const ks = Object.keys(BAND_COLORS), dc = (a, b) => de2000(a, b, Infinity);
  for (const k of ks) {
    const own = dc(L(k), K(k));
    for (const j of ks) {
      if (j === k || IMPERSONATION_EXCEPTIONS.has(`${k}>${j}`)) continue;
      const margin = Math.min(8, dc(K(k), K(j)) / 3), other = dc(L(k), K(j));
      assert.ok(other >= own + margin, `${k} ${BAND_COLORS_LIGHT[k]}: own ${own.toFixed(1)}, ${j} ${other.toFixed(1)} (margin ${margin.toFixed(1)})`);
    }
  }
  // The regression that started this: light 15m read as PSKReporter's 12m.
  assert.ok(dc(L('15m'), K('12m')) >= dc(L('15m'), K('15m')) + 8);
});

test('dark band colours are unchanged (PSKReporter)', () => {
  assert.equal(BAND_COLORS['20m'], '#f2c40c');
  assert.equal(BAND_COLORS['15m'], '#cca166');
  assert.equal(BAND_COLORS['40m'], '#5959ff');
});
