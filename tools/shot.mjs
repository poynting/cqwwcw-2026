#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Justin McAllister K5EM
// Screenshots, gesture checks and frame timing for the replay page, in headless Chromium (Playwright).
//
//   node tools/shot.mjs [--url URL] [--out DIR] [--sizes 1440x900,390x844] [--touch] [--embedded]
//                       [--gestures] [--perf SECONDS] [--headed] [--wait MS] [--eval JS]
//                       [--channel chrome] [--browser-args "--disable-gpu ..."]
//   node tools/shot.mjs --scenario NAME[,NAME...]|all [--out DIR]
//
// Scenarios: autoplay, layout, zones, filters, proj, zoomto, theme, embed, gestures, load, perf. Each prints PASS/FAIL
// lines and saves screenshots to --out (default: the system temp dir's cq-ww-skimviz-shots); the run exits nonzero if
// any check fails.
//
// It serves site/ itself on a free port. URL is relative to site/ (default index.html) or absolute.
// --embedded loads the page in an iframe inside a scrollable host page. --gestures runs wheel, Ctrl+wheel,
// mouse drag, one-finger touch drag and two-finger pinch (CDP touch) and checks window.__replay transforms;
// embedded, a plain wheel and a one-finger drag must not move the map. --perf waits SECONDS and prints
// window.__replay.stats (rAF frame deltas) as JSON. --eval runs JS (an expression, awaited) in the page once it
// is ready, then waits MS again before the screenshot. Exits nonzero on a failed check or a page error.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { decodeSpots, spotMask, cumulative, countsAt, ZONES } from '../site/js/replay-core.js';

const TOOLS = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'site');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
};

function parseArgs(argv) {
  const a = { url: 'index.html', out: path.join(os.tmpdir(), 'cq-ww-skimviz-shots'), sizes: '1440x900,390x844',
    touch: false, embedded: false, gestures: false, perf: 0, headed: false, wait: 400, eval: null, channel: null,
    browserArgs: '', scenario: null };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i].replace(/^--/, '');
    if (['touch', 'embedded', 'gestures', 'headed'].includes(k)) a[k] = true;
    else if (['url', 'out', 'sizes', 'perf', 'wait', 'eval', 'channel', 'browser-args', 'scenario'].includes(k)) {
      a[k.replace(/-(\w)/g, (_, c) => c.toUpperCase())] = argv[++i];
    }
    else { console.error(`unknown argument: ${argv[i]}`); process.exit(2); }
  }
  a.perf = Number(a.perf) || 0;
  a.wait = Number(a.wait) || 0;
  a.sizes = a.sizes.split(',').map(s => s.trim().split('x').map(Number));
  return a;
}

function hostPage(src) {
  const esc = src.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{margin:0;font:15px system-ui;background:#f4f4f0;color:#222}p{margin:12px}
iframe{display:block;width:100%;height:calc(100vh - 90px);border:0}</style></head><body>
<p>Host page above the embedded replay.</p><iframe id="replay" src="${esc}" title="K5EM skimmer replay"></iframe>
${'<p>Host page content below the frame, so the page scrolls.</p>'.repeat(40)}</body></html>`;
}

function serve() {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/__host.html') {
      res.writeHead(200, { 'content-type': TYPES['.html'] });
      res.end(hostPage(u.searchParams.get('src') || 'index.html'));
      return;
    }
    if (u.pathname === '/embed-test.html') {
      fs.readFile(path.join(TOOLS, 'embed-test.html'), (e, body) => {
        if (e) { res.writeHead(404).end('not found'); return; }
        res.writeHead(200, { 'content-type': TYPES['.html'], 'cache-control': 'no-store' }).end(body);
      });
      return;
    }
    const file = path.join(ROOT, path.normalize(decodeURIComponent(u.pathname)).replace(/^([/\\])+/, ''));
    if (!file.startsWith(ROOT + path.sep) && file !== ROOT) { res.writeHead(403).end(); return; }
    fs.stat(file, (err, st) => {
      const f = !err && st.isDirectory() ? path.join(file, 'index.html') : file;
      fs.readFile(f, (err2, body) => {
        if (err2) { res.writeHead(404, { 'content-type': TYPES['.txt'] }).end('not found'); return; }
        res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
        res.end(body);
      });
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

// --channel (e.g. chrome: the installed Google Chrome), else Playwright's pinned browser if present, otherwise
// the newest cached headless shell.
async function launch(headed, channel, browserArgs) {
  const args = browserArgs ? browserArgs.split(/\s+/).filter(Boolean) : [];
  if (channel) return chromium.launch({ headless: !headed, channel, args });
  try { return await chromium.launch({ headless: !headed, args }); } catch (err) {
    const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(os.homedir(), '.cache', 'ms-playwright');
    const dirs = fs.existsSync(cache) ? fs.readdirSync(cache) : [];
    const pick = (prefix, rel) => dirs.filter(d => d.startsWith(prefix))
      .sort((x, y) => Number(y.split('-').pop()) - Number(x.split('-').pop()))
      .map(d => path.join(cache, d, rel)).find(p => fs.existsSync(p));
    const exe = headed ? pick('chromium-', 'chrome-linux64/chrome') || pick('chromium-', 'chrome-linux/chrome')
      : pick('chromium_headless_shell-', 'chrome-headless-shell-linux64/chrome-headless-shell');
    if (!exe) throw err;
    console.error(`note: using cached browser ${exe}`);
    return chromium.launch({ headless: !headed, executablePath: exe, args });
  }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const sameT = (a, b) => Math.abs(a.k - b.k) < 1e-9 && Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6;
const isIdentity = t => Math.abs(t.k - 1) < 1e-6 && Math.abs(t.x) < 0.5 && Math.abs(t.y) < 0.5;

async function appFrame(page, embedded) {
  if (!embedded) return page.mainFrame();
  const handle = await page.waitForSelector('#replay');
  return handle.contentFrame();
}

// Where some places land on screen, and whether the HUD covers them.
async function layoutReport(frame) {
  return frame.evaluate(() => {
    const view = window.__replay.view;
    const box = id => { const r = document.getElementById(id).getBoundingClientRect(); return r.width ? r : null; };
    const m = box('main'), hud = box('hud');
    const inside = (r, x, y) => !!r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    const pts = { k5em: [-122.29, 47.69], tokyo: [139.7, 35.7], berlin: [13.4, 52.5], miami: [-80.19, 25.76],
      sydney: [151.2, -33.9], honolulu: [-157.86, 21.31] };
    const out = {};
    for (const [n, ll] of Object.entries(pts)) {
      const p = view.projection(ll);
      if (!p) { out[n] = { visible: false }; continue; }
      const [x, y] = view.transform.apply(p);
      const vx = x + m.left, vy = y + m.top;
      out[n] = { x: Math.round(vx), y: Math.round(vy),
        visible: vx >= m.left && vx <= m.right && vy >= m.top && vy <= m.bottom, underHud: inside(hud, vx, vy) };
    }
    return { main: { w: view.width, h: view.height, dpr: view.dpr, proj: view.projectionKind }, points: out };
  });
}

async function gestureChecks(page, frame, embedded, cdp) {
  const results = [];
  const T = () => frame.evaluate(() => { const t = window.__replay.view.transform; return { k: t.k, x: t.x, y: t.y }; });
  const settle = () => sleep(160);
  const fmt = t => t ? `k=${t.k.toFixed(3)} x=${t.x.toFixed(0)} y=${t.y.toFixed(0)}` : '';
  const check = (name, ok, { want, before, after, hint } = {}) => results.push({ name, ok,
    line: `${ok ? 'PASS' : 'FAIL'} ${name}${want ? ` (want ${want})` : ''}${before ? `: ${fmt(before)} -> ${fmt(after)}`
      : after ? `: ${fmt(after)}` : ''}${hint ? `: ${JSON.stringify(hint)}` : ''}` });
  const mb = await frame.locator('#main').boundingBox();
  const cx = mb.x + mb.width * 0.68, cy = mb.y + mb.height * 0.45;
  const expectMove = (name, before, after, want) =>
    check(name, want ? !sameT(before, after) : sameT(before, after), { want: want ? 'changed' : 'unchanged', before, after });

  // 1. plain wheel on the main map
  let b = await T();
  await page.mouse.move(cx, cy);
  await page.mouse.wheel(0, embedded ? 240 : -240);
  await settle();
  expectMove('main: plain wheel', b, await T(), !embedded);
  if (embedded) {
    // The blocked wheel scrolls the host page instead; scroll back so the boxes measured above stay valid.
    const scrolled = await page.evaluate(() => window.scrollY);
    check('embedded: plain wheel scrolls the host page', scrolled > 0, { hint: { scrollY: scrolled } });
    await page.evaluate(() => window.scrollTo(0, 0));
    await settle();
    const hint = await frame.evaluate(() => {
      const h = document.getElementById('hint');
      return { shown: h.classList.contains('show'), text: h.textContent };
    });
    check('embedded: hint after blocked wheel', hint.shown && /Ctrl \+ scroll to zoom/.test(hint.text), { hint });
  }
  // 2. Ctrl + wheel
  b = await T();
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -60);
  await page.keyboard.up('Control');
  await settle();
  expectMove('main: ctrl+wheel', b, await T(), true);
  // 3. mouse drag
  b = await T();
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(cx - 10 * i, cy + 5 * i);
  await page.mouse.up();
  await settle();
  expectMove('main: mouse drag', b, await T(), true);
  // 4. one-finger touch drag
  const touch = async pts => cdp.send('Input.dispatchTouchEvent', pts);
  b = await T();
  await touch({ type: 'touchStart', touchPoints: [{ x: cx, y: cy, id: 1 }] });
  for (let i = 1; i <= 8; i++) { await touch({ type: 'touchMove', touchPoints: [{ x: cx - 12 * i, y: cy - 4 * i, id: 1 }] }); await sleep(16); }
  await touch({ type: 'touchEnd', touchPoints: [] });
  await sleep(600);
  expectMove('main: one-finger touch drag', b, await T(), !embedded);
  // 5. two-finger pinch out
  b = await T();
  await touch({ type: 'touchStart', touchPoints: [{ x: cx - 30, y: cy, id: 1 }, { x: cx + 30, y: cy, id: 2 }] });
  for (let i = 1; i <= 8; i++) {
    await touch({ type: 'touchMove', touchPoints: [{ x: cx - 30 - 10 * i, y: cy, id: 1 }, { x: cx + 30 + 10 * i, y: cy, id: 2 }] });
    await sleep(16);
  }
  await touch({ type: 'touchEnd', touchPoints: [] });
  await sleep(600);
  const afterPinch = await T();
  check('main: two-finger pinch zooms in', afterPinch.k > b.k * 1.2, { before: b, after: afterPinch });
  // 6. no reset button: the zoom-to buttons move the view, resetView() (no button) restores the fit
  b = await T();
  await clickZoom(frame, 'eu');
  await sleep(900);
  expectMove('main: zoom-to EU', b, await T(), true);
  await frame.evaluate(() => window.__replay.view.resetView());
  await sleep(800);
  const rm = await T();
  check('main: resetView() restores the fit', isIdentity(rm), { after: rm });
  return results;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  fs.mkdirSync(args.out, { recursive: true });
  if (args.scenario) return runScenarios(args);
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}/`;
  let target = /^https?:/.test(args.url) ? args.url : base + args.url.replace(/^\/+/, '');
  if (args.perf && !/[?&]perf=1/.test(target)) target += (target.includes('?') ? '&' : '?') + 'perf=1';
  const pageUrl = args.embedded ? `${base}__host.html?src=${encodeURIComponent(target)}` : target;
  const browser = await launch(args.headed, args.channel, args.browserArgs);
  let failed = false;
  try {
    for (const [w, h] of args.sizes) {
      const narrow = w < 700;
      const context = await browser.newContext({
        viewport: { width: w, height: h }, deviceScaleFactor: narrow ? 2 : 1,
        hasTouch: args.touch || args.gestures, isMobile: args.touch && narrow, colorScheme: 'dark',
      });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(String(e)));
      page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
      await page.goto(pageUrl, { waitUntil: 'load' });
      const frame = await appFrame(page, args.embedded);
      await frame.waitForFunction(() => window.__replay && window.__replay.ready, null, { timeout: 20000 });
      await sleep(args.wait);
      let evalResult;
      if (args.eval) {
        evalResult = await frame.evaluate(src => Promise.resolve((0, eval)(src)), args.eval);
        await sleep(args.wait);
      }
      const tag = `${w}x${h}${args.embedded ? '-embedded' : ''}${args.touch ? '-touch' : ''}`;
      const shot = path.join(args.out, `${tag}.png`);
      await page.screenshot({ path: shot });
      const report = { size: tag, url: pageUrl, shot, layout: await layoutReport(frame) };
      if (evalResult !== undefined) report.eval = evalResult;
      if (args.gestures) {
        const cdp = await context.newCDPSession(page);
        const checks = await gestureChecks(page, frame, args.embedded, cdp);
        report.gestures = checks.map(c => c.line);
        await page.screenshot({ path: path.join(args.out, `${tag}-after-gestures.png`) });
        if (checks.some(g => !g.ok)) failed = true;
      }
      if (args.perf) {
        await sleep(args.perf * 1000);
        report.perf = await frame.evaluate(() => window.__replay.stats || null);
      }
      if (errors.length) { report.errors = errors; failed = true; }
      console.log(JSON.stringify(report, null, 1).replace(/\{\n\s+"x"[^}]*\}/g, m => m.replace(/\s*\n\s*/g, ' ')));
      await context.close();
    }
  } finally {
    await browser.close();
    server.close();
  }
  if (failed) { console.error('FAILED'); process.exit(1); }
}

// ---------------- scenarios (--scenario) ----------------
const HOUR_MS = 3600000;
// The expected counts, computed here from the data file with the page's own pure functions.
const DATA = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'cqww-cw-2026.json'), 'utf8'));
const D = decodeSpots(DATA);
const expected = (ant = 'all', unverified = false, band = null) =>
  countsAt(cumulative(D, spotMask(D, ant, unverified), band ? D.bands.indexOf(band) : -1), D.end);

async function openApp(browser, base, url, { w = 1440, h = 900, touch = false, mobile = false,
  reducedMotion = 'no-preference', colorScheme = 'dark' } = {}) {
  const context = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: w < 700 ? 2 : 1,
    hasTouch: touch, isMobile: mobile, reducedMotion, colorScheme });
  const page = await context.newPage();
  const errors = [], requests = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('request', r => requests.push(r.url()));
  await page.goto(base + url, { waitUntil: 'load' });
  return { context, page, errors, requests };
}
// Clicks a zoom-to button; on phones its row opens from the Zoom To button first.
async function clickZoom(frame, z) {
  const btn = frame.locator(`#zoom-to [data-zoom="${z}"]`);
  if (!(await btn.isVisible())) await frame.click('#zoom-menu');
  await btn.click();
}
const waitReady = frame => frame.waitForFunction(() => window.__replay && window.__replay.ready, null, { timeout: 20000 });
const state = frame => frame.evaluate(() => window.__replay.state());
const nextFrames = frame => frame.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
async function waitFor(frame, fn, arg, ms) {
  try { await frame.waitForFunction(fn, arg, { timeout: ms }); return true; } catch { return false; }
}
const iso = ms => new Date(ms).toISOString().replace('.000Z', 'Z');
// The HUD's zone and DXCC bars as shown: { zones: '39/40', entities: '161' }.
const barText = frame => frame.evaluate(() => Object.fromEntries([...document.querySelectorAll('#counts [data-count]')]
  .map(e => [e.dataset.count, e.querySelector('.n').textContent])));
// The default filters' places (confirmed, all antennas): how many there are, and how many are on the map and clear of
// the HUD and the trend charts.
const placesShown = frame => frame.evaluate(() => {
  const { view, data } = window.__replay, m = document.getElementById('main').getBoundingClientRect();
  const boxes = ['hud', 'trends'].map(id => document.getElementById(id).getBoundingClientRect());
  const n = new Uint8Array(data.locs.length);
  for (let i = 0; i < data.loc.length; i++) if (!data.unv[i]) n[data.loc[i]] = 1;
  let total = 0, shown = 0;
  data.locs.forEach((l, i) => {
    total += n[i];
    const p = view.projection([l.lon, l.lat]);
    if (!p || !n[i]) return;
    const [x, y] = view.transform.apply(p), vx = x + m.left, vy = y + m.top;
    const under = boxes.some(b => vx >= b.left && vx <= b.right && vy >= b.top && vy <= b.bottom);
    if (vx >= m.left && vx <= m.right && vy >= m.top && vy <= m.bottom && !under) shown++;
  });
  return { total, shown };
});
const urlParams = frame => frame.evaluate(() => Object.fromEntries(new URLSearchParams(location.search)));

const SCENARIOS = {
  async autoplay({ browser, base, out, check }) {
    const { context, page, errors } = await openApp(browser, base, 'index.html');
    await waitReady(page);
    const moved = await waitFor(page, () => window.__replay.firstAdvanceAt !== undefined, null, 5000);
    const t0 = await page.evaluate(() => window.__replay.time());
    await sleep(1000);
    const t1 = await page.evaluate(() => window.__replay.time());
    // 2 min for 48 h: a second of real time is 24 contest minutes
    check('autoplay: time advances about 24 contest minutes a second', moved && t1 - t0 > 15 * 60000 && t1 - t0 < 30 * 60000,
      { minutes: Math.round((t1 - t0) / 60000) });
    // On the globe, playing past Sunday 03Z pops the tip over the Azi button; a click dismisses it.
    await page.evaluate(() => window.__replay.seek(Date.parse('2026-11-29T02:59:00Z')));
    await page.waitForSelector('#proj-tip:not([hidden])', { timeout: 5000 }).catch(() => null);
    const tip = await page.evaluate(() => {
      const el = document.getElementById('proj-tip'), b = document.querySelector('#proj-toggle [data-proj="azi"]').getBoundingClientRect();
      const r = el.getBoundingClientRect();
      return { shown: !el.hidden, text: el.textContent, above: r.bottom <= b.top, overBtn: r.left <= b.right && r.right >= b.left };
    });
    await page.screenshot({ path: path.join(out, 'proj-tip.png') });
    if (tip.shown) await page.click('#bar .sel-speed'); // using any control
    const gone = await page.waitForFunction(() => document.getElementById('proj-tip').hidden, null, { timeout: 2000 })
      .then(() => true, () => false);
    check('autoplay: on the globe, Sunday 03Z pops the tip over the Azi button; using a control fades it', tip.shown
      && tip.text === 'Choose Azimuth or Mercator View to see all the spots at once' && tip.above && tip.overBtn && gone, tip);
    // Loop on: at the end the replay holds there for 2 s, then starts again.
    // Timed in the page, frame by frame, so a busy test runner does not skew it.
    const held = await page.evaluate(end => new Promise(resolve => {
      let reached = null;
      const give = setTimeout(() => resolve(null), 8000);
      window.__replay.seek(end - 60000);
      const tick = now => {
        const t = window.__replay.time();
        if (reached === null && t === end) reached = now;
        if (reached !== null && t < end - 3600000) { clearTimeout(give); resolve(now - reached); return; }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }), D.end);
    check('autoplay: with Loop on, the end holds about 2 s before the replay starts again', held !== null
      && held > 1800 && held < 2500, { heldMs: held && Math.round(held) });
    check('autoplay: no page errors', !errors.length, errors);
    await context.close();
  },

  async layout({ browser, base, out, check }) {
    for (const [w, h, tag] of [[1440, 900, 'desktop'], [390, 844, 'phone'], [844, 390, 'phone-landscape']]) {
      for (const scheme of ['dark', 'light']) {
        const { context, page, errors, requests } = await openApp(browser, base,
          'index.html?autoplay=0&t=2026-11-28T15:00:00Z', { w, h, colorScheme: scheme, touch: w < 700 || h < 500 });
        await waitReady(page);
        await sleep(600);
        const name = `layout-${tag}-${scheme}`;
        await page.screenshot({ path: path.join(out, `${name}.png`) });
        const r = await page.evaluate(() => ({
          inset: !!document.getElementById('inset'), hud: document.getElementById('hud').getBoundingClientRect().bottom,
          bar: document.getElementById('bar').getBoundingClientRect().top,
          tools: document.getElementById('main-tools').getBoundingClientRect().top,
          overflowX: document.documentElement.scrollWidth > window.innerWidth,
          barOverflow: [...document.querySelectorAll('#bar .bar-btns > *')].some(e => e.getBoundingClientRect().right > window.innerWidth + 1),
        }));
        const lay = await layoutReport(page);
        check(`${name}: no WA inset, no WA geodata requested`, !r.inset && !requests.some(u => /wa-counties/.test(u)));
        check(`${name}: K5EM on screen and clear of the HUD`, lay.points.k5em.visible && !lay.points.k5em.underHud, lay.points.k5em);
        check(`${name}: the default view is the globe`, lay.main.proj === 'globe', lay.main);
        await page.click('#proj-toggle [data-proj="azi"]');
        await sleep(400);
        const pl = await placesShown(page);
        await page.screenshot({ path: path.join(out, `${name}-azi.png`) });
        check(`${name}: the azimuthal view shows every station heard, clear of the HUD`, pl.total > 0 && pl.shown === pl.total, pl);
        check(`${name}: HUD above the map tools, nothing wider than the screen`, r.hud < r.tools && !r.overflowX && !r.barOverflow, r);
        if (w < 700) {
          // Phones: no antenna or Unverified choice; Zoom To opens the zoom-to row, which stays open after a pick and
          // closes on a tap on the map; the projection buttons are always shown.
          const vis = sel => page.locator(sel).isVisible();
          const st = { ant: await vis('#bar .sel-ant'), unv: await vis('#bar .bar-unv'), proj: await vis('#proj-toggle'),
            menu: await vis('#zoom-menu'), rowBefore: await vis('#zoom-to') };
          await page.click('#zoom-menu');
          st.opened = await vis('#zoom-to');
          await page.click('#zoom-to [data-zoom="eu"]');
          await sleep(700);
          st.afterPick = await vis('#zoom-to');
          await page.screenshot({ path: path.join(out, `${name}-zoom-open.png`) });
          const mb = await page.locator('#main').boundingBox();
          await page.mouse.click(mb.x + mb.width / 2, mb.y + mb.height * 0.45);
          await sleep(100);
          st.afterMapTap = await vis('#zoom-to');
          check(`${name}: no antenna or Unverified; Zoom To opens the zoom-to row, open after a pick, closed by a map tap`,
            !st.ant && !st.unv && st.proj && st.menu && !st.rowBefore && st.opened && st.afterPick && !st.afterMapTap, st);
        }
        check(`${name}: no page errors`, !errors.length, errors);
        await context.close();
      }
    }
  },

  async zones({ browser, base, out, check }) {
    const { context, page, errors } = await openApp(browser, base, 'index.html?autoplay=0');
    await waitReady(page);
    const at = async ms => {
      await page.evaluate(ms => window.__replay.seek(ms), ms);
      await nextFrames(page);
      return { c: await page.evaluate(() => window.__replay.counts()), bars: await barText(page) };
    };
    const start = await at(D.start), want0 = countsAt(cumulative(D, spotMask(D, 'all', false)), D.start);
    check('zones: at 00:00:00Z only the spots stamped then count, and the bar shows them', start.c.zones === want0.zones
      && start.c.spots === want0.spots && start.bars.zones === `${start.c.zones}/40`, start);
    let prev = 0, mono = true, shown = true;
    for (let h = 0; h <= 48; h += 4) {
      const r = await at(D.start + h * HOUR_MS);
      if (r.c.zones < prev) mono = false;
      if (r.bars.zones !== `${r.c.zones}/${ZONES}` || r.bars.entities !== String(r.c.entities)) shown = false;
      prev = r.c.zones;
    }
    check('zones: the count only grows through the 48 hours, and the bar shows it', mono && shown);
    const end = await at(D.end), want = expected();
    check('zones: at the end, the confirmed zone and DXCC counts match the data', end.c.zones === want.zones
      && end.c.entities === want.entities && end.c.spots === want.spots, { got: end.c, want });
    check('zones: 39 of 40 zones confirmed (zone 34 was not heard)', end.c.zones === 39 && end.bars.zones === '39/40', end.bars);
    const tr = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#trends [data-trend]')]
      .map(e => [e.dataset.trend, e.querySelector('.trend-value').textContent])));
    const fmt = n => n.toLocaleString('en-US');
    check('zones: the trend charts show the spots and unique calls at the end', tr.spots === fmt(want.spots)
      && tr.calls === fmt(want.calls) && want.calls > 1000, { tr, want });
    await page.screenshot({ path: path.join(out, 'zones-end.png') });
    // Seeking back lowers the counts again.
    const mid = await at(D.start + 6 * HOUR_MS);
    check('zones: seeking back lowers the count', mid.c.zones < end.c.zones, mid.c);
    // The band filter applies to the counts.
    await page.click('#legend [data-band="10m"]');
    const b10 = await at(D.end), w10 = expected('all', false, '10m');
    check('zones: 10m only counts its own zones', b10.c.zones === w10.zones && b10.c.zones < end.c.zones, { got: b10.c, want: w10 });
    await page.click('#legend [data-band="10m"]');
    check('no page errors', !errors.length, errors);
    await context.close();
  },

  async filters({ browser, base, out, check }) {
    const { context, page, errors } = await openApp(browser, base, 'index.html?autoplay=0&t=2026-11-29T15:00:00Z');
    await waitReady(page);
    const counts = async () => { await nextFrames(page); return page.evaluate(() => window.__replay.counts()); };
    const all = await counts(), sAll = await state(page);
    // band chart: click 20m, then again for all
    await page.click('#legend [data-band="20m"]');
    const s20 = await state(page), u20 = await urlParams(page), c20 = await counts();
    check('filters: the scrubber histogram follows the band filter', s20.hist === s20.filtered && s20.hist < sAll.hist,
      { hist20: s20.hist, filtered20: s20.filtered, histAll: sAll.hist });
    check('filters: a band click filters and writes ?band=', s20.band === '20m' && u20.band === '20m' && c20.spots < all.spots, { band: s20.band, spots: c20.spots });
    const lines20 = await page.evaluate(() => window.__replay.lines.stats.lines);
    await page.screenshot({ path: path.join(out, 'filters-20m.png') });
    await page.click('#legend [data-band="20m"]');
    check('filters: a second click shows all bands', (await state(page)).band === null && !('band' in await urlParams(page)));
    await nextFrames(page);
    check('filters: 20m draws fewer lines than all bands', lines20 < await page.evaluate(() => window.__replay.lines.stats.lines));
    // skimmer select
    const options = await page.evaluate(() => [...document.querySelectorAll('#bar .sel-ant option')].map(o => o.textContent));
    check('filters: the antenna options', JSON.stringify(options) === JSON.stringify(['All antennas', '40m Vertical', '40m EFHW']), options);
    for (const ant of ['vert', 'efhw']) {
      await page.selectOption('#bar .sel-ant', ant);
      const c = await counts(), want = countsAt(cumulative(D, spotMask(D, ant, false)), (await state(page)).t);
      check(`filters: ?ant=${ant} counts its own spots`, (await urlParams(page)).ant === ant && c.spots === want.spots
        && c.zones === want.zones && c.calls === want.calls && c.spots < all.spots, { got: c, want });
      await page.screenshot({ path: path.join(out, `filters-${ant}.png`) });
    }
    await page.selectOption('#bar .sel-ant', 'all');
    check('filters: all antennas clears ?ant=', !('ant' in await urlParams(page)) && (await counts()).spots === all.spots);
    // unverified toggle
    await page.click('#bar .bar-unv');
    const cu = await counts();
    check('filters: Unverified adds spots and writes ?unverified=1', (await urlParams(page)).unverified === '1'
      && cu.spots > all.spots && cu.zones >= all.zones, { all, withUnverified: cu });
    await page.click('#bar .bar-unv');
    check('filters: Unverified off again', !('unverified' in await urlParams(page)) && (await counts()).spots === all.spots);
    await context.close();
    // the URL parameters on load
    const p = await openApp(browser, base, 'index.html?autoplay=0&ant=efhw&unverified=1&band=40m');
    await waitReady(p.page);
    const s = await state(p.page);
    const sel = await p.page.evaluate(() => ({ ant: document.querySelector('#bar .sel-ant').value,
      unv: document.querySelector('#bar .bar-unv').getAttribute('aria-pressed') }));
    check('filters: ?ant, ?unverified and ?band are read on load', s.ant === 'efhw' && s.unverified && s.band === '40m'
      && sel.ant === 'efhw' && sel.unv === 'true', { s, sel });
    check('no page errors', !errors.length && !p.errors.length, [...errors, ...p.errors]);
    await p.context.close();
  },

  async proj({ browser, base, out, check }) {
    const { context, page, errors } = await openApp(browser, base, 'index.html?autoplay=0&t=2026-11-28T15:00:00Z');
    await waitReady(page);
    for (const kind of ['merc', 'azi', 'globe']) {
      await page.click(`#proj-toggle [data-proj="${kind}"]`);
      await sleep(500);
      const s = await state(page), u = await urlParams(page), lay = await layoutReport(page);
      check(`proj: ${kind}`, s.proj === kind && (kind === 'globe' ? !('proj' in u) : u.proj === kind)
        && lay.points.k5em.visible, { s: s.proj, k5em: lay.points.k5em });
      await page.screenshot({ path: path.join(out, `proj-${kind}.png`) });
    }
    await page.click('#grid-btn');
    await sleep(300);
    await page.screenshot({ path: path.join(out, 'proj-globe-nogrid.png') });
    check('proj: the grid is on by default; turning it off writes ?grid=0', (await urlParams(page)).grid === '0'
      && (await state(page)).grid === false);
    await clickZoom(page, 'all'); // the regions: the zoomto scenario
    await sleep(800);
    await page.screenshot({ path: path.join(out, 'zoom-all.png') });
    check('proj: no page errors', !errors.length, errors);
    await context.close();
  },

  // Every zoom-to button, in each projection, landscape and portrait: the region's landmarks all on screen (on the
  // globe's near side, clear of the HUD) and spread over a good part of the view.
  async zoomto({ browser, base, out, check }) {
    const REG = {
      na: { 'K5EM': [-122.29, 47.69], Anchorage: [-149.9, 61.2], Miami: [-80.19, 25.76], Halifax: [-63.6, 44.6],
        'Mexico City': [-99.1, 19.4] },
      eu: { London: [-0.1, 51.5], Madrid: [-3.7, 40.4], Helsinki: [24.9, 60.2], Athens: [23.7, 38], Berlin: [13.4, 52.5] },
      af: { Casablanca: [-7.6, 33.6], Funchal: [-16.9, 32.65], Dakar: [-17.45, 14.7], Lagos: [3.4, 6.5],
        Jamestown: [-5.72, -15.93], 'Cape Town': [18.4, -33.9], Mogadishu: [45.3, 2.05], 'Port Louis': [57.5, -20.16] },
      as: { Tokyo: [139.7, 35.7], Sapporo: [141.35, 43.06], Beijing: [116.4, 39.9], 'Kuala Lumpur': [101.7, 3.1],
        Bangkok: [100.5, 13.75], Novosibirsk: [82.9, 55], Nicosia: [33.4, 35.2] },
      oc: { Sydney: [151.2, -33.9], Perth: [115.9, -31.95], Auckland: [174.8, -36.85], Honolulu: [-157.86, 21.31],
        Jakarta: [106.85, -6.2], Manila: [121, 14.6], "Nuku'alofa": [-175.2, -21.13] },
      sa: { Bogota: [-74.1, 4.7], Aruba: [-70, 12.5], Recife: [-34.9, -8.05], 'Buenos Aires': [-58.4, -34.6],
        Santiago: [-70.65, -33.45], Galapagos: [-90.3, -0.75] },
    };
    const MERC_CUT = { af: ['Port Louis'], as: ['Nicosia'] }; // beyond Mercator's cut opposite home
    for (const [w, h] of [[1440, 900], [390, 844]]) {
      const { context, page, errors } = await openApp(browser, base, 'index.html?autoplay=0&t=2026-11-28T15:00:00Z',
        { w, h, reducedMotion: 'reduce' });
      await waitReady(page);
      for (const kind of ['globe', 'merc', 'azi']) {
        await page.click(`#proj-toggle [data-proj="${kind}"]`);
        await sleep(300);
        for (const [z, all] of Object.entries(REG)) {
          await clickZoom(page, z);
          await sleep(300);
          const pts = Object.fromEntries(Object.entries(all).filter(([n]) => kind !== 'merc' || !(MERC_CUT[z] || []).includes(n)));
          const r = await page.evaluate(pts => {
            const view = window.__replay.view, p = view.projection, rot = p.rotate();
            const m = document.getElementById('main').getBoundingClientRect(), hud = document.getElementById('hud').getBoundingClientRect();
            const xs = [], ys = [], bad = [];
            for (const [n, ll] of Object.entries(pts)) {
              const [x, y] = view.transform.apply(p(ll)), vx = x + m.left, vy = y + m.top;
              const front = view.projectionKind !== 'globe' || d3.geoDistance(ll, [-rot[0], -rot[1]]) < Math.PI / 2 - 0.05;
              const onScreen = vx >= m.left && vx <= m.right && vy >= m.top && vy <= m.bottom;
              const underHud = vx > hud.left && vx < hud.right && vy > hud.top && vy < hud.bottom;
              if (!front || !onScreen || underHud) bad.push({ n, x: Math.round(vx), y: Math.round(vy), front, underHud });
              xs.push(vx); ys.push(vy);
            }
            const fill = Math.max((Math.max(...xs) - Math.min(...xs)) / m.width, (Math.max(...ys) - Math.min(...ys)) / m.height);
            return { bad, fill: +fill.toFixed(2) };
          }, pts);
          check(`zoomto ${w}x${h} ${kind} ${z}: every landmark in view, region fills it`, !r.bad.length && r.fill > 0.25, r);
          if (kind === 'globe') await page.screenshot({ path: path.join(out, `zoomto-${w}x${h}-${z}.png`) });
        }
      }
      check(`zoomto ${w}x${h}: no page errors`, !errors.length, errors);
      await context.close();
    }
  },

  async theme({ browser, base, out, check }) {
    const { context, page, errors } = await openApp(browser, base, 'index.html?autoplay=0&t=2026-11-29T20:00:00Z');
    await waitReady(page);
    const before = await state(page);
    await page.click('#theme-toggle');
    await sleep(300);
    const after = await state(page);
    check('theme: the toggle switches and writes ?theme=', before.theme === 'dark' && after.theme === 'light'
      && (await urlParams(page)).theme === 'light', { before: before.theme, after: after.theme });
    await page.screenshot({ path: path.join(out, 'theme-light.png') });
    check('theme: no page errors', !errors.length, errors);
    await context.close();
  },

  async embed({ browser, base, out, check }) {
    const { context, page, errors } = await openApp(browser, base, 'embed-test.html', { w: 1100, h: 900 });
    for (const id of ['wide', 'phone']) {
      const frame = await (await page.waitForSelector(`#${id}`)).contentFrame();
      await waitReady(frame);
      const r = await frame.evaluate(() => ({ embedded: window.__replay.embedded, cls: document.documentElement.classList.contains('embedded') }));
      check(`embed: ${id} knows it is embedded`, r.embedded && r.cls, r);
    }
    await sleep(1500);
    await page.screenshot({ path: path.join(out, 'embed.png'), fullPage: false });
    check('embed: no page errors', !errors.length, errors);
    await context.close();
  },

  async gestures({ browser, base, check }) {
    for (const embedded of [false, true]) {
      const target = 'index.html?autoplay=0&proj=merc';
      const url = embedded ? `__host.html?src=${encodeURIComponent(target)}` : target;
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true });
      const page = await context.newPage();
      await page.goto(base + url, { waitUntil: 'load' });
      const frame = await appFrame(page, embedded);
      await waitReady(frame);
      const cdp = await context.newCDPSession(page);
      for (const g of await gestureChecks(page, frame, embedded, cdp)) check(`${embedded ? 'embedded' : 'page'}: ${g.line.replace(/^(PASS|FAIL) /, '')}`, g.ok);
      if (!embedded) {
        // Keyboard: with the map focused, an arrow pans it (and does not step the replay), + zooms.
        const T = () => frame.evaluate(() => { const t = window.__replay.view.transform; return { k: t.k, x: t.x, t: window.__replay.time() }; });
        await frame.focus('#main');
        const k0 = await T();
        await page.keyboard.press('ArrowLeft');
        await nextFrames(page);
        const k1 = await T();
        await page.keyboard.press('+');
        await nextFrames(page);
        const k2 = await T();
        check('page: with the map focused, an arrow pans it (not a time step) and + zooms in',
          k1.x > k0.x && k1.t === k0.t && k2.k > k1.k, { k0, k1, k2 });
      }
      await context.close();
    }
  },

  // Loading: a failed spots download offers Retry, which loads the replay; without JavaScript the page says so.
  async load({ browser, base, check }) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    let fail = true;
    await page.route('**/data/*.json', route => (fail ? route.fulfill({ status: 503, body: '' }) : route.continue()));
    await page.goto(base + 'index.html?autoplay=0', { waitUntil: 'load' });
    await page.waitForSelector('#status-retry:not([hidden])', { timeout: 20000 });
    const msg = await page.textContent('#status-text');
    fail = false;
    await page.click('#status-retry');
    await waitReady(page);
    check('load: a failed spots download offers Retry, which loads the replay', /Could not load the spots/.test(msg), { msg });
    await context.close();
    const noJs = await browser.newContext({ javaScriptEnabled: false });
    const p2 = await noJs.newPage();
    await p2.goto(base + 'index.html', { waitUntil: 'load' });
    const text = (await p2.innerText('#status')).trim();
    check('load: without JavaScript the page says the replay needs it', text === 'This replay needs JavaScript.', { text });
    await noJs.close();
  },

  async perf({ browser, base, check }) {
    const { context, page, errors } = await openApp(browser, base, 'index.html?perf=1&t=2026-11-29T13:00:00Z');
    await waitReady(page);
    await sleep(6000);
    const s = await page.evaluate(() => window.__replay.stats);
    check('perf: frame p95 under 50 ms while playing (headless, software rendering)', s.p95 !== null && s.p95 < 50, s);
    check('perf: no page errors', !errors.length, errors);
    await context.close();
  },
};

async function runScenarios(args) {
  const names = args.scenario === 'all' ? Object.keys(SCENARIOS) : args.scenario.split(',').map(s => s.trim());
  for (const n of names) if (!SCENARIOS[n]) { console.error(`unknown scenario: ${n}`); process.exit(2); }
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}/`;
  const browser = await launch(args.headed, args.channel, args.browserArgs);
  let failed = 0;
  const check = (label, ok, info) => {
    if (!ok) failed++;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${info !== undefined && info !== null ? ' ' + JSON.stringify(info) : ''}`);
  };
  try {
    for (const n of names) {
      console.log(`== ${n}`);
      try { await SCENARIOS[n]({ browser, base, out: args.out, check }); } catch (err) { check(`${n}: threw`, false, String(err)); }
    }
  } finally {
    await browser.close();
    server.close();
  }
  console.log(failed ? `FAILED (${failed} checks)` : 'ALL PASSED');
  if (failed) process.exit(1);
}

main().catch(err => { console.error(err); process.exit(1); });
