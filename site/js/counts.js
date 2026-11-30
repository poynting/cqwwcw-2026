// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Justin McAllister K5EM
// Cumulative count bars, beside the band chart and in its size and style: the distinct CQ zones (of 40) and DXCC
// entities heard so far, under the antenna, unverified and band filters. Each column is as tall as its count against
// its total: 40 for zones; DXCC has no fixed total, so its column is scaled to the final count under the same
// filters. Text is set only through textContent.
import { ZONES } from './replay-core.js';

const BARS = [
  { key: 'zones', label: 'Zones', name: 'CQ zones' },
  { key: 'entities', label: 'DXCC', name: 'DXCC entities' },
];

export function createCountBars(el) {
  let totals = null, lastKey = '';
  el.setAttribute('role', 'group');
  el.setAttribute('aria-label', 'CQ zones and DXCC entities heard so far');
  const items = BARS.map(b => {
    const box = document.createElement('div');
    box.className = 'hb cb';
    box.dataset.count = b.key;
    box.setAttribute('role', 'img');
    const n = document.createElement('span');
    n.className = 'n';
    const colbox = document.createElement('span');
    colbox.className = 'colbox';
    const col = document.createElement('span');
    col.className = 'col';
    col.style.height = '0%';
    colbox.append(col);
    const lab = document.createElement('span');
    lab.className = 'lab';
    lab.textContent = b.label;
    box.append(n, colbox, lab);
    el.append(box);
    return { ...b, box, n, col };
  });

  // finalEntities: the DXCC count at the end of the window under the current filters.
  function setTotals(finalEntities) {
    totals = { zones: ZONES, entities: finalEntities };
    el.hidden = false;
    lastKey = '';
  }

  // counts: countsAt(cumulative, t).
  function update(counts) {
    if (!totals) return;
    const key = `${counts.zones},${counts.entities},${totals.entities}`;
    if (key === lastKey) return;
    lastKey = key;
    for (const it of items) {
      const c = counts[it.key], tot = totals[it.key];
      it.n.textContent = it.key === 'zones' ? `${c}/${tot}` : String(c);
      it.col.style.height = `${Math.min(100, (100 * c) / Math.max(tot, 1))}%`;
      const of = it.key === 'zones' ? `of ${tot}` : `of ${tot} by the end`;
      it.box.setAttribute('aria-label', `${it.name} heard so far: ${c} ${of}`);
      it.box.title = `${it.name} heard so far: ${c} ${of}`;
    }
  }

  return { setTotals, update };
}
