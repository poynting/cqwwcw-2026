// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Justin McAllister K5EM
// Light/dark theme, set before the first paint (a classic script in <head>, so there is no flash of the wrong
// theme). ?theme=light|dark wins for the visit; otherwise the system setting (prefers-color-scheme), followed live.
// Nothing is stored: the page stays stateless for embeds. app.js owns the toggle button and writes ?theme= on a
// toggle; it calls window.skimTheme.set() and listens with window.skimTheme.onChange().
(function () {
  var root = document.documentElement;
  var q = new URLSearchParams(location.search).get('theme');
  var chosen = q === 'light' || q === 'dark' ? q : null; // explicit choice for this visit, or null (system)
  var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  var cbs = [];
  var system = function () { return !mq || mq.matches ? 'dark' : 'light'; }; // dark when the system says nothing
  var current = function () { return chosen || system(); };
  function apply() {
    var t = current();
    if (root.getAttribute('data-theme') === t) return;
    root.setAttribute('data-theme', t);
    for (var i = 0; i < cbs.length; i++) cbs[i](t);
  }
  window.skimTheme = {
    get: current,
    explicit: function () { return chosen; },
    set: function (t) { chosen = t === 'light' || t === 'dark' ? t : null; apply(); },
    onChange: function (cb) { cbs.push(cb); },
  };
  apply();
  if (mq && mq.addEventListener) mq.addEventListener('change', function () { if (!chosen) apply(); });
})();
