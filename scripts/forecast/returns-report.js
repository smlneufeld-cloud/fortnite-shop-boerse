// Rückkehr-Prognose: Backtesting (wie gut war sie in der Vergangenheit?) und Inhalt von data/forecast/returns.json.
'use strict';
const { ds } = require('./util');
const R = require('./returns');

const BT_CUTOFFS = 8;          // so viele vergangene Stichtage werden geprüft
const BT_SPACING = 42;         // Abstand der Stichtage in Tagen (deckt knapp ein Jahr ab)
const TOP_WEEK = 30;           // Länge der Liste "beste Chancen diese Woche" im Backtesting
const TOP_MONTH = 100;         // Länge der Liste "beste Chancen in 30 Tagen"
const MAX_LIST = 3000;         // höchstens so viele Items in returns.json (die wahrscheinlichsten)
const SHOW = [7, 30, 90, 365];       // diese Zeiträume stehen in returns.json
const pc = x => Math.round(x * 100);
const r3 = x => Math.round(x * 1000) / 1000;
const hIdx = h => R.HORIZONS.indexOf(h);

// Faustregel zum Vergleich: "Das Item kommt nach seiner typischen Pause wieder" (ohne Modell)
function naiveDays(f) {
  if (!f.med) return null;
  return Math.max(1, Math.round(f.med - f.elapsed));
}

function backtestReturns(items, T) {
  const cuts = [];
  for (let k = 1; k <= BT_CUTOFFS; k++) cuts.push(T - 7 - (k - 1) * BT_SPACING);
  const hz = {}, top = { week: { n: 0, hit: 0, exp: 0 }, month: { n: 0, hit: 0, exp: 0 } };
  const dErr = [], nErr = [];
  let inRange = 0, w7 = 0, w14 = 0, nw7 = 0;
  for (const h of [7, 30, 90]) hz[h] = { n: 0, y: 0, b: 0, cal: Array.from({ length: 10 }, () => [0, 0, 0]) };
  for (const c of cuts.reverse()) {
    const models = R.train(items, c);
    const preds = R.predictAll(items, models, c);
    for (const x of preds) x.ret = R.returnAfter(x.it, c);
    for (const h of [7, 30, 90]) {
      if (c + h > T) continue;
      const a = hz[h], k = hIdx(h);
      for (const x of preds) {
        const y = x.ret !== null && x.ret <= h ? 1 : 0, p = x.p[k], b = Math.min(9, Math.floor(p * 10));
        a.n++; a.y += y; a.b += (p - y) ** 2;
        a.cal[b][0]++; a.cal[b][1] += y; a.cal[b][2] += p;
      }
    }
    const topOf = (h, n, rec) => {
      if (c + h > T) return;
      const k = hIdx(h), list = [...preds].sort((a, b) => b.p[k] - a.p[k]).slice(0, n);
      const rate = preds.filter(x => x.ret !== null && x.ret <= h).length / preds.length;
      rec.n += 1; rec.hit += list.filter(x => x.ret !== null && x.ret <= h).length; rec.exp += rate * list.length;
    };
    topOf(7, TOP_WEEK, top.week);
    topOf(30, TOP_MONTH, top.month);
    // Datum: nur Items, die innerhalb von 90 Tagen wirklich zurückkamen (sonst gibt es kein echtes Datum)
    if (c + 90 <= T) for (const x of preds) {
      if (x.ret === null || x.ret > 90 || x.med === null) continue;
      const e = Math.abs(x.med - x.ret);
      dErr.push(e); if (e <= 7) w7++; if (e <= 14) w14++;
      if (x.ret >= x.lo && (x.hi === null || x.ret <= x.hi)) inRange++;
      const nd = naiveDays(x.f);
      if (nd !== null) { const ne = Math.abs(nd - x.ret); nErr.push(ne); if (ne <= 7) nw7++; }
    }
  }
  const med = a => a.length ? Math.round(R.median(a)) : null;
  const horizons = {};
  for (const h of [7, 30, 90]) {
    const a = hz[h];
    if (!a.n) continue;
    const base = a.y / a.n, brier = a.b / a.n, bc = base * (1 - base);
    horizons[h] = {
      n: a.n, actual: pc(base), skill: bc ? Math.round((1 - brier / bc) * 100) : null,
      // je Stufe: wie oft vorhergesagt, vorhergesagte und echte Rückkehr-Quote
      cal: a.cal.map((x, i) => x[0] ? { from: i * 10, n: x[0], pred: pc(x[2] / x[0]), real: pc(x[1] / x[0]) } : null).filter(Boolean),
    };
  }
  const tw = top.week, tm = top.month;
  return {
    cutoffs: cuts.length, from: ds(cuts[0]), to: ds(cuts[cuts.length - 1]),
    horizons,
    topWeek: tw.n ? { size: TOP_WEEK, lift: tw.exp ? tw.hit / tw.exp : null, hits: Math.round(tw.hit / tw.n * 10) / 10, random: Math.round(tw.exp / tw.n * 10) / 10 } : null,
    topMonth: tm.n ? { size: TOP_MONTH, hits: Math.round(tm.hit / tm.n * 10) / 10, random: Math.round(tm.exp / tm.n * 10) / 10 } : null,
    date: dErr.length ? {
      n: dErr.length, medianErr: med(dErr), within7: pc(w7 / dErr.length), within14: pc(w14 / dErr.length), inRange: pc(inRange / dErr.length),
      naiveMedianErr: med(nErr), naiveWithin7: nErr.length ? pc(nw7 / nErr.length) : null,
    } : null,
  };
}

// Stufe der Verlässlichkeit aus dem Backtesting
function levelOf(bt) {
  const s30 = bt.horizons[30] ? bt.horizons[30].skill : 0;
  const tw = bt.topWeek;
  const lift = !tw ? 1 : tw.lift !== null && tw.lift !== undefined ? tw.lift : tw.hits > 0 ? Infinity : 1;   // ungerundet; Zufall 0: jeder Treffer zählt
  if (s30 >= 25 && lift >= 5) return 'HOCH';
  if (s30 >= 12 && lift >= 3) return 'ORDENTLICH';
  if (s30 >= 4 && lift >= 2) return 'MÄSSIG';
  return 'GERING';
}

// Inhalt von returns.json: Prognose je Item am Stichtag T plus Backtesting
function buildReturns(items, meta, T, bt, source) {
  const models = R.train(items, T);
  const preds = R.predictAll(items, models, T);
  preds.sort((a, b) => b.p[hIdx(365)] - a.p[hIdx(365)] || b.p[hIdx(30)] - a.p[hIdx(30)]);
  const inShop = items.filter(it => R.inShopAt(it.st, T)).length;
  // die wahrscheinlichsten Items plus die besten Wochen-Chancen (für "Beste Chancen diese Woche")
  const keep = new Set(preds.slice(0, MAX_LIST));
  [...preds].sort((a, b) => b.p[0] - a.p[0]).slice(0, 50).forEach(x => keep.add(x));
  const list = preds.filter(x => keep.has(x)).map(x => {
    const m = meta.get(x.it.id) || {};
    const o = {
      id: x.it.id, n: m.n || x.it.id, t: m.t || '', r: m.r || '',
      p: SHOW.map(h => r3(x.p[hIdx(h)])),       // Wahrscheinlichkeiten für 7, 30, 90, 365 Tage
      d: x.med, lo: x.lo, hi: x.hi,            // wenn es kommt, dann am ehesten in d Tagen (Bereich lo-hi, 25-75 %)
      ls: ds(x.f.lastSeen), g: x.f.elapsed,    // zuletzt im Shop, Tage seitdem
      tg: x.f.med === null ? null : Math.round(x.f.med), ng: x.f.gaps,   // typische Pause, Anzahl bisheriger Rückkehren
      y: x.f.n365,                             // Auftritte in den letzten 365 Tagen
    };
    if (m.s) o.s = m.s;
    if (m.set) o.set = m.set;
    if (m.e) o.e = m.e;
    if (m.img !== undefined) o.img = m.img;
    if (x.f.ly) o.ly = 1;                      // war vor einem Jahr um diese Zeit im Shop
    if (x.f.mateBack) o.mb = 1;                // Item aus demselben Set ist gerade zurückgekommen
    return o;
  });
  const level = bt ? levelOf(bt) : null;
  return {
    v: 1, generated: new Date().toISOString(), dataDate: ds(T), source,
    horizons: SHOW, counted: preds.length, listed: list.length, inShop, level, backtest: bt, items: list,
  };
}

module.exports = { backtestReturns, buildReturns, levelOf };
