// Selbsttest für den Forecast-Rechenkern: node scripts/forecast-test.js
// Prüft vor allem, dass es kein Daten-Leakage gibt: Eine Prognose zum Tag o darf sich nicht ändern, wenn man
// alles nach o verändert. Die Testdaten sind zufällig erzeugt und werden nirgends angezeigt.
'use strict';
const assert = require('assert');
const L = require('./forecast/index');

let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const today = '2026-12-09', T = L.dn(today);
const items = [];
for (let k = 0; k < 2500; k++) {
  const a = T - Math.floor(rnd() * 5 * 365), dates = [];
  let t = a + Math.floor(rnd() * 10);
  while (t <= T) { const len = 1 + Math.floor(rnd() * 3); for (let j = 0; j < len && t <= T; j++) dates.push(L.ds(t++)); t += Math.floor(rnd() * rnd() * 300 + 5); }
  items.push(L.normItem({ id: 'T' + k, name: 'Test ' + k, type: { value: ['outfit', 'emote', 'pickaxe', 'wrap'][k % 4] },
    series: rnd() < 0.2 ? { value: 'Icon Series' } : null, added: L.ds(a), introduction: { backendValue: Math.floor((a - L.dn('2021-01-01')) / 80), text: 'S' },
    shopHistory: dates }, today));
}
const daily = L.buildDaily(items, today);
daily.score = L.scoreSeries(daily.raw);
const meta = L.deriveMeta(items, today, []);
const hf = L.holidayFeatures({});
const ctx = { meta, hf, daily, manualEvents: [] };
const S = L.makeSeries(daily);

// 1) Tages-Score nutzt nur Vergangenheit
const i0 = daily.raw.length - 200;
const raw2 = daily.raw.slice(); for (let i = i0 + 1; i < raw2.length; i++) raw2[i] = raw2[i] === null ? null : rnd() * 50;
const sc2 = L.scoreSeries(raw2);
for (let i = 0; i <= i0; i++) assert.strictEqual(sc2[i], daily.score[i], 'Score-Leakage an Tag ' + i);

// 2) Modell zum Tag o nutzt nur Scores bis o
const o = S.L - 100;
const m1 = L.buildModel(S, o, ctx);
const alt = { ...daily, score: daily.score.slice(), collabDebut: daily.collabDebut.slice() };
for (let i = o + 1; i < alt.score.length; i++) { alt.score[i] = Math.round(rnd() * 1000) / 10; alt.collabDebut[i] = 9; }
const m2 = L.buildModel(L.makeSeries(alt), o, { ...ctx, daily: alt });
for (let h = 1; h <= L.H; h++) {
  const t = S.num(o) + h, a = m1.predict(t), b = m2.predict(t);
  for (const f of L.FACTORS) assert.strictEqual(a[f.key], b[f.key], `Leakage im Faktor ${f.key} (Tag +${h})`);
}

// 2b) Token-Empfehlung zum Tag o nutzt nur Scores bis o und folgt der Chance auf einen besseren Tag
const best = L.bestDays(S, o);
assert.deepStrictEqual(L.bestDays(L.makeSeries(alt), o), best, 'Leakage in der Token-Empfehlung');
assert.strictEqual(L.chanceOfBetter(best, 95), 0, 'mehr als 100 Punkte gibt es nicht');
assert.strictEqual(L.recommendationIndex(L.chanceOfBetter(best, 95)), 0);
assert.strictEqual(L.recommendationIndex(L.chanceOfBetter(best, 0)), 3);
const from = L.redeemFrom(best);
assert.ok(L.recommendationIndex(L.chanceOfBetter(best, from)) <= 1 && L.recommendationIndex(L.chanceOfBetter(best, from - 1)) >= 2);
assert.strictEqual(L.recommendationIndex(L.chanceOfBetter([], 50)), null, 'ohne Daten keine Empfehlung');

// 3) Gewichte, Bänder, Gesamtwert
const w = L.normW(L.DEFAULT_WEIGHTS);
assert.ok(Math.abs(Object.values(w).reduce((x, y) => x + y, 0) - 1) < 1e-9);
assert.strictEqual(L.band(85), 'EXCELLENT'); assert.strictEqual(L.band(60), 'GUT'); assert.strictEqual(L.band(59.9), 'MITTEL');
assert.strictEqual(L.band(20), 'EHER SCHLECHT'); assert.strictEqual(L.band(0), 'SCHLECHT');
assert.strictEqual(L.ds(L.easter(2027)), '2027-03-28');
assert.strictEqual(L.ds(L.easter(2026)), '2026-04-05');

// 4) Backtesting läuft und liefert plausible Werte
const bt = L.backtest(S, ctx, { weights: L.DEFAULT_WEIGHTS, optimize: true });
assert.ok(bt && !bt.insufficient && bt.n > 100, 'Backtesting zu klein');
assert.ok(bt.hitRate >= 0 && bt.hitRate <= 1);
// 5) Rückkehr-Prognose: Merkmale und Lernen am Stichtag sehen nichts nach dem Stichtag
{
  const R = require('./forecast/returns');
  const { buildStints, decodeStints } = require('./forecast/stints');
  const meta = new Map(items.map(i => [i.id, { t: i.type }]));
  const st1 = decodeStints(buildStints(items, today));
  const Tc = T - 120;
  const st2 = new Map([...st1].map(([id, a]) => [id, a.filter(x => x.s <= Tc).map(x => ({ s: x.s, e: Math.min(x.e, Tc) }))
    .concat(rnd() < 0.5 ? [{ s: Tc + 3, e: Tc + 5 }] : [])]));
  const i1 = R.prepare(st1, meta), i2 = R.prepare(st2, meta);
  const m1 = R.train(i1, Tc, { years: 1, step: 28 }), m2 = R.train(i2, Tc, { years: 1, step: 28 });
  const p1 = R.predictAll(i1, m1, Tc), p2 = R.predictAll(i2, m2, Tc);
  assert.ok(p1.length > 100, 'Rückkehr: zu wenige Prognosen im Test');
  assert.strictEqual(p1.length, p2.length, 'Rückkehr: andere Item-Zahl');
  p1.forEach((x, k) => x.p.forEach((v, j) => assert.ok(Math.abs(v - p2[k].p[j]) < 1e-9, 'Leakage in der Rückkehr-Prognose')));
}
console.log(`OK: kein Leakage, Backtesting ${bt.n} Prognosen, MAE ${bt.mae} (naiv ${bt.maeNaive}), Treffer ±${bt.tol}: ${Math.round(bt.hitRate * 100)} %`);
