// Treffsicherheit: Wie genau war der Analyzer bisher? Ausgewertet werden die Prognosen aus dem Backtesting (gleiche
// Rechnung, nur mit den damals bekannten Daten) und die echten, täglich gespeicherten Prognosen aus log.json.
'use strict';
const { dn, ds, r1, mean, share, H, BANDS, band, wMean } = require('./util');

const BETTER = 10;           // so viele Punkte muss ein späterer Tag besser sein, damit sich Abwarten gelohnt hat
const MIN_GROUP = 10;        // kleinere Gruppen werden angezeigt, aber nicht für Aussagen im Text verwendet

const dmy = d => { const [y, m, t] = d.split('-'); return `${t}.${m}.${y}`; };
const pc = x => x === null ? null : Math.round(x * 100);
const tenth = x => Math.round(x * 10);

// Gleiche Regel wie die Token-Empfehlung in forecast.html (ohne persönliche ★-Bewertungen):
// 0 JETZT EINLÖSEN, 1 EHER EINLÖSEN, 2 ABWARTEN, 3 DEFINITIV ABWARTEN
function recommendationIndex(D, today) {
  if (D >= 12) return 3;
  if (D >= 4) return 2;
  if (D > -4) return today >= 50 ? 1 : 2;
  return D > -12 ? 1 : 0;
}

// Hätte die Empfehlung gestimmt? Abwarten stimmt, wenn innerhalb von 14 Tagen ein deutlich besserer Tag kam,
// Einlösen stimmt, wenn keiner kam.
function recommendationCheck(points, c) {
  let ok = 0, waitN = 0, waitOk = 0, redeemN = 0, redeemOk = 0, betterCame = 0;
  for (const x of points) {
    const k = recommendationIndex(c * x.p + (1 - c) * 50 - x.today, x.today);
    const better = x.best >= x.today + BETTER;
    if (better) betterCame++;
    if (k >= 2) { waitN++; if (better) { waitOk++; ok++; } }
    else { redeemN++; if (!better) { redeemOk++; ok++; } }
  }
  const n = points.length;
  return {
    n, margin: BETTER, correct: pc(ok / n),
    wait: { n: waitN, correct: waitN ? pc(waitOk / waitN) : null },
    redeem: { n: redeemN, correct: redeemN ? pc(redeemOk / redeemN) : null },
    alwaysWait: pc(betterCame / n), alwaysRedeem: pc(1 - betterCame / n),
  };
}

// Echte Prognosen seit Trackingstart: jede gespeicherte Prognose wird geprüft, sobald ihre 14 Tage vorbei sind.
function liveCheck(log, S, o, tol) {
  const errs = [];
  let next = null;
  for (const x of log) {
    const i = S.idx(dn(x.d));
    if (i + H > o) {                              // 14 Tage noch nicht vorbei
      const due = ds(dn(x.d) + H);
      if (next === null || due < next) next = due;
      continue;
    }
    const actual = wMean(S.score.slice(i + 1, i + H + 1));
    if (actual !== null && x.s !== null) errs.push(x.s - actual);
  }
  return {
    n: errs.length, stored: log.length, since: log.length ? log[0].d : null, nextCheck: next,
    mae: r1(mean(errs.map(Math.abs))), hit: errs.length && tol ? pc(share(errs, e => Math.abs(e) <= tol)) : null,
  };
}

function levelOf(hit, skill) {
  if (hit >= 0.65 && skill >= 0.2) return 'HOCH';
  if (hit >= 0.5 && skill >= 0.1) return 'ORDENTLICH';
  if (hit >= 0.35 && skill > 0) return 'MÄSSIG';
  return 'GERING';
}

const ADVICE = {
  HOCH: 'Fazit: Auf die Prognose kannst du dich meistens verlassen, auch beim genauen Wert.',
  ORDENTLICH: 'Fazit: Die Richtung stimmt meistens, beim genauen Wert solltest du ein paar Punkte Spielraum einplanen.',
  'MÄSSIG': 'Fazit: Nimm die Prognose als groben Hinweis auf die Richtung, nicht als genauen Wert. Einzelne Tage kann sie nicht vorhersagen.',
  GERING: 'Fazit: Die Prognose ist kaum besser als eine Faustregel. Verlass dich lieber auf den heutigen Shop.',
};

function accuracyOf(bt, confidence, log, S, o) {
  const live = liveCheck(log, S, o, bt && !bt.insufficient ? bt.tol : null);
  if (!bt || bt.insufficient || !bt.points || !bt.points.length) {
    return { status: 'insufficient', live, summary: ['Für eine Treffsicherheits-Statistik gibt es noch zu wenig Historie.'] };
  }
  const pts = bt.points, tol = bt.tol, n = pts.length;
  const err = pts.map(x => x.p - x.a), abs = err.map(Math.abs);
  const within = lim => pc(share(abs, e => e <= lim));
  const skill = bt.maeNaive ? 1 - bt.mae / bt.maeNaive : 0;

  // Nach vorhergesagter Stufe: Wie oft lag die Prognose richtig, und was kam im Schnitt wirklich?
  const byBand = BANDS.map(([, name]) => {
    const g = pts.filter(x => band(x.p) === name);
    return {
      band: name, n: g.length,
      hit: g.length ? pc(share(g, x => Math.abs(x.p - x.a) <= tol)) : null,
      sameBand: g.length ? pc(share(g, x => band(x.a) === name)) : null,
      pred: r1(mean(g.map(x => x.p))), actual: r1(mean(g.map(x => x.a))),
    };
  }).reverse();                                      // SCHLECHT … EXCELLENT

  // Über die Zeit: pro Kalenderjahr der Prognosetage
  const years = [...new Set(pts.map(x => x.date.slice(0, 4)))];
  const byYear = years.map(y => {
    const g = pts.filter(x => x.date.startsWith(y)), e = g.map(x => Math.abs(x.p - x.a));
    return { year: y, n: g.length, from: g[0].date, to: g[g.length - 1].date, mae: r1(mean(e)), hit: pc(share(e, v => v <= tol)) };
  });

  const horizon = bt.seg.map(s => ({ label: s.label, hit: pc(s.hit), mae: s.mae, n: s.n }));
  const rec = recommendationCheck(pts, confidence);
  const level = levelOf(bt.hitRate, skill);

  // Klartext
  const hit = pc(bt.hitRate), w10 = within(10);
  const summary = [
    `In ${tenth(bt.hitRate)} von 10 geprüften Fällen lag der 14-Tage-Wert höchstens ±${String(tol).replace('.', ',')} Punkte daneben, in ${Math.round(w10 / 10)} von 10 höchstens ±10 Punkte.`,
    skill > 0
      ? `Gegenüber einer einfachen Faustregel (Schnitt der letzten 90 Tage fortschreiben) liegt der Analyzer im Schnitt ${Math.round(skill * 100)} % näher am echten Wert.`
      : 'Gegenüber einer einfachen Faustregel (Schnitt der letzten 90 Tage fortschreiben) ist der Analyzer im Schnitt nicht genauer.',
  ];
  const big = byBand.filter(b => b.n >= MIN_GROUP).sort((a, b) => b.hit - a.hit);
  if (big.length >= 2) {
    summary.push(`Am verlässlichsten sind Prognosen der Stufe ${big[0].band} (${big[0].hit} % Treffer), am wenigsten ${big[big.length - 1].band} (${big[big.length - 1].hit} %).`);
  }
  const h0 = horizon[0], hN = horizon[horizon.length - 1];
  if (h0.hit !== null && hN.hit !== null) {
    summary.push(h0.hit > hN.hit + 3
      ? `Nahe Tage treffen besser: ${h0.label} zu ${h0.hit} %, ${hN.label} nur noch zu ${hN.hit} %.`
      : `Nahe und ferne Tage treffen etwa gleich oft (${h0.label} ${h0.hit} %, ${hN.label} ${hN.hit} %).`);
  }
  const bestRule = Math.max(rec.alwaysWait, rec.alwaysRedeem);
  summary.push(`Die Token-Empfehlung lag in ${rec.correct} % der Fälle richtig. Zum Vergleich: Immer abwarten wäre zu ${rec.alwaysWait} % richtig gewesen, immer einlösen zu ${rec.alwaysRedeem} %`
    + (rec.correct > bestRule ? ', die Empfehlung ist also besser als beide Faustregeln.' : ', die Empfehlung ist also nicht besser als die bessere Faustregel.'));
  summary.push(live.n
    ? `Echte, vorab gespeicherte Prognosen: ${live.n} geprüft, im Schnitt ${String(live.mae).replace('.', ',')} Punkte daneben${live.hit !== null ? `, ${live.hit} % Treffer` : ''}.`
      + (live.n < MIN_GROUP ? ' Das sind noch zu wenige für ein sicheres Urteil.' : '')
    : `Echte Prognosen werden seit ${live.since ? dmy(live.since) : 'jetzt'} gespeichert. Die erste kann ${live.nextCheck ? `am ${dmy(live.nextCheck)}` : 'nach 14 Tagen'} geprüft werden, bis dahin beruhen alle Zahlen auf dem Backtesting.`);
  summary.push(ADVICE[level]);

  return {
    status: 'ok', level, n, from: bt.from, to: bt.to, tol, hit, mae: bt.mae, maeNaive: bt.maeNaive, skill: Math.round(skill * 100),
    sameBand: pc(bt.catHit), within: { 5: within(5), 10: w10, 15: within(15) },
    bias: r1(mean(err)), byBand, horizon, byYear, recommendation: rec, live, summary,
  };
}

module.exports = { accuracyOf, liveCheck, recommendationIndex };
