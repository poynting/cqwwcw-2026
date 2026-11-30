// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Justin McAllister K5EM
// Day/night overlay: 13 translucent circles round the anti-solar point, from the horizon (90 deg) to civil
// twilight (84 deg), so the shading deepens across the terminator. Uses the global d3.

const RAD = Math.PI / 180;
export const NIGHT_RADII = d3.range(90, 83.9, -0.5);

// Ported verbatim from cwskimviz spotmap-core.js: [lon, lat] of the subsolar point at epoch ms.
export function subsolarPoint(ms) {
  const n = ms / 86400000 + 2440587.5 - 2451545.0;
  const L = (280.460 + 0.9856474 * n) % 360, g = ((357.528 + 0.9856003 * n) % 360) * RAD;
  const lam = (L + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * RAD, eps = (23.439 - 4e-7 * n) * RAD;
  const dec = Math.asin(Math.sin(eps) * Math.sin(lam)) / RAD;
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lam), Math.cos(lam)) / RAD;
  const gmst = (280.46061837 + 360.98564736629 * n) % 360;
  return [((ra - gmst) % 360 + 540) % 360 - 180, dec];
}

// Fills the 13 night circles with `path` (a d3.geoPath bound to ctx). The caller clears and transforms ctx.
// rgb: the shade's colour as "r, g, b" (the theme's --night-rgb). The circles are sampled every 6 degrees (d3's
// default).
export function drawNight(ctx, path, ms, alphaPerRing = 0.045, rgb = '0, 2, 10') {
  const sun = subsolarPoint(ms), anti = [sun[0] + 180, -sun[1]];
  ctx.fillStyle = `rgba(${rgb}, ${alphaPerRing})`;
  for (const r of NIGHT_RADII) {
    ctx.beginPath();
    path(d3.geoCircle().center(anti).radius(r)());
    ctx.fill();
  }
}
