// Shop-Auftritte ("Stints") je Item: zusammenhängende Shop-Tage zählen als ein Auftritt.
// Grundlage für die Rückkehr-Prognose (returns.js). Wird als data/forecast/stints.json zwischengespeichert,
// damit die Prognose auch läuft, wenn die API einmal ausfällt.
//
// Format: { v, generated, base: Tagnummer von 2017-01-01, items: { id: [start1, len1, start2, len2, ...] } }
// start = Tage seit base, len = Anzahl Shop-Tage am Stück.
'use strict';
const { dn } = require('./util');

const BASE = '2017-01-01';

function buildStints(items, today) {
  const base = dn(BASE), out = {};
  for (const it of items) {
    if (!it.id || !it.dates || !it.dates.length) continue;
    const arr = [];
    let s = null, prev = null;
    for (const d of [...new Set(it.dates)].sort()) {
      const n = dn(d);
      if (!Number.isFinite(n)) continue;                // unlesbares Datum überspringen
      if (prev !== null && n - prev <= 1) { prev = n; continue; }
      if (s !== null) arr.push(s - base, prev - s + 1);
      s = n; prev = n;
    }
    if (s === null) continue;
    arr.push(s - base, prev - s + 1);
    out[it.id] = arr;
  }
  return { v: 1, generated: today, base: BASE, items: out };
}

// Zurück in Tagnummern: [{ s, e }] (erster und letzter Shop-Tag eines Auftritts)
function decodeStints(file) {
  const base = dn(file.base), map = new Map();
  for (const [id, a] of Object.entries(file.items || {})) {
    const st = [];
    for (let i = 0; i + 1 < a.length; i += 2) st.push({ s: base + a[i], e: base + a[i] + a[i + 1] - 1 });
    map.set(id, st);
  }
  return map;
}

module.exports = { buildStints, decodeStints };
