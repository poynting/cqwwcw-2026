// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Justin McAllister K5EM
import test from 'node:test';
import assert from 'node:assert/strict';
import * as R from '../site/js/replay-core.js';

const MIN = 60000;

// A small data file (tools/build_data.py render): f = band * 16 + station * 2 + unverified.
const W0 = '2026-11-28T00:00:00Z', T0 = Date.parse(W0);
const json = {
  name: 'x', title: 'X', window: [W0, '2026-11-30T00:00:00Z'], bands: ['40m', '20m'],
  stations: ['cwskimd-a', 'cwskimd-b', 'cws7300', 'cws7301'], entities: ['Japan', 'United States'],
  locs: [[139, 36, 25, 0, ''], [-120, 37, 3, 1, 'US6'], [-99, 31, 4, 1, 'US5']], regions: { US6: ['CA'], US5: ['TX'] },
  spots: {
    t: [10, 0, 50, 60, 3600],
    loc: [0, 1, 1, 2, 0],
    f: [0 * 16 + 0 * 2, 0 * 16 + 2 * 2, 1 * 16 + 1 * 2 + 1, 1 * 16 + 3 * 2, 0 * 16 + 1 * 2],
    c: [0, 1, 2, 3, 0],
  },
};

test('decodeSpots: times, columns, points and home', () => {
  const d = R.decodeSpots(json);
  assert.deepEqual([...d.t], [10, 10, 60, 120, 3720].map(s => T0 + s * 1000));
  assert.deepEqual([...d.loc], [0, 1, 1, 2, 0]);
  assert.deepEqual([...d.band], [0, 0, 1, 1, 0]);
  assert.deepEqual([...d.station], [0, 2, 1, 3, 1]);
  assert.deepEqual([...d.unv], [0, 0, 1, 0, 0]);
  assert.deepEqual([...d.call], [0, 1, 2, 3, 0]);
  assert.equal(d.nCalls, 4);
  assert.deepEqual([d.start, d.end], [T0, T0 + 48 * 3600000]);
  assert.equal(d.locs[1].name, 'United States');
  assert.equal(d.locs[1].region, 'US6');
  assert.equal(d.home, 3);
  assert.deepEqual(d.points[d.home], R.HOME);
});

test('maidenhead: the centre of a locator; HOME is CN87UQ', () => {
  assert.deepEqual(R.maidenhead('JJ00'), [1, 0.5]);
  assert.deepEqual(R.maidenhead('AA'), [-170, -85]);
  const [lon, lat] = R.HOME;
  assert.ok(Math.abs(lon - (-122 - 7 / 24)) < 1e-9 && Math.abs(lat - (47 + 16.5 / 24)) < 1e-9, `${R.HOME}`);
  assert.deepEqual(R.maidenhead('cn87uq'), R.HOME);
  assert.throws(() => R.maidenhead('ZZ99'));
});

test('spotMask: antenna choices and the unverified setting', () => {
  const d = R.decodeSpots(json);
  const m = (k, u) => [...R.spotMask(d, k, u)].join('');
  assert.equal(m('all', false), '11011');
  assert.equal(m('all', true), '11111');
  assert.equal(m('vert', false), '11000');   // cwskimd-a and cws7300
  assert.equal(m('efhw', false), '00011');   // cwskimd-b and cws7301; the cwskimd-b spot at 60 s is unverified
  assert.equal(m('efhw', true), '00111');
  assert.equal(m('cws7301', false), m('all', false)); // no per-skimmer choice
  assert.deepEqual(R.ANTENNAS.map(a => a.label), ['All antennas', '40m Vertical', '40m EFHW']);
});

test('cumulative: spots, zones and entities heard up to t, under the filters', () => {
  const d = R.decodeSpots(json), at = s => T0 + s * 1000;
  const all = R.cumulative(d, R.spotMask(d, 'all', false));
  assert.deepEqual(R.countsAt(all, at(9)), { spots: 0, zones: 0, entities: 0, calls: 0 });
  assert.deepEqual(R.countsAt(all, at(10)), { spots: 2, zones: 2, entities: 2, calls: 2 });
  assert.deepEqual(R.countsAt(all, at(120)), { spots: 3, zones: 3, entities: 2, calls: 3 }); // the unverified 60 s spot is out
  assert.deepEqual(R.countsAt(all, at(4000)), { spots: 4, zones: 3, entities: 2, calls: 3 }); // call 0 heard again
  const b20 = R.cumulative(d, R.spotMask(d, 'all', true), 1);
  assert.deepEqual(R.countsAt(b20, at(60)), { spots: 1, zones: 1, entities: 1, calls: 1 });
  assert.deepEqual(R.countsAt(b20, at(4000)), { spots: 2, zones: 2, entities: 1, calls: 2 });
  const v = R.cumulative(d, R.spotMask(d, 'vert', false));
  assert.deepEqual(R.countsAt(v, at(4000)), { spots: 2, zones: 2, entities: 2, calls: 2 });
  assert.deepEqual([...R.cumulativeSeries(all.calls, T0, T0 + 4 * 3600000, 3600000)], [0, 3, 3, 3, 3]);
});

test('histogram', () => {
  const h = R.histogram([T0, T0 + 1, T0 + 60 * MIN, T0 + 48 * 60 * MIN], T0, T0 + 48 * 60 * MIN, 60 * MIN);
  assert.equal(h.length, 48);
  assert.deepEqual([h[0], h[1], h[47]], [2, 1, 1]);
});

test('visible window after seek', () => {
  const d = R.decodeSpots(json);
  const fade = 15 * MIN;
  for (const t of [T0, T0 + 30000, T0 + 61 * MIN, T0 + 70 * MIN, T0 + 100 * MIN]) {
    const [i0, i1] = R.visibleRange(d, t, fade);
    const exp = [];
    for (let i = 0; i < d.t.length; i++) {
      const age = t - d.t[i];
      if (age >= 0 && age <= fade) exp.push(i);
    }
    if (exp.length) assert.deepEqual([i0, i1], [exp[0], exp[exp.length - 1] + 1]);
    else assert.equal(i0, i1);
  }
});

test('params', () => {
  const p = R.parseParams('?year=1999&speed=9m&loop=0&t=bad');
  assert.deepEqual(p, { speed: '2m', loop: false, autoplay: true, t: null, perf: false, band: null, ant: 'all',
    unverified: false, fade: 15, proj: 'globe', grid: true, theme: null, efill: true });
  const q = R.parseParams('?speed=5m&autoplay=0&t=2026-11-28T17:00:00Z&perf=1&ant=efhw&unverified=1');
  assert.equal(q.speed, '5m'); assert.equal(q.autoplay, false); assert.equal(q.ant, 'efhw'); assert.equal(q.unverified, true);
  assert.equal(q.t, Date.parse('2026-11-28T17:00:00Z')); assert.equal(q.perf, true); assert.equal(q.loop, true);
  for (const bad of ['', 'x', 'ALL', 'toString', 'cws7300', 'vert ']) assert.equal(R.parseParams('?ant=' + encodeURIComponent(bad)).ant, 'all', bad);
  assert.equal(R.parseParams('?unverified=yes').unverified, false);
});

test('params t utc', () => {
  const want = Date.UTC(2026, 10, 28, 17);
  const t = v => R.parseParams('?t=' + v).t;
  assert.equal(t('2026-11-28T17:00:00'), want);
  assert.equal(t('2026-11-28T17:00:00Z'), want);
  assert.equal(t('2026-11-28T19:00:00+02:00'), want);
  assert.equal(t('bad'), null);
});

test('params fade', () => {
  const f = v => R.parseParams('?fade=' + v).fade;
  assert.equal(R.parseParams('').fade, R.DEFAULT_FADE_MIN);
  assert.equal(f('5'), 5); assert.equal(f('1'), 1); assert.equal(f('30'), 30);
  for (const bad of ['0', '31', '-3', '2.5', 'x', '', '5m', '100']) assert.equal(f(bad), R.DEFAULT_FADE_MIN, bad);
});

test('params band', () => {
  const b = v => R.parseParams('?band=' + v).band;
  assert.equal(R.parseParams('').band, null);
  assert.equal(b('20m'), '20m'); assert.equal(b('160m'), '160m');
  for (const bad of ['', '21m', '20M', 'toString', '__proto__', '20m ']) assert.equal(b(encodeURIComponent(bad)), null, bad);
});

test('params proj', () => {
  const p = v => R.parseParams('?proj=' + v).proj;
  assert.equal(R.parseParams('').proj, 'globe');
  assert.equal(p('azi'), 'azi'); assert.equal(p('merc'), 'merc'); assert.equal(p('globe'), 'globe');
  for (const bad of ['x', '', 'AZI', 'toString', 'azi ', 'GLOBE', 'ortho', 'MERC']) assert.equal(p(encodeURIComponent(bad)), 'globe', bad);
});

test('params theme', () => {
  const th = v => R.parseParams('?theme=' + v).theme;
  assert.equal(R.parseParams('').theme, null);
  assert.equal(th('light'), 'light'); assert.equal(th('dark'), 'dark');
  for (const bad of ['', 'x', 'Light', 'DARK', 'auto', 'toString', 'dark ']) assert.equal(th(encodeURIComponent(bad)), null, bad);
});

test('params grid: on by default; ?grid=0 turns it off', () => {
  assert.equal(R.parseParams('?grid=1').grid, true);
  assert.equal(R.parseParams('?grid=0').grid, false);
  assert.equal(R.parseParams('?grid=x').grid, true);
  assert.equal(R.parseParams('').grid, true);
});

const W1 = T0 + 48 * 60 * MIN;

function runThrough(tl, dt) {
  let t = tl.start, real = 0;
  while (t < tl.end && real < 1e7) { t = tl.advance(t, dt); real += dt; }
  return real;
}
test('speed: the window plays in the chosen real time', () => {
  for (const k of ['1m', '5m']) {
    const tl = R.makeTimeline(T0, W1, k);
    assert.ok(Math.abs(runThrough(tl, 16) - R.SPEEDS[k]) <= 50, k);
  }
  assert.equal(R.makeTimeline(T0, W1, 'x').speed, R.DEFAULT_SPEED);
});

test('dt capped', () => {
  const tl = R.makeTimeline(T0, W1, '1m');
  const t = tl.start + 100 * MIN;
  assert.equal(tl.advance(t, 600000), tl.advance(t, R.MAX_DT_MS));
  assert.ok(tl.advance(t, R.MAX_DT_MS) > t);
});

test('fraction roundtrip and clamps', () => {
  const tl = R.makeTimeline(T0, W1, '1m');
  for (const f of [0, .25, .5, .75, 1]) {
    const t = T0 + (W1 - T0) * f;
    assert.equal(tl.toFrac(t), f);
    assert.ok(Math.abs(tl.fromFrac(f) - t) < 1);
  }
  assert.equal(tl.fromFrac(-1), tl.start);
  assert.equal(tl.fromFrac(2), tl.end);
  assert.equal(tl.elapsed(T0 + MIN), MIN);
});

test('step: 30 minutes, clamped to the window', () => {
  const tl = R.makeTimeline(T0, W1, '1m');
  assert.equal(tl.step(tl.start, 1), tl.start + 30 * MIN);
  assert.equal(tl.step(tl.start + 40 * MIN, -1), tl.start + 10 * MIN);
  assert.equal(tl.step(tl.start, -1), tl.start);
  assert.equal(tl.step(tl.end - MIN, 1), tl.end);
});

test('line state', () => {
  const fade = 15 * MIN;
  assert.deepEqual(R.lineState(0, fade), { grow: 0, alpha: 0.5 });
  assert.equal(R.lineState(0.1 * fade, fade).grow, 1);
  assert.ok(Math.abs(R.lineState(0.1 * fade, fade).alpha - 0.45) < 1e-12);
  assert.equal(R.lineState(fade, fade).alpha, 0);
  assert.equal(R.lineState(2 * fade, fade).alpha, 0);
  assert.equal(R.lineState(-MIN, fade).alpha, 0.5); // never above the start alpha
});

test('band colors', () => {
  assert.equal(R.bandColor('20m'), '#f2c40c');
  assert.equal(R.bandColor('99m'), '#999999');
});

test('dotAlpha: dots linger twice the line fade', () => {
  const fade = 15 * 60000;
  assert.equal(R.DOT_FADE_MULT, 2);
  assert.equal(R.dotAlpha(0, fade), 0.5);
  assert.equal(R.lineState(fade, fade).alpha, 0);
  assert.ok(Math.abs(R.dotAlpha(fade, fade) - 0.25) < 1e-12);
  assert.ok(R.dotAlpha(1.9 * fade, fade) > 0);
  assert.equal(R.dotAlpha(2 * fade, fade), 0);
});

