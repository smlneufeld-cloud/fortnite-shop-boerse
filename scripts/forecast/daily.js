// Aus der Shop-Historie aller Items wird pro Tag ein Rohwert und daraus ein Tages-Score (0-100).
//
//  Rohwert:    Summe der 12 wertvollsten Neuzugänge des Tages (Erstauftritt oder Rückkehr nach einer Pause).
//              Wertvoll = Skin statt Spray, lange Pause oder Erstauftritt, Kollaboration / Icon-Serie.
//  Tages-Score: Rang dieses Rohwerts unter den 365 Tagen DAVOR (Perzentil). 50 = typischer Tag, 80+ = Top 20 %.
//              Es fließt nur ein, was am Tag selbst schon bekannt war, deshalb gibt es hier kein Daten-Leakage.
'use strict';
const { dn, ds, isDate } = require('./util');

// gleiche Erkennung wie scripts/update.js
const COLLAB = /icon|marvel|\bdc\b|star wars|gaming legends|lego/i;
// Gewicht je Item-Typ
const TYPE_W = {
  outfit: 1, emote: 0.5, sidekick: 0.5, pickaxe: 0.45, glider: 0.45, shoe: 0.4, shoes: 0.4, backpack: 0.35,
  pet: 0.3, petcarrier: 0.3, music: 0.25, wrap: 0.2, contrail: 0.2, toy: 0.15, loadingscreen: 0.1, spray: 0.1,
  emoji: 0.1, banner: 0.05,
};
const DEFAULT_TYPE_W = 0.25;
const COLLAB_BONUS = 1.5;
const TOP_K = 12;
const MIN_HISTORY = 60;          // so viele Vortage mit Daten braucht ein Tages-Score mindestens
const LONG_PAUSE = 90;           // ab hier zählt eine Rückkehr als "lange weg"

// Neuheitswert: Erstauftritt = 1, Pause unter 14 Tagen = 0,1, sonst steigend bis 1 bei einem Jahr Pause
function novelty(pause) {
  if (pause === null) return 1;
  if (pause < 14) return 0.1;
  return 0.3 + 0.7 * Math.min(1, Math.log(pause / 14) / Math.log(365 / 14));
}

// API-Objekt (fortnite-api.com /v2/cosmetics/br) auf das Nötige reduzieren und prüfen
function normItem(c, today) {
  if (!c || typeof c !== 'object') return null;
  const history = Array.isArray(c.shopHistory) ? c.shopHistory : [];
  const dates = [...new Set(history.map(d => String(d).slice(0, 10)).filter(d => isDate(d) && d <= today))].sort();
  const intro = c.introduction && c.introduction.backendValue !== undefined
    ? { v: Number(c.introduction.backendValue), text: c.introduction.text || null } : null;
  return {
    id: String(c.id || ''),
    name: String(c.name || ''),
    type: String((c.type && c.type.value) || '').toLowerCase(),
    series: String((c.series && c.series.value) || ''),
    set: String((c.set && c.set.value) || ''),
    added: c.added ? String(c.added).slice(0, 10) : null,
    intro,
    dates,
  };
}

// Pro Tag: Rohwert, Anzahl Items im Shop, Erstauftritte, lange Rückkehrer, Kollaborationen
function buildDaily(items, today) {
  let first = null;
  for (const it of items) if (it.dates.length && (!first || it.dates[0] < first)) first = it.dates[0];
  if (!first) throw new Error('Keine Shop-Historie in den Item-Daten');

  const start = dn(first), L = dn(today) - start + 1;
  const counter = () => new Int32Array(L);
  const values = Array.from({ length: L }, () => []);
  const inShop = counter(), debuts = counter(), longBack = counter(), collab = counter(), collabDebut = counter();

  for (const it of items) {
    const typeW = TYPE_W[it.type] ?? DEFAULT_TYPE_W;
    const isCollab = COLLAB.test(it.series);
    let prev = null;
    for (const d of it.dates) {
      const n = dn(d), i = n - start;
      if (i < 0 || i >= L) continue;
      inShop[i]++;
      if (prev !== null && n - prev <= 1) { prev = n; continue; }   // Auftritt läuft weiter, kein Neuzugang
      const pause = prev === null ? null : n - prev;
      values[i].push(typeW * novelty(pause) * (isCollab ? COLLAB_BONUS : 1));
      if (pause === null) debuts[i]++;
      else if (pause >= LONG_PAUSE) longBack[i]++;
      if (isCollab) { collab[i]++; if (pause === null) collabDebut[i]++; }
      prev = n;
    }
  }

  const raw = values.map((v, i) => {
    if (!inShop[i]) return null;                                        // Tag ohne Daten
    const top = v.sort((a, b) => b - a).slice(0, TOP_K);
    return Math.round(top.reduce((a, b) => a + b, 0) * 1000) / 1000;
  });
  return {
    start: ds(start), raw,
    inShop: [...inShop], debuts: [...debuts], longBack: [...longBack], collab: [...collab], collabDebut: [...collabDebut],
  };
}

// Tages-Score = Perzentil des Rohwerts unter den 365 Tagen davor
function scoreSeries(raw) {
  return raw.map((r, i) => {
    if (r === null) return null;
    let lower = 0, equal = 0, n = 0;
    for (let j = Math.max(0, i - 365); j < i; j++) {
      if (raw[j] === null) continue;
      n++;
      if (raw[j] < r) lower++; else if (raw[j] === r) equal++;
    }
    return n >= MIN_HISTORY ? Math.round((lower + 0.5 * equal) / n * 1000) / 10 : null;
  });
}

// Zugriff auf die Score-Reihe: Index <-> Tagnummer und schnelle Mittelwerte über Bereiche (Präfixsummen)
function makeSeries(daily) {
  const score = daily.score, L = score.length, start = dn(daily.start);
  const sum = new Float64Array(L + 1), cnt = new Int32Array(L + 1);
  for (let i = 0; i < L; i++) {
    sum[i + 1] = sum[i] + (score[i] ?? 0);
    cnt[i + 1] = cnt[i] + (score[i] === null ? 0 : 1);
  }
  // Bereich [a, b] auf [0, lim] beschneiden; lim = letzter Tag, den die Rechnung sehen darf
  const range = (a, b, lim) => [Math.max(0, a), Math.min(b, lim, L - 1)];
  const cntR = (a, b, lim) => { [a, b] = range(a, b, lim); return b < a ? 0 : cnt[b + 1] - cnt[a]; };
  const meanR = (a, b, lim) => {
    [a, b] = range(a, b, lim);
    if (b < a) return null;
    const c = cnt[b + 1] - cnt[a];
    return c ? (sum[b + 1] - sum[a]) / c : null;
  };
  return { score, L, start, idx: n => n - start, num: i => i + start, meanR, cntR };
}

module.exports = { TOP_K, normItem, buildDaily, scoreSeries, makeSeries };
