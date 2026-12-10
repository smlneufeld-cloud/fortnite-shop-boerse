// Gemeinsame Bausteine: Datumsrechnung, Statistik, Konstanten des Forecasts.
'use strict';
const { isDate } = require('../lib/common');

/* ---------- Datum: Tage werden intern als Tagnummer (Tage seit 1970-01-01, UTC) gerechnet */
const DAY = 864e5;
const dn = s => Math.round(Date.parse(String(s).slice(0, 10) + 'T00:00:00Z') / DAY);   // "2026-12-09" -> Tagnummer
const ds = n => new Date(n * DAY).toISOString().slice(0, 10);                             // Tagnummer -> "2026-12-09"
const wday = n => (n + 4) % 7;                                                              // 0 = Sonntag
const yearOf = n => Number(ds(n).slice(0, 4));
const monthOf = n => Number(ds(n).slice(5, 7));
const dmy = d => { const [y, m, t] = d.split('-'); return `${t}.${m}.${y}`; };   // "2026-12-09" -> "09.12.2026"

/* ---------- Statistik */
const mean = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
function sdev(a) {
  if (a.length < 2) return null;
  const m = mean(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1));
}
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
// auf eine Nachkommastelle runden; ungültige Werte werden null
const r1 = x => x === null || x === undefined || !isFinite(x) ? null : Math.round(x * 10) / 10;
const pct = (part, total) => total ? Math.round(part / total * 100) : null;
const share = (arr, test) => arr.length ? arr.filter(test).length / arr.length : null;
// p-Quantil (0..1) einer Liste, nächster Rang
function quantile(arr, p) {
  if (!arr.length) return null;
  const s = [...arr].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))))];
}
// Pearson-Korrelation zweier gleich langer Listen
function correlation(xs, ys) {
  const mx = mean(xs), my = mean(ys);
  let sxy = 0, sxx = 0, syy = 0;
  xs.forEach((x, i) => { sxy += (x - mx) * (ys[i] - my); sxx += (x - mx) ** 2; syy += (ys[i] - my) ** 2; });
  return sxx && syy ? sxy / Math.sqrt(sxx * syy) : 0;
}

/* ---------- Konstanten */
const FACTORS = [
  { key: 'historisch', label: 'Historische Shop-Muster' },
  { key: 'saisonal', label: 'Saisonale Muster' },
  { key: 'events', label: 'Fortnite-Events' },
  { key: 'aktuell', label: 'Aktuelle Shop-Entwicklung' },
  { key: 'ferien', label: 'Ferien und Feiertage' },
  { key: 'trends', label: 'Sonstige Trends' },
];
const DEFAULT_WEIGHTS = { historisch: 30, saisonal: 20, events: 20, aktuell: 15, ferien: 10, trends: 5 };

const H = 14;                                     // Prognosetage
const SEGMENTS = [
  { label: 'Tag 1–3', from: 1, to: 3 }, { label: 'Tag 4–6', from: 4, to: 6 }, { label: 'Tag 7–9', from: 7, to: 9 },
  { label: 'Tag 10–12', from: 10, to: 12 }, { label: 'Tag 13–14', from: 13, to: 14 },
];
// Gewicht pro Prognosetag im 14-Tage-Gesamtwert: nähere Tage zählen mehr, weil sie sicherer sind.
const HW = Array.from({ length: H }, (_, i) => Math.pow(0.93, i));

const BANDS = [[80, 'EXCELLENT'], [60, 'GUT'], [40, 'MITTEL'], [20, 'EHER SCHLECHT'], [0, 'SCHLECHT']];
const band = s => s === null ? null : BANDS.find(b => s >= b[0])[1];

/* ---------- Zusammenfassen von Prognosewerten */
// Gewichtete Mischung der Faktor-Prognosen; fehlende Faktoren zählen nicht, die übrigen werden hochgerechnet.
function combine(preds, weights) {
  let sum = 0, wsum = 0;
  for (const f of FACTORS) {
    const v = preds[f.key];
    if (v === null || v === undefined || !isFinite(v)) continue;
    sum += weights[f.key] * v; wsum += weights[f.key];
  }
  return wsum ? clamp(sum / wsum, 0, 100) : null;
}
// Gewichte auf Summe 1 bringen (negative oder ungültige Werte zählen als 0)
function normW(w) {
  const val = k => Math.max(0, Number(w[k]) || 0);
  const total = FACTORS.reduce((a, f) => a + val(f.key), 0) || 1;
  return Object.fromEntries(FACTORS.map(f => [f.key, val(f.key) / total]));
}
// Mittel eines Zeitabschnitts (Tag "from" bis "to", 1-basiert) aus 14 Tageswerten
function segMean(arr, seg) {
  const v = arr.slice(seg.from - 1, seg.to).filter(x => x !== null);
  return v.length ? mean(v) : null;
}
// 14-Tage-Wert: Tageswerte mit HW gewichtet
function wMean(arr) {
  let sum = 0, wsum = 0;
  arr.forEach((v, i) => { if (v !== null) { sum += HW[i] * v; wsum += HW[i]; } });
  return wsum ? sum / wsum : null;
}

module.exports = {
  DAY, dn, ds, dmy, wday, yearOf, monthOf, isDate,
  mean, sdev, clamp, r1, pct, share, quantile, correlation,
  FACTORS, DEFAULT_WEIGHTS, H, SEGMENTS, HW, BANDS, band,
  combine, normW, segMean, wMean,
};
