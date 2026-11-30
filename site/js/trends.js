// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Justin McAllister K5EM
// Trend charts (top right): two small line charts of the cumulative spots and unique calls heard over the 48 hours,
// under the current filters. Each is one series on its own axis, from 0 to its final value: the part up to the
// replay time is drawn in the accent colour over the faint rest of the window, with a dot at the replay time, and
// the value up to then is in the header. Hovering a chart shows the time and value under the pointer instead. Plain
// DOM and SVG; text is set only through textContent.
import { cumulativeSeries } from './replay-core.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const W = 168, H = 36, PAD = 3;          // the SVG's viewBox; PAD keeps the 2 px line and the dot inside
const BIN_MS = 10 * 60000;
const NUM = new Intl.NumberFormat('en-US');
const WHEN = new Intl.DateTimeFormat('en-US', { weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'UTC' });
const CHARTS = [
  { key: 'spots', label: 'Spots', times: cum => cum.times },
  { key: 'calls', label: 'Unique calls', times: cum => cum.calls },
];

const svgEl = (tag, attrs, parent) => {
  const e = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  parent.append(e);
  return e;
};

export function createTrends(el) {
  el.setAttribute('role', 'group');
  el.setAttribute('aria-label', 'Spots and unique calls heard over the 48 hours');
  let start = 0, end = 1, live = { spots: 0, calls: 0 }, lastX = NaN;
  const x = t => PAD + (W - 2 * PAD) * Math.min(Math.max((t - start) / (end - start), 0), 1);
  const items = CHARTS.map((c, idx) => {
    const box = document.createElement('div');
    box.className = 'trend';
    box.dataset.trend = c.key;
    const head = document.createElement('div');
    head.className = 'trend-head';
    const lab = document.createElement('span');
    lab.className = 'trend-label';
    lab.textContent = c.label;
    const val = document.createElement('span');
    val.className = 'trend-value';
    head.append(lab, val);
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('aria-hidden', 'true');
    const clipId = `trend-clip-${idx}`;
    const clip = svgEl('rect', { x: 0, y: 0, width: 0, height: H }, svgEl('clipPath', { id: clipId }, svgEl('defs', {}, svg)));
    svgEl('line', { class: 'trend-base', x1: PAD, x2: W - PAD, y1: H - PAD, y2: H - PAD }, svg);
    const rest = svgEl('path', { class: 'trend-rest' }, svg);
    const played = svgEl('path', { class: 'trend-line', 'clip-path': `url(#${clipId})` }, svg);
    const hair = svgEl('line', { class: 'trend-hair', y1: 0, y2: H, visibility: 'hidden' }, svg);
    const dot = svgEl('circle', { class: 'trend-dot', r: 3 }, svg);
    box.append(head, svg);
    el.append(box);
    const it = { ...c, box, val, rest, played, clip, dot, hair, svg, series: null, max: 1, hover: null };
    // Hover: the time and the value under the pointer, with a hairline; leaving shows the replay time again.
    svg.addEventListener('pointermove', ev => {
      if (!it.series) return;
      const r = svg.getBoundingClientRect(), f = (ev.clientX - r.left) / Math.max(r.width, 1);
      const k = Math.round(Math.min(Math.max((f * W - PAD) / (W - 2 * PAD), 0), 1) * (it.series.length - 1));
      const t = Math.min(start + k * BIN_MS, end);
      it.hover = `${WHEN.format(t)}Z · ${NUM.format(it.series[k])}`;
      hair.setAttribute('x1', x(t)); hair.setAttribute('x2', x(t));
      hair.setAttribute('visibility', 'visible');
      show(it);
    });
    svg.addEventListener('pointerleave', () => { it.hover = null; hair.setAttribute('visibility', 'hidden'); show(it); });
    return it;
  });

  const y = (it, v) => H - PAD - (H - 2 * PAD) * v / it.max;
  function show(it) {
    it.val.textContent = it.hover || NUM.format(live[it.key]);
    it.box.title = `${it.label} heard so far: ${NUM.format(live[it.key])} (of ${NUM.format(it.max)} by the end)`;
  }

  // cum: replay-core cumulative() under the current filters; [t0, t1]: the window.
  function setSeries(cum, t0, t1) {
    start = t0; end = t1; lastX = NaN;
    for (const it of items) {
      it.hover = null; // a hovered value belonged to the old series: the next pointer move shows the new one
      it.hair.setAttribute('visibility', 'hidden');
      it.series = cumulativeSeries(it.times(cum), start, end, BIN_MS);
      it.max = Math.max(1, it.series[it.series.length - 1]);
      let d = '';
      it.series.forEach((v, k) => { d += `${k ? 'L' : 'M'}${x(Math.min(start + k * BIN_MS, end)).toFixed(1)} ${y(it, v).toFixed(1)}`; });
      it.rest.setAttribute('d', d);
      it.played.setAttribute('d', d);
    }
  }

  // t: the replay time; counts: countsAt(cum, t) (spots, calls).
  function update(t, counts) {
    live = counts;
    const px = x(t);
    for (const it of items) {
      if (!it.series) continue;
      if (px !== lastX) {
        it.clip.setAttribute('width', px.toFixed(2));
        it.dot.setAttribute('cx', px.toFixed(2));
        it.dot.setAttribute('cy', y(it, counts[it.key]).toFixed(2));
      }
      show(it);
    }
    lastX = px;
  }

  return { setSeries, update };
}
