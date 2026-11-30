// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Justin McAllister K5EM
// Every place in the data file has a fill shape, except the documented DXCC entities (entities.js DX_NO_POLYGON).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { decodeSpots } from '../site/js/replay-core.js';
import { entityFeature, DX_NO_POLYGON, DX_COUNTRY, DX_PART } from '../site/js/entities.js';

const read = f => JSON.parse(readFileSync(new URL(`../site/${f}`, import.meta.url), 'utf8'));
const world = read('geo/countries-50m-2.0.2.json'), admin1 = read('geo/admin1-us-ca.json');
const countryNames = new Set(world.objects.countries.geometries.map(g => g.properties.name));
// A minimal TopoJSON decoder (quantized, delta-encoded arcs) for the country polygons.
const [sx, sy] = world.transform.scale, [tx, ty] = world.transform.translate;
const arcs = world.arcs.map(a => { let x = 0, y = 0; return a.map(([dx, dy]) => [(x += dx) * sx + tx, (y += dy) * sy + ty]); });
const ring = r => r.flatMap((i, k) => { const a = i < 0 ? arcs[~i].slice().reverse() : arcs[i]; return k ? a.slice(1) : a; });
const countryFeature = name => {
  const g = world.objects.countries.geometries.find(x => x.properties.name === name);
  if (!g) return undefined;
  const coordinates = g.type === 'Polygon' ? g.arcs.map(ring) : g.arcs.map(p => p.map(ring));
  return { type: 'Feature', properties: g.properties, geometry: { type: g.type, coordinates } };
};
const look = {
  admin: k => admin1.features.find(f => `${f.properties.country}:${f.properties.code}` === k),
  country: countryFeature,
};

test('every DX_COUNTRY target is a Natural Earth country', () => {
  for (const [k, v] of Object.entries(DX_COUNTRY)) assert.ok(countryNames.has(v), `${k} -> ${v}`);
});

const DATA = 'data/cqww-cw-2026.json';
test('every call area, province and DXCC entity in the data has a fill; misses only the documented set', { skip: !existsSync(new URL(`../site/${DATA}`, import.meta.url)) }, () => {
  const json = read(DATA), data = decodeSpots(json);
  for (const l of data.locs) {
    const f = entityFeature(l, json.regions, look);
    if (f) continue;
    assert.ok(!l.region, `${l.region} has no fill`);
    assert.ok(DX_NO_POLYGON.has(l.name), `${l.name} has no fill and is not in DX_NO_POLYGON`);
  }
});

test('a call area fills its states; a province, Alaska and Hawaii their own', () => {
  const regions = { US7: ['AZ', 'ID', 'MT', 'NV', 'OR', 'UT', 'WA', 'WY'], 'CA:BC': ['BC'] };
  const us7 = entityFeature({ name: 'United States', region: 'US7' }, regions, look);
  assert.deepEqual(us7.features.map(f => f.properties.code), regions.US7);
  assert.equal(entityFeature({ name: 'Canada', region: 'CA:BC' }, regions, look).properties.name, 'British Columbia');
  assert.equal(entityFeature({ name: 'Alaska', region: '' }, regions, look).properties.code, 'AK');
  assert.equal(entityFeature({ name: 'Hawaii', region: '' }, regions, look).properties.code, 'HI');
  assert.equal(entityFeature({ name: 'Japan', region: '' }, regions, look).properties.name, 'Japan');
});

test('island entities fill their own polygons, cut from the parent, and the parent leaves them out', () => {
  const box = f => { const pts = f.geometry.coordinates.flat(2); const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]; };
  for (const [name, [parent, [w, s, e, n]]] of Object.entries(DX_PART)) {
    const f = entityFeature({ name, region: '' }, {}, look);
    assert.ok(f, `${name} has a fill`);
    const [x0, y0, x1, y1] = box(f);
    assert.ok(x0 >= w && x1 <= e + 1 && y0 >= s - 1 && y1 <= n + 1, `${name} stays in its box ${[x0, y0, x1, y1]}`);
    const p = entityFeature({ name: parent, region: '' }, {}, look);
    assert.ok(p && p.geometry.coordinates.every(poly => !poly[0].every(([x, y]) => x >= w && x <= e && y >= s && y <= n)),
      `${parent} leaves ${name} out`);
  }
  assert.equal(entityFeature({ name: 'Western Sahara', region: '' }, {}, look).properties.name, 'W. Sahara');
  // the parents keep their mainland
  assert.ok(box(entityFeature({ name: 'France', region: '' }, {}, look))[3] > 50);
  assert.ok(entityFeature({ name: 'England', region: '' }, {}, look).geometry.coordinates
    .every(poly => !poly[0].every(([x, y]) => x >= -8.2 && x <= -5.4 && y >= 54 && y <= 55.3)), 'England leaves Northern Ireland out');
  assert.ok(box(entityFeature({ name: 'Asiatic Turkey', region: '' }, {}, look))[2] > 44, 'Asiatic Turkey keeps Anatolia');
  for (const [name, minLat] of [['Spain', 43], ['Portugal', 41], ['Greece', 41], ['Russia', 70], ['New Zealand', -35], ['Kiribati', 3]]) {
    assert.ok(box(entityFeature({ name, region: '' }, {}, look))[3] > minLat, `${name} keeps its mainland`);
  }
});
