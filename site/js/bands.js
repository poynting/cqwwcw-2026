// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Justin McAllister K5EM
// Band activity chart (after cwskimviz's band chart): one small column per band in the data, in the band's colour,
// as tall as its count against the busiest band, with the count above and the band below. The count is the number
// of that band's spots on the map now (within the fade window). Clicking a band shows only that band; clicking
// it again shows all. Text is set only through textContent.
import { bandColor } from './replay-core.js';

export function createBandChart(el, { onPick }) {
  let items = [], selected = null, lastKey = '';
  el.setAttribute('role', 'group');
  el.setAttribute('aria-label', 'Spots on the map per band; click a band to show only it');

  function setBands(bands) {
    el.textContent = '';
    lastKey = '';
    items = bands.map(band => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'hb';
      btn.dataset.band = band;
      const n = document.createElement('span');
      n.className = 'n';
      n.textContent = '0';
      const box = document.createElement('span');
      box.className = 'colbox';
      const col = document.createElement('span');
      col.className = 'col';
      col.style.setProperty('--c', bandColor(band));
      col.style.setProperty('--c-light', bandColor(band, 'light')); // css/app.css picks it in the light theme
      col.style.height = '0%';
      box.append(col);
      const lab = document.createElement('span');
      lab.className = 'lab';
      lab.textContent = band;
      btn.append(n, box, lab);
      btn.addEventListener('click', () => onPick(band));
      el.append(btn);
      return { band, btn, n, col };
    });
    show();
  }

  function show() {
    el.classList.toggle('filtered', !!selected);
    for (const it of items) {
      const on = it.band === selected;
      it.btn.setAttribute('aria-pressed', String(on));
      it.btn.title = on ? `Showing only ${it.band}: click to show all bands` : `Show only ${it.band}`;
    }
  }

  // counts[k] belongs to the k-th band passed to setBands.
  function update(counts, sel) {
    if (sel !== selected) { selected = sel; show(); }
    const key = Array.prototype.join.call(counts, ',');
    if (key === lastKey) return;
    lastKey = key;
    let max = 1;
    for (const c of counts) if (c > max) max = c;
    items.forEach((it, k) => {
      const c = counts[k] || 0;
      it.n.textContent = c.toLocaleString('en-US');
      it.col.style.height = `${(100 * c) / max}%`;
      it.btn.setAttribute('aria-label', `${it.band}: ${c} spots on the map`);
    });
  }

  return { setBands, update };
}
