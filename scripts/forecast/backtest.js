// Backtesting: Für viele vergangene Prognosetage wird genau so prognostiziert wie heute (nur mit den damals bekannten
// Daten) und mit den echten Scores verglichen. Daraus kommen Fehlermaße, optimierte Gewichte und Unsicherheitsbereiche.
'use strict';
const { ds, mean, sdev, r1, quantile, correlation, share, FACTORS, DEFAULT_WEIGHTS, H, SEGMENTS, band, combine, normW, segMean, wMean } = require('./util');
const { buildModel } = require('./model');
const { bestDays, chanceOfBetter } = require('./recommendation');

const STEP = 3;                 // alle 3 Tage ein Prognosetag
const MIN_ROWS = 20;
const TRAIN_SHARE = 0.7;
const OPT_STEP = 0.05;

// Prognosen aller Faktoren für alle vergangenen Prognosetage sammeln
function collectRows(S, ctx) {
  const sc = S.score, last = S.L - 1;
  const firstKnown = sc.findIndex(x => x !== null);
  if (firstKnown < 0) return null;
  const rows = [];
  for (let o = Math.max(firstKnown + 730, last - 3 * 365); o <= last - H; o += STEP) {
    if (sc[o] === null) continue;
    const mod = buildModel(S, o, ctx);
    const actual = [], fp = Object.fromEntries(FACTORS.map(f => [f.key, []]));
    for (let h = 1; h <= H; h++) {
      const p = mod.predict(S.num(o) + h);
      actual.push(sc[o + h]);
      for (const f of FACTORS) fp[f.key].push(p[f.key]);
    }
    if (actual.filter(x => x !== null).length < 10) continue;
    rows.push({ o, actual, fp, naive: mod.stats.naive });
  }
  return rows;
}

// Gemischte Tagesprognosen einer Zeile mit Gewichten w
const mixed = (row, w) => Array.from({ length: H }, (_, h) =>
  combine(Object.fromEntries(FACTORS.map(f => [f.key, row.fp[f.key][h]])), w));

// Fehler einer Gewichtung über mehrere Zeilen: 14-Tage-Wert, pro Abschnitt und pro Tag (Fehler = Prognose - echt)
function evaluate(w, rows) {
  let absSum = 0, n = 0;
  const errs = [], segE = SEGMENTS.map(() => []), dayE = Array.from({ length: H }, () => []);
  for (const r of rows) {
    const pred = mixed(r, w);
    const a = wMean(r.actual), p = wMean(pred);
    if (a === null || p === null) continue;
    absSum += Math.abs(p - a); n++; errs.push(p - a);
    SEGMENTS.forEach((s, k) => {
      const sa = segMean(r.actual, s), sp = segMean(pred, s);
      if (sa !== null && sp !== null) segE[k].push(sp - sa);
    });
    pred.forEach((v, h) => { if (v !== null && r.actual[h] !== null) dayE[h].push(v - r.actual[h]); });
  }
  return { mae: n ? absSum / n : Infinity, n, errs, segE, dayE };
}

// Gewichte schrittweise verschieben (je 5 Prozentpunkte von einem Faktor zum anderen), solange der Fehler sinkt
function optimizeWeights(start, rows) {
  let w = { ...start }, best = evaluate(w, rows).mae, improved = true, it = 0;
  while (improved && it++ < 300) {
    improved = false;
    for (const a of FACTORS) for (const b of FACTORS) {
      if (a === b || w[b.key] < OPT_STEP - 1e-9) continue;
      const cand = { ...w }; cand[a.key] += OPT_STEP; cand[b.key] -= OPT_STEP;
      const m = evaluate(cand, rows).mae;
      if (m < best - 1e-6) { best = m; w = cand; improved = true; }
    }
  }
  return w;
}

function backtest(S, ctx, cfg) {
  const rows = collectRows(S, ctx);
  if (rows === null) return null;
  if (rows.length < MIN_ROWS) return { n: rows.length, insufficient: true };

  // Chronologische Aufteilung: erste 70 % zum Optimieren, letzte 30 % zum Prüfen (kein Blick in die Zukunft)
  const cut = Math.floor(rows.length * TRAIN_SHARE), train = rows.slice(0, cut), valid = rows.slice(cut);
  const optimize = cfg.optimize !== false;
  const wDef = normW(cfg.weights || DEFAULT_WEIGHTS);
  const wOpt = optimize ? optimizeWeights(wDef, train) : { ...wDef };
  const defVal = evaluate(wDef, valid), optVal = evaluate(wOpt, valid);
  const useOpt = optimize && optVal.mae < defVal.mae - 0.05;
  const wAct = useOpt ? wOpt : wDef;

  // Gütemaße nur über Prognosen, deren Gewichte nicht an genau diesen Tagen angepasst wurden
  const evalRows = useOpt ? valid : rows;
  const ev = evaluate(wAct, evalRows);
  const act14 = evalRows.map(r => wMean(r.actual)).filter(x => x !== null);
  // Toleranz für einen Treffer: halbe Streuung der echten 14-Tage-Werte (eine Prognose ohne jedes Wissen trifft so nur
  // in rund 38 % der Fälle), außer in der Konfiguration ist ein fester Wert eingetragen.
  const tol = Number(cfg.hitTolerance) > 0 ? Number(cfg.hitTolerance) : Math.max(2, Math.round(sdev(act14) * 0.5 * 10) / 10);
  const hit = errs => errs.length ? share(errs, e => Math.abs(e) <= tol) : null;

  // Vergleichsprognosen: 90-Tage-Schnitt fortschreiben, bzw. immer 50
  const naiveE = [], fiftyE = [];
  let catHit = 0, catN = 0;
  for (const r of evalRows) {
    const a = wMean(r.actual);
    if (a === null) continue;
    naiveE.push(Math.abs(r.naive - a)); fiftyE.push(Math.abs(50 - a));
    const p = wMean(mixed(r, wAct));
    if (p === null) continue;
    catN++; if (band(a) === band(p)) catHit++;
  }

  // Jede geprüfte Prognose kompakt für die Treffsicherheits-Statistik (accuracy.js): Prognosetag, Prognose und echter
  // 14-Tage-Wert, Tageswert am Prognosetag, damalige Chance auf einen deutlich besseren Tag und bester echter Tag
  // danach. Landet nicht in latest.json.
  const points = [];
  for (const r of evalRows) {
    const a = wMean(r.actual), p = wMean(mixed(r, wAct)), seen = r.actual.filter(x => x !== null);
    if (a !== null && p !== null) points.push({ date: ds(S.num(r.o)), p, a, today: S.score[r.o], chance: chanceOfBetter(bestDays(S, r.o), S.score[r.o]), best: Math.max(...seen) });
  }

  // Einzelne Faktoren: Fehler und Zusammenhang mit dem echten Wert
  const perFactor = {};
  for (const f of FACTORS) {
    const xs = [], ys = [], es = [];
    for (const r of evalRows) {
      const p = wMean(r.fp[f.key]), a = wMean(r.actual);
      if (p === null || a === null) continue;
      xs.push(p); ys.push(a); es.push(Math.abs(p - a));
    }
    const corr = xs.length > 10 ? Math.round(correlation(xs, ys) * 100) / 100 : null;
    perFactor[f.key] = { mae: r1(mean(es)), corr, n: es.length };
  }

  return {
    n: rows.length, nEval: ev.n, from: ds(S.num(rows[0].o)), to: ds(S.num(rows[rows.length - 1].o)), step: STEP,
    mae: r1(ev.mae), maeNaive: r1(mean(naiveE)), mae50: r1(mean(fiftyE)),
    hitRate: hit(ev.errs), tol, sd14: r1(sdev(act14)),
    catHit: catN ? catHit / catN : null,
    seg: SEGMENTS.map((s, k) => {
      const e = ev.segE[k];
      return { label: s.label, mae: r1(mean(e.map(Math.abs))), hit: hit(e), lo: quantile(e, 0.1), hi: quantile(e, 0.9), n: e.length };
    }),
    day: ev.dayE.map(e => ({ mae: r1(mean(e.map(Math.abs))), lo: quantile(e, 0.1), hi: quantile(e, 0.9) })),
    errLo: quantile(ev.errs, 0.1), errHi: quantile(ev.errs, 0.9),
    perFactor, points,
    weights: {
      default: wDef, optimized: wOpt, active: wAct, usedOptimized: useOpt,
      trainMae: { default: r1(evaluate(wDef, train).mae), optimized: r1(evaluate(wOpt, train).mae) },
      validMae: { default: r1(defVal.mae), optimized: r1(optVal.mae) }, nTrain: train.length, nValid: valid.length,
    },
  };
}

module.exports = { backtest };
