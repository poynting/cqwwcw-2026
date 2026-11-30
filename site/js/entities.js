// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Justin McAllister K5EM
// The map's fill shape for each place: a US call area's states or a Canadian province (admin-1, the data file's
// regions), Alaska and Hawaii as their states, and every other DXCC entity as a Natural Earth country by name. Pure
// (no DOM), so tests/entities.test.mjs can check the data file.

// DXCC entity name -> Natural Earth country name, where they differ, or where the entity is part of a country
// whose polygon fits it (England -> United Kingdom).
export const DX_COUNTRY = {
  'United States': 'United States of America', // a US call with no call area (rare); call areas fill their states
  'Hong Kong': 'Hong Kong', Macao: 'Macao', 'Sao Tome & Principe': 'São Tomé and Principe',
  'Antigua & Barbuda': 'Antigua and Barb.', 'St. Kitts & Nevis': 'St. Kitts and Nevis', 'St. Vincent': 'St. Vin. and Gren.',
  'Republic of the Congo': 'Congo', "Cote d'Ivoire": "Côte d'Ivoire", 'DPR of Korea': 'North Korea',
  'Cabo Verde': 'Cabo Verde', 'The Gambia': 'Gambia', 'Guinea-Bissau': 'Guinea-Bissau', 'North Macedonia': 'Macedonia',
  'Falkland Islands': 'Falkland Is.', 'Mariana Islands': 'N. Mariana Is.', 'New Caledonia': 'New Caledonia',
  'Micronesia': 'Micronesia', 'Norfolk Island': 'Norfolk Island', 'American Samoa': 'American Samoa',
  'Sint Maarten': 'Sint Maarten', 'St. Martin': 'St-Martin', 'Bonaire': 'Netherlands', 'South Cook Islands': 'Cook Is.',
  'Sov Mil Order of Malta': 'Italy', 'United Nations HQ': 'United States of America',
  'East Malaysia': 'Malaysia', 'West Malaysia': 'Malaysia', 'Palestine': 'Palestine', 'Svalbard': 'Norway',
  'Corsica': 'France', 'Dodecanese': 'Greece', 'Aruba': 'Aruba', 'Montserrat': 'Montserrat',
  'Fed. Rep. of Germany': 'Germany', 'Slovak Republic': 'Slovakia', 'European Russia': 'Russia', 'Asiatic Russia': 'Russia',
  England: 'United Kingdom', Scotland: 'United Kingdom', Wales: 'United Kingdom',
  'US Virgin Islands': 'U.S. Virgin Is.', 'Aland Islands': 'Åland', 'St. Helena': 'Saint Helena',
  'Bosnia-Herzegovina': 'Bosnia and Herz.', 'Czech Republic': 'Czechia', 'Republic of Korea': 'South Korea',
  'Dominican Republic': 'Dominican Rep.', 'Trinidad & Tobago': 'Trinidad and Tobago', 'Faroe Islands': 'Faeroe Is.',
  Curacao: 'Curaçao', 'British Virgin Islands': 'British Virgin Is.', 'Cayman Islands': 'Cayman Is.',
  'St. Pierre & Miquelon': 'St. Pierre and Miquelon', 'Marshall Islands': 'Marshall Is.', 'Pitcairn Island': 'Pitcairn Is.',
  'Asiatic Turkey': 'Turkey', 'Western Sahara': 'W. Sahara',
};

// DXCC entities that are islands of another country's polygon: [parent country, [west, south, east, north]]. The entity
// fills the parent's polygons inside its box, and the parent's own fill leaves those polygons out (Spain does not
// light the Canaries).
export const DX_PART = {
  'Madeira Islands': ['Portugal', [-17.5, 32.3, -16.0, 33.2]],
  'Canary Islands': ['Spain', [-18.5, 27.4, -13.0, 29.6]],
  Sardinia: ['Italy', [8.0, 38.8, 10.0, 41.4]],
  Martinique: ['France', [-61.3, 14.3, -60.7, 15.0]],
  'Reunion Island': ['France', [55.1, -21.5, 55.9, -20.8]],
  Azores: ['Portugal', [-31.5, 36.8, -24.9, 39.8]],
  'Balearic Islands': ['Spain', [1.1, 38.6, 4.4, 40.2]],
  Crete: ['Greece', [23.4, 34.8, 26.4, 35.8]],
  'Chatham Islands': ['New Zealand', [-177.0, -44.5, -176.0, -43.5]],
  'Eastern Kiribati': ['Kiribati', [-160.0, -12.0, -150.0, 5.0]],
  Kaliningrad: ['Russia', [19.5, 54.2, 22.9, 55.4]],
  'Northern Ireland': ['United Kingdom', [-8.2, 54.0, -5.4, 55.3]], // England, Scotland and Wales fill the rest
  'European Turkey': ['Turkey', [25.6, 40.0, 29.2, 42.2]], // Thrace: Asiatic Turkey fills the rest
  'French Guiana': ['France', [-54.7, 2.0, -51.5, 5.9]],
  'Galapagos Islands': ['Ecuador', [-92.2, -1.6, -89.1, 0.8]],
};
const inBox = ([lon, lat], [w, s, e, n]) => lon >= w && lon <= e && lat >= s && lat <= n;
// The feature's polygons kept by keep(polygon); null when none is. A polygon is in a box when its whole outer ring is.
const polyInBox = (poly, b) => poly[0].every(q => inBox(q, b));
function polygons(f, keep) {
  const g = f.geometry, polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
  const kept = polys.filter(keep);
  if (!kept.length) return null;
  return { type: 'Feature', properties: f.properties, geometry: { type: 'MultiPolygon', coordinates: kept } };
}

// DXCC entities that get no fill: no polygon of their own in the 50m countries (Guantanamo Bay is inside Cuba's
// main polygon; Ceuta and Melilla and the small Pacific and Indian Ocean islands are not drawn at this scale).
export const DX_NO_POLYGON = new Set(['Ceuta & Melilla', 'Guantanamo Bay', 'Central Kiribati', 'Christmas Island',
  'Cocos Island', 'Kure Island', 'Ogasawara', 'Rodriguez Island', 'Tuvalu', 'South Shetland Islands']);
// DXCC entities that are a US state.
export const DX_STATE = { Alaska: 'AK', Hawaii: 'HI' };

// loc: { name, region }; regions: the data file's region -> admin-1 codes; lookups: admin(key 'USA:WA'),
// country(name) -> feature or undefined. Returns a feature, a FeatureCollection (a call area's states), or null.
export function entityFeature(loc, regions, { admin, country }) {
  if (loc.region) {
    const cc = loc.region.startsWith('US') ? 'USA' : 'CAN';
    const parts = (regions[loc.region] || []).map(c => admin(`${cc}:${c}`));
    if (!parts.length || parts.some(f => !f)) return null;
    return parts.length === 1 ? parts[0] : { type: 'FeatureCollection', features: parts };
  }
  if (DX_STATE[loc.name]) return admin(`USA:${DX_STATE[loc.name]}`) || null;
  if (DX_NO_POLYGON.has(loc.name)) return null;
  const part = DX_PART[loc.name];
  if (part) {
    const parent = country(part[0]);
    return parent ? polygons(parent, poly => polyInBox(poly, part[1])) : null;
  }
  const name = DX_COUNTRY[loc.name] || loc.name, f = country(name);
  if (!f) return null;
  const boxes = Object.values(DX_PART).filter(([c]) => c === name).map(([, b]) => b);
  return boxes.length ? polygons(f, poly => !boxes.some(b => polyInBox(poly, b))) : f;
}
