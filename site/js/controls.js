// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Justin McAllister K5EM
// Timeline bar: the antenna select, back / play-pause / forward buttons, the speed select, the loop and unverified
// toggles, and the scrubber (an SVG activity histogram in 10-minute bins, hour ticks and the playhead). Plain DOM; text is set only through textContent.
import { SPEEDS, ANTENNAS } from './replay-core.js';

export const HIST_BIN_MS = 10 * 60000;
const SPEED_LABELS = { '1m': '1 min', '2m': '2 min', '5m': '5 min', '10m': '10 min' };
const SVG_NS = 'http://www.w3.org/2000/svg';
const HOUR = 3600000;
const PAD_X = 9;      // keeps the playhead knob inside the svg at both ends
const TICK_H = 25;    // the two hour-label rows (UTC, then Pacific) under the histogram
const ROW_H = 12;
const LEGEND_W = 30;  // the "UTC" / "PDT" row legend at the left, where the scrubber is wide enough
const LEGEND_MIN_W = 480;
const KNOB_R = 5.5;
const DAY = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' });
// Pacific time from Intl (the offset and the PDT/PST abbreviation follow the date).
const PT = 'America/Los_Angeles';
const PT_PARTS = new Intl.DateTimeFormat('en-US', { weekday: 'short', hour: 'numeric', hour12: true, timeZone: PT });
const PT_ZONE = new Intl.DateTimeFormat('en-US', { timeZone: PT, timeZoneName: 'short' });
const ptParts = t => Object.fromEntries(PT_PARTS.formatToParts(t).map(p => [p.type, p.value]));
// "9a", "2p", "12a"
const ptHour = p => `${p.hour}${(p.dayPeriod || '').toLowerCase().startsWith('p') ? 'p' : 'a'}`;
const ptZone = t => (PT_ZONE.formatToParts(t).find(p => p.type === 'timeZoneName') || {}).value || 'PT';
const VALUE_TEXT = new Intl.DateTimeFormat('en-US', {
  weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'UTC',
});

function h(tag, attrs = {}, parent = null, text = null) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text !== null) e.textContent = text;
  if (parent) parent.append(e);
  return e;
}
function s(tag, attrs = {}, parent = null) {
  const e = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (parent) parent.append(e);
  return e;
}
// 16x16 icons, drawn with paths so they look the same on every platform (no emoji glyphs).
const ICONS = {
  play: 'M5 3.2v9.6c0 .5.5.8.9.5l7.4-4.8a.6.6 0 0 0 0-1L5.9 2.7c-.4-.3-.9 0-.9.5z',
  pause: 'M4 3h3v10H4zM9 3h3v10H9z',
  back: 'M8 3.5v9L2.2 8zM14.5 3.5v9L8.7 8z',
  fwd: 'M8 3.5v9L13.8 8zM1.5 3.5v9L7.3 8z',
};
function icon(name) {
  const svg = s('svg', { viewBox: '0 0 16 16', width: 16, height: 16, 'aria-hidden': 'true', focusable: 'false' });
  s('path', { d: ICONS[name], fill: 'currentColor' }, svg);
  return svg;
}

export function createControls(barEl, { timeline, hist, state, on }) {
  barEl.textContent = '';
  barEl.setAttribute('role', 'toolbar');
  // Two groups: the filters (antenna, unverified) and the transport (back, play, forward, speed, loop). In one row
  // on wide screens; phones show only the transport.
  const btns = h('div', { class: 'bar-btns' }, barEl);
  const filters = h('div', { class: 'bar-group bar-filters' }, btns);
  const transport = h('div', { class: 'bar-group bar-transport' }, btns);

  // Antenna: both, or one (each with both skimmer programs)
  const antSel = h('select', { class: 'sel sel-ant', 'aria-label': 'Antenna', title: 'Antenna' }, filters);
  for (const a of ANTENNAS) h('option', { value: a.key }, antSel, a.label);
  antSel.value = state.ant;
  antSel.addEventListener('change', () => on.setAntenna(antSel.value));

  // Transport
  const back = h('button', { class: 'btn bar-btn', type: 'button', 'aria-label': 'Back 30 minutes', title: 'Back 30 minutes (←)' }, transport);
  back.append(icon('back'));
  const play = h('button', { class: 'btn bar-btn bar-play', type: 'button' }, transport);
  const fwd = h('button', { class: 'btn bar-btn', type: 'button', 'aria-label': 'Forward 30 minutes', title: 'Forward 30 minutes (→)' }, transport);
  fwd.append(icon('fwd'));
  back.addEventListener('click', () => on.step(-1));
  fwd.addEventListener('click', () => on.step(1));
  play.addEventListener('click', () => on.playPause());

  // Speed: how long the whole 48 hours take to replay
  const speedWrap = h('label', { class: 'bar-speed', title: 'Replay length for the whole 48 hours' }, transport);
  h('span', { class: 'bar-label' }, speedWrap, 'Replay');
  const speedSel = h('select', { class: 'sel sel-speed', 'aria-label': 'Replay length for the whole 48 hours' }, speedWrap);
  for (const k of Object.keys(SPEEDS)) h('option', { value: k }, speedSel, SPEED_LABELS[k] || k);
  speedSel.value = state.speed;
  speedSel.addEventListener('change', () => on.setSpeed(speedSel.value));

  // Loop toggle
  const loopBtn = h('button', { class: 'btn bar-toggle', type: 'button', title: 'Loop or stop at the end' }, transport);
  let loop = !!state.loop;
  const showLoop = () => {
    loopBtn.textContent = loop ? 'Loop' : 'Stop at end';
    loopBtn.setAttribute('aria-pressed', String(loop));
    loopBtn.setAttribute('aria-label', loop ? 'Loop: on' : 'Loop: off, stops at the end');
  };
  showLoop();
  loopBtn.addEventListener('click', () => { loop = !loop; showLoop(); on.setLoop(loop); });

  // Unverified spots: off by default (they are often busts, which would inflate the zone count)
  const unvBtn = h('button', { class: 'btn bar-toggle bar-unv', type: 'button',
    title: 'Also show unverified spots (no RBN or POTA confirmation; often busts)' }, filters, 'Unverified');
  let unv = !!state.unverified;
  const showUnv = () => {
    unvBtn.setAttribute('aria-pressed', String(unv));
    unvBtn.setAttribute('aria-label', unv ? 'Unverified spots: shown' : 'Unverified spots: hidden');
  };
  showUnv();
  unvBtn.addEventListener('click', () => { unv = !unv; showUnv(); on.setUnverified(unv); });

  // ---- scrubber ----
  const scrub = h('div', {
    class: 'scrub', role: 'slider', tabindex: '0', 'aria-label': 'Replay time',
    'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0',
  }, barEl);
  const svg = s('svg', { class: 'scrub-svg', 'aria-hidden': 'true' }, scrub);
  const defs = s('defs', {}, svg);
  const clip = s('clipPath', { id: 'scrub-played' }, defs);
  const clipRect = s('rect', { x: 0, y: 0, width: 0, height: 0 }, clip);
  const track = s('rect', { class: 'scrub-track' }, svg);
  const histBase = s('path', { class: 'scrub-hist' }, svg);
  const histPlayed = s('path', { class: 'scrub-hist played', 'clip-path': 'url(#scrub-played)' }, svg);
  const ticksG = s('g', { class: 'scrub-ticks' }, svg);
  const head = s('g', { class: 'scrub-head' }, svg);
  const headLine = s('line', { class: 'scrub-head-line' }, head);
  const headKnob = s('circle', { class: 'scrub-head-knob', r: KNOB_R }, head);

  let tl = timeline, bins = hist, W = 0, H = 0, x0 = PAD_X, x1 = PAD_X, histTop = 0, histBot = 0;
  let lastX = NaN, lastPlaying = null, lastPct = -1, lastMin = NaN, lastT = tl.start;
  const fx = f => x0 + f * (x1 - x0);

  function build() {
    W = scrub.clientWidth; H = scrub.clientHeight;
    if (W < 10 || H < 10) return;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    const legend = W >= LEGEND_MIN_W;
    x0 = PAD_X + (legend ? LEGEND_W : 0); x1 = W - PAD_X;
    histTop = KNOB_R * 2 + 2; histBot = H - TICK_H - 2;
    track.setAttribute('x', x0); track.setAttribute('width', Math.max(0, x1 - x0));
    track.setAttribute('y', histTop); track.setAttribute('height', Math.max(0, histBot - histTop));
    clipRect.setAttribute('height', H);

    // Histogram bars on the frac scale (empty bins are skipped).
    let max = 1;
    for (const c of bins) if (c > max) max = c;
    const hh = histBot - histTop;
    const binW = fx(tl.toFrac(tl.start + HIST_BIN_MS)) - fx(0);
    const sep = binW >= 4 ? 1 : 0;
    let d = '';
    for (let i = 0; i < bins.length; i++) {
      if (!bins[i]) continue;
      const ta = tl.start + i * HIST_BIN_MS, tb = Math.min(ta + HIST_BIN_MS, tl.end);
      const a = fx(tl.toFrac(ta)), b = fx(tl.toFrac(tb)) - sep;
      if (b - a <= 0.1) continue;
      const y = histBot - Math.max(1, bins[i] / max * hh);
      d += `M${a.toFixed(1)} ${histBot}V${y.toFixed(1)}H${b.toFixed(1)}V${histBot}Z`;
    }
    histBase.setAttribute('d', d);
    histPlayed.setAttribute('d', d);

    // Hour ticks with two label rows at the same ticks: UTC ("16Z Sat", "18Z", ... "00Z Sun") and Pacific ("9a Sat",
    // "11a", ... "5p Sat"). The hour comes first, so it sits at its tick: labels with a day begin at the tick, plain
    // hours are centred on it; the last label, at the right edge, ends there and so reads day first ("Mon 00Z",
    // "Sun 5p"). A Pacific label adds the day where the UTC one does and where the Pacific date changes. Labels are
    // spaced (by the wider of the two rows) so they do not collide.
    ticksG.textContent = '';
    if (legend) {
      const zone = ptZone(tl.start);
      for (const [txt, y] of [['UTC', H - 2 - ROW_H], [zone, H - 2]]) {
        const e = s('text', { x: 0, y, 'text-anchor': 'start', class: 'scrub-label scrub-legend' }, ticksG);
        e.textContent = txt;
      }
    }
    const pxPerHour = (x1 - x0) * tl.toFrac(tl.start + HOUR);
    const step = [1, 2, 3, 4, 6, 12].find(st => st * pxPerHour >= 40) || 24;
    const placed = [];
    const cands = [];
    const t0 = Math.ceil(tl.start / HOUR) * HOUR;
    for (let t = t0; t <= tl.end; t += HOUR) {
      const x = fx(tl.toFrac(t)), hr = new Date(t).getUTCHours();
      s('line', { x1: x, x2: x, y1: histBot, y2: histBot + (hr % step === 0 ? 4 : 2), class: 'scrub-tick' }, ticksG);
      const first = t === t0;
      if (hr % step === 0 || first) {
        const day = first || hr === 0, pp = ptParts(t), pday = day || ptHour(pp) === '12a';
        cands.push({ x, t, utc: `${String(hr).padStart(2, '0')}Z`, uDay: day ? DAY.format(t) : '', pt: ptHour(pp),
          pDay: pday ? pp.weekday : '', pri: first ? 0 : hr === 0 ? 1 : 2 });
      }
    }
    cands.sort((p, q) => p.pri - q.pri || p.x - q.x);
    const lastTickX = cands.reduce((m, c) => Math.max(m, c.x), -Infinity);
    const minL = legend ? LEGEND_W : 0;
    for (const c of cands) {
      const dayed = c.uDay || c.pDay;
      const txtU = c.uDay ? `${c.utc} ${c.uDay}` : c.utc, txtP = c.pDay ? `${c.pt} ${c.pDay}` : c.pt;
      const w = Math.max(txtU.length, txtP.length) * 6.4;
      let left, anchor, tx;
      if (dayed) { left = c.x; anchor = 'start'; tx = c.x; } else { left = c.x - w / 2; anchor = 'middle'; tx = c.x; }
      if (left < minL) { left = minL; anchor = 'start'; tx = Math.max(c.x, minL); }
      const atEnd = left + w > W - 1 || (dayed && c.x === lastTickX && c.x + w > W - 1);
      if (atEnd) { left = W - w; anchor = 'end'; tx = W; }
      if (placed.some(([l, r]) => left < r + 6 && left + w > l - 6)) continue;
      placed.push([left, left + w]);
      // At the right edge the label ends at the tick: day first, so the hour is the part nearest the tick.
      const rev = anchor === 'end';
      const u = s('text', { x: tx, y: H - 2 - ROW_H, 'text-anchor': anchor, class: 'scrub-label' }, ticksG);
      u.textContent = rev && c.uDay ? `${c.uDay} ${c.utc}` : txtU;
      const p = s('text', { x: tx, y: H - 2, 'text-anchor': anchor, class: 'scrub-label scrub-label-pt' }, ticksG);
      p.textContent = rev && c.pDay ? `${c.pDay} ${c.pt}` : txtP;
    }
    headLine.setAttribute('y1', KNOB_R); headLine.setAttribute('y2', histBot);
    headKnob.setAttribute('cy', KNOB_R + 0.5);
    lastX = NaN;
    place(lastT);
  }

  function place(t) {
    lastT = t;
    const f = tl.toFrac(t), x = fx(f);
    if (!(Math.abs(x - lastX) < 0.2)) {
      lastX = x;
      head.setAttribute('transform', `translate(${x.toFixed(2)},0)`);
      clipRect.setAttribute('width', Math.max(0, x).toFixed(2));
    }
    const pct = Math.round(f * 100);
    if (pct !== lastPct) { lastPct = pct; scrub.setAttribute('aria-valuenow', String(pct)); }
    const min = Math.floor(t / 60000);
    if (min !== lastMin) { lastMin = min; scrub.setAttribute('aria-valuetext', `${VALUE_TEXT.format(t)} UTC`); }
  }

  function showPlaying(playing) {
    if (playing === lastPlaying) return;
    lastPlaying = playing;
    play.textContent = '';
    play.append(icon(playing ? 'pause' : 'play'));
    const label = playing ? 'Pause' : 'Play';
    play.setAttribute('aria-label', label);
    play.title = `${label} (space)`;
  }

  // Pointer drag: hold playback, follow the pointer, restore on release.
  let dragId = null;
  const fracAt = ev => {
    const r = scrub.getBoundingClientRect();
    return Math.min(Math.max((ev.clientX - r.left - x0) / Math.max(1, x1 - x0), 0), 1);
  };
  scrub.addEventListener('pointerdown', ev => {
    if (dragId !== null || (ev.pointerType === 'mouse' && ev.button !== 0)) return;
    dragId = ev.pointerId;
    try { scrub.setPointerCapture(ev.pointerId); } catch { /* the pointer may already be gone */ }
    scrub.classList.add('dragging');
    ev.preventDefault();
    on.dragStart();
    on.seekFrac(fracAt(ev));
  });
  scrub.addEventListener('pointermove', ev => { if (ev.pointerId === dragId) on.seekFrac(fracAt(ev)); });
  const end = ev => {
    if (ev.pointerId !== dragId) return;
    dragId = null;
    scrub.classList.remove('dragging');
    on.dragEnd();
  };
  scrub.addEventListener('pointerup', end);
  scrub.addEventListener('pointercancel', end);
  scrub.addEventListener('lostpointercapture', end);
  // The slider's own keys (Left and Right step, as anywhere on the page): Home and End, and Up and Down as a step.
  scrub.addEventListener('keydown', ev => {
    if (ev.key === 'Home' || ev.key === 'End') {
      ev.preventDefault();
      on.seekFrac(ev.key === 'Home' ? 0 : 1);
    } else if (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') {
      ev.preventDefault();
      on.step(ev.key === 'ArrowDown' ? -1 : 1);
    }
  });

  // Keyboard on this document only (inside an iframe it gets keys only when the frame has focus).
  window.addEventListener('keydown', ev => {
    if (ev.ctrlKey || ev.metaKey || ev.altKey || ev.defaultPrevented) return;
    const tag = ev.target && ev.target.tagName;
    if (tag === 'SELECT' || tag === 'INPUT' || tag === 'TEXTAREA') return;
    if (ev.key === ' ' || ev.code === 'Space') {
      if (tag === 'BUTTON') return; // the focused button handles its own activation
      ev.preventDefault();
      on.playPause();
    } else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
      ev.preventDefault();
      on.step(ev.key === 'ArrowLeft' ? -1 : 1);
    }
  });

  new ResizeObserver(() => build()).observe(scrub);
  showPlaying(false);
  build();

  return {
    update(t, playing) { showPlaying(!!playing); place(t); },
    setTimeline(newTl, newHist) {
      tl = newTl;
      if (newHist) bins = newHist;
      build();
    },
  };
}
