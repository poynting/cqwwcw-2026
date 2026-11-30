// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Justin McAllister K5EM
// Place fills: one contact lights a place clearly, eased in over about a minute; it decays smoothly to 0 at 3x the
// line fade (45 active minutes); many contacts approach a cap; and the indexed sum matches a direct one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fillWeight, fillLevel, fillSum, FILL_FADE_MULT, DEFAULT_FADE_MIN } from '../site/js/replay-core.js';

const MIN = 60000, F = FILL_FADE_MULT * DEFAULT_FADE_MIN * MIN;
const lvl = ages => fillLevel(ages.reduce((s, a) => s + fillWeight(a, F), 0));

test('fill fade is 3x the line fade: 45 active minutes by default', () => {
  assert.equal(F, 45 * MIN);
});

test('one contact: eases in over about a minute to a clearly visible level', () => {
  assert.equal(lvl([0]), 0);
  assert.ok(lvl([0.5 * MIN]) > 0.2 && lvl([0.5 * MIN]) < lvl([MIN]));
  assert.ok(lvl([MIN]) >= 0.6, `${lvl([MIN])}`);
});

test('one contact decays to about 0 at 45 minutes', () => {
  assert.ok(lvl([22.5 * MIN]) > 0.35 && lvl([22.5 * MIN]) < 0.6);
  assert.ok(lvl([44 * MIN]) < 0.05);
  assert.equal(lvl([45 * MIN]), 0);
  assert.equal(lvl([60 * MIN]), 0);
});

test('busier places are brighter, gently, and capped below 1', () => {
  const one = lvl([5 * MIN]), three = lvl([5 * MIN, 6 * MIN, 7 * MIN]), fifty = lvl(Array.from({ length: 50 }, (_, i) => (2 + i * 0.5) * MIN));
  assert.ok(three > one && three - one < 0.35, `${one} ${three}`);
  assert.ok(fifty <= 1 && fifty > three);
});

test('continuous: no step when time advances, or when a new contact arrives', () => {
  const ages = [3 * MIN, 10 * MIN, 30 * MIN];
  let prev = lvl(ages);
  for (let dt = 1000; dt <= 50 * MIN; dt += 1000) {
    const v = lvl(ages.map(a => a + dt));
    assert.ok(Math.abs(v - prev) < 0.01, `step at +${dt} ms: ${prev} -> ${v}`);
    prev = v;
  }
  // A new contact at age 0 adds nothing at first, then eases in.
  assert.ok(Math.abs(lvl([...ages, 0]) - lvl(ages)) < 1e-9);
  assert.ok(lvl([...ages, 1000]) - lvl(ages) < 0.01);
});

test('fillSum (prefix sums, two binary searches) matches the direct sum', () => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const n = 400, tau = new Float64Array(n), row = new Int32Array(n);
  let t = 1e8;
  for (let j = 0; j < n; j++) { t += rnd() * 3 * MIN; tau[j] = t; row[j] = j * 3 + 1; }
  const pre = new Float64Array(n + 1);
  for (let j = 0; j < n; j++) pre[j + 1] = pre[j] + tau[j];
  for (let k = 0; k < 200; k++) {
    const i1 = Math.floor(rnd() * 3 * n), now = tau[Math.max(0, Math.min(n - 1, Math.floor(i1 / 3) - 1))] + rnd() * 2 * MIN;
    let direct = 0;
    for (let j = 0; j < n; j++) if (row[j] < i1) direct += fillWeight(now - tau[j], F);
    const fast = fillSum({ row, tau, pre }, now, i1, F);
    assert.ok(Math.abs(fast - direct) < 1e-6, `${fast} vs ${direct}`);
  }
});
