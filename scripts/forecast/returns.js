// Rückkehr-Prognose je Item: Wann kommt ein Item, das gerade nicht im Shop ist, wahrscheinlich zurück?
//
// So wird gerechnet:
//  - Für jedes Item werden am Stichtag Merkmale bestimmt, die nur die Vergangenheit kennen: Tage seit dem letzten
//    Shop-Tag, typische Pause des Items, wie oft es im letzten Jahr / in den letzten 90 Tagen da war, ob es zur selben
//    Jahreszeit in den Vorjahren da war (Halloween, Winterfest ...), ob Items aus demselben Set gerade zurück sind,
//    Item-Art und anderes.
//  - Für jeden Zeitraum (7, 14, 30, 60, 90, 180, 365 Tage) lernt eine logistische Regression aus vielen vergangenen
//    Stichtagen, wie diese Merkmale mit "kam innerhalb des Zeitraums zurück" zusammenhängen.
//  - Aus den sieben Wahrscheinlichkeiten entsteht eine Kurve; daraus kommt das voraussichtliche Datum (siehe predictOne).
//  - Backtesting: Für vergangene Stichtage wird nur mit Daten bis zum Stichtag gelernt und vorhergesagt und dann mit
//    dem echten Shop verglichen.
'use strict';

const HORIZONS = [7, 14, 30, 60, 90, 180, 365];
const TRAIN_YEARS = 2;          // aus so vielen Jahren vor dem Stichtag wird gelernt
const TRAIN_STEP = 14;          // Abstand der Lern-Stichtage in Tagen
const RIDGE = 1;                // leichte Dämpfung der Gewichte (gegen Ausreißer)

const TYPE_GROUP = { outfit: 'outfit', emote: 'emote', pickaxe: 'gear', glider: 'gear', backpack: 'gear', shoe: 'gear', shoes: 'gear', wrap: 'wrap' };
const typeGroup = t => TYPE_GROUP[t] || 'other';
const median = a => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/* ---------- Vorbereitung: Items mit Auftritten, Art und Set */
function prepare(stintMap, meta) {
  const list = [], bySet = new Map();
  for (const [id, stints] of stintMap) {
    if (!stints.length) continue;
    const m = meta.get(id) || {};
    const it = { id, st: stints, tg: typeGroup(m.t), series: !!m.s, set: m.set || null, mates: null };
    list.push(it);
    if (it.set) (bySet.get(it.set) || bySet.set(it.set, []).get(it.set)).push(it);
  }
  for (const it of list) if (it.set) it.mates = bySet.get(it.set).filter(x => x !== it);
  return list;
}

// Index des letzten Auftritts, der bis T begonnen hat (binäre Suche), -1 = keiner
function lastIdx(st, T) {
  let lo = 0, hi = st.length - 1, r = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (st[m].s <= T) { r = m; lo = m + 1; } else hi = m - 1; }
  return r;
}
const inShopAt = (st, T) => { const i = lastIdx(st, T); return i >= 0 && st[i].e >= T; };
const appearedIn = (st, a, b) => {           // war das Item an einem Tag in [a, b] im Shop?
  const i = lastIdx(st, b);
  return i >= 0 && st[i].e >= a;
};

/* ---------- Merkmale am Stichtag T (nur Daten bis T) */
const FEATURES = ['Konstante', 'Pause (log)', 'Pause² (log)', 'typische Pause (log)', 'noch nie zurückgekehrt',
  'Pause im Verhältnis zur typischen', 'Auftritte 365 Tage', 'Auftritte 90 Tage', 'Auftritte gesamt', 'Vorjahr gleiche Zeit',
  'Vor zwei Jahren gleiche Zeit', 'Vorjahr nächste 7 Tage', 'Outfit', 'Emote', 'Ausrüstung', 'Lackierung',
  'letzter Auftritt Länge (log)', 'Set-Item gerade zurück', 'Set-Item im Shop', 'Alter (log)', 'Reihe (Kollab/Icon)',
  'nahe der typischen Pause', 'nahe der typischen Pause × Häufigkeit', 'Häufigkeit × Pause'];

function featuresAt(it, T) {
  const k = lastIdx(it.st, T);
  if (k < 0) return null;
  const last = it.st[k];
  if (last.e >= T) return null;                    // gerade im Shop: keine Rückkehr-Prognose
  const elapsed = T - last.e;
  const gaps = [];
  for (let i = 1; i <= k; i++) gaps.push(it.st[i].s - it.st[i - 1].e);
  const med = gaps.length ? median(gaps) : null;
  let n365 = 0, n90 = 0;
  for (let i = k; i >= 0 && it.st[i].s > T - 365; i--) { n365++; if (it.st[i].s > T - 90) n90++; }
  let mateBack = 0, mateIn = 0;
  if (it.mates) for (const m of it.mates) {
    const j = lastIdx(m.st, T);
    if (j >= 0 && m.st[j].e >= T) { mateIn = 1; if (m.st[j].s >= T - 2) mateBack = 1; }
  }
  const ly = appearedIn(it.st, T - 365, T - 335), l2 = appearedIn(it.st, T - 730, T - 700);
  const le = Math.log(elapsed);
  const x = [1, le, le * le / 10, med ? Math.log(med) : 0, med ? 0 : 1,
    med ? Math.max(-3, Math.min(3, Math.log(elapsed / med))) : 0,
    Math.log1p(n365), Math.log1p(n90), Math.log1p(k + 1),
    ly ? 1 : 0, l2 ? 1 : 0, appearedIn(it.st, T - 365, T - 358) ? 1 : 0,
    it.tg === 'outfit' ? 1 : 0, it.tg === 'emote' ? 1 : 0, it.tg === 'gear' ? 1 : 0, it.tg === 'wrap' ? 1 : 0,
    Math.log(last.e - last.s + 1), mateBack, mateIn, Math.log(T - it.st[0].s + 1), it.series ? 1 : 0];
  const due = med ? Math.exp(-((Math.log(elapsed / med)) ** 2)) : 0;
  x.push(due, due * Math.log1p(n365), Math.log1p(n365) * le / 5);
  return { x, elapsed, med, gaps: gaps.length, n365, lastSeen: last.e, ly, l2, mateBack };
}

// erster Tag nach T, an dem das Item wieder im Shop war (Tage ab T), null = bisher nicht
function returnAfter(it, T) {
  const nx = it.st[lastIdx(it.st, T) + 1];
  return nx ? nx.s - T : null;
}

/* ---------- Logistische Regression (IRLS mit leichter Dämpfung) */
function solve(A, b) {                               // Gauß-Jordan mit Pivotsuche
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    const d = M[c][c] || 1e-12;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / d;
      if (f) for (let j = c; j <= n; j++) M[r][j] -= f * M[c][j];
    }
  }
  return M.map((r, i) => r[n] / (r[i] || 1e-12));
}
const sigm = z => 1 / (1 + Math.exp(-z));
function fitLogistic(X, y, iters = 15) {
  const d = X[0].length;
  let w = new Array(d).fill(0);
  const mean = y.reduce((a, b) => a + b, 0) / y.length;
  w[0] = Math.log((mean + 1e-6) / (1 - mean + 1e-6));
  for (let it = 0; it < iters; it++) {
    const H = Array.from({ length: d }, () => new Array(d).fill(0)), g = new Array(d).fill(0);
    for (let i = 0; i < X.length; i++) {
      const x = X[i];
      let z = 0;
      for (let j = 0; j < d; j++) z += w[j] * x[j];
      const p = sigm(z), r = y[i] - p, v = Math.max(p * (1 - p), 1e-9);
      for (let j = 0; j < d; j++) {
        if (!x[j]) continue;
        g[j] += r * x[j];
        const vx = v * x[j], Hj = H[j];
        for (let l = j; l < d; l++) Hj[l] += vx * x[l];
      }
    }
    for (let j = 0; j < d; j++) {
      for (let l = 0; l < j; l++) H[j][l] = H[l][j];
      if (j) { H[j][j] += RIDGE; g[j] -= RIDGE * w[j]; }
    }
    const step = solve(H, g);
    let mx = 0;
    w = w.map((x, j) => { mx = Math.max(mx, Math.abs(step[j])); return x + step[j]; });
    if (mx < 1e-5) break;
  }
  return w;
}

/* ---------- Lernen bis Stichtag T: für jeden Zeitraum h nur Stichtage, deren Ergebnis bei T schon feststeht */
function train(items, T, opt = {}) {
  const models = {}, years = opt.years || TRAIN_YEARS, step = opt.step || TRAIN_STEP;
  const cache = new Map();                        // Merkmale je Stichtag nur einmal berechnen
  const rowsAt = c => {
    if (!cache.has(c)) {
      const rows = [];
      for (const it of items) { const f = featuresAt(it, c); if (f) rows.push([f.x, returnAfter(it, c)]); }
      cache.set(c, rows);
    }
    return cache.get(c);
  };
  // Stichtage auf ein festes Raster legen, damit sich die Zeiträume die Merkmale teilen
  for (const h of HORIZONS) {
    const X = [], y = [];
    const top = T - h - ((T - h) % step + step) % step;
    for (let c = top; c > T - h - years * 365; c -= step) {
      for (const [x, r] of rowsAt(c)) { X.push(x); y.push(r !== null && r <= h ? 1 : 0); }
    }
    models[h] = X.length ? fitLogistic(X, y) : null;
  }
  return models;
}

// Wahrscheinlichkeiten je Zeitraum (steigend gemacht) und Datum aus der Kurve
function predictOne(models, x) {
  let prev = 0;
  const p = HORIZONS.map(h => {
    const w = models[h];
    let z = 0;
    if (w) for (let j = 0; j < w.length; j++) z += w[j] * x[j];
    prev = Math.max(prev, w ? sigm(z) : 0);
    return prev;
  });
  // Datum: "Wenn das Item innerhalb eines Jahres zurückkommt, dann am ehesten ..." Die Kurve wird dazu durch die
  // Jahres-Wahrscheinlichkeit geteilt; wo sie 50 % erreicht, liegt das Datum, 25 % und 75 % ergeben den Bereich.
  // (Ohne diese Teilung landen Items mit unsicherer Rückkehr fast immer weit hinten; im Backtesting war das Datum
  // so deutlich ungenauer.)
  const pYear = p[p.length - 1];
  const at = level => {
    if (pYear < 0.05) return null;
    let h0 = 0, p0 = 0;
    for (let i = 0; i < HORIZONS.length; i++) {
      const q = p[i] / pYear;
      if (q >= level) return Math.max(1, Math.round(h0 + (HORIZONS[i] - h0) * (level - p0) / Math.max(1e-9, q - p0)));
      h0 = HORIZONS[i]; p0 = q;
    }
    return null;
  };
  return { p, med: at(0.5), lo: at(0.25), hi: at(0.75) };
}

function predictAll(items, models, T) {
  const out = [];
  for (const it of items) {
    const f = featuresAt(it, T);
    if (!f) continue;
    out.push({ it, f, ...predictOne(models, f.x) });
  }
  return out;
}

module.exports = { HORIZONS, FEATURES, prepare, featuresAt, returnAfter, train, predictOne, predictAll, inShopAt, typeGroup, median };
