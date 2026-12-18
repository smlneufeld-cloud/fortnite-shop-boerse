// Aus Modell und Backtesting wird alles, was forecast.html anzeigt: Tage, Abschnitte, Faktoren, Phasen,
// Event-Kalender und die Begründung (Verdict).
'use strict';
const { dn, ds, dmy, r1, mean, sdev, clamp, pct, FACTORS, SEGMENTS, H, HW, band, combine, normW, segMean, wMean } = require('./util');
const { makeSeries, TOP_K } = require('./daily');
const { FN_EVENTS, FIXED_HOLIDAYS, EVENT_MIN_ITEMS, eventWindow } = require('./calendar');
const { buildModel } = require('./model');
const { accuracyOf } = require('./accuracy');

/* ---------- Texthilfen */
const sgn = x => { const v = Math.round(x); return (v >= 0 ? '+' : '−') + Math.abs(v); };
const comma = x => String(x).replace('.', ',');
const WD = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
const MON = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
// erhöhen, wenn sich die Rechnung ändert: dann rechnet auch ein zweiter Lauf am selben Tag neu
const FORECAST_VERSION = 3;
const WEEKDAY_SHOWN = 2.7;      // ab diesem |t| gilt ein Wochentagsmuster als belastbar (wie im Modell)

// Ist ein gemessener Effekt belegt, ein schwacher Hinweis oder nicht nachweisbar?
function relation(st) {
  if (!st || st.n < 2 || st.t === null) {
    return { key: 'daten', text: st && st.n === 1 ? 'nur 1 Vergleichsjahr, kein Nachweis möglich' : 'zu wenig Vergleichsdaten' };
  }
  const a = Math.abs(st.t);
  if (a >= st.crit) return { key: st.effect >= 0 ? 'plus' : 'minus', text: `Zusammenhang belegt: im Schnitt ${sgn(st.effect)} Punkte (${st.n} Vergleiche)` };
  if (a > 1) return { key: 'schwach', text: `schwacher Hinweis: ${sgn(st.effect)} Punkte, nicht sicher (${st.n} Vergleiche)` };
  return { key: 'kein', text: `kein Zusammenhang nachweisbar (${sgn(st.effect || 0)} Punkte, ${st.n} Vergleiche)` };
}
const proven = rel => rel.key === 'plus' || rel.key === 'minus';
const effectInfo = st => ({ effect: st.effect, t: st.t, n: st.n, relation: relation(st) });
const btOk = bt => bt && !bt.insufficient;

/* ---------- 14 Tage und Abschnitte */
// Unsicherheitsbereich: Prognose minus die Fehler-Quantile aus dem Backtesting (Fehler = Prognose - echt)
const rangeFrom = (s, q) => ({
  lo: q && q.hi !== null ? r1(clamp(s - q.hi, 0, 100)) : null,
  hi: q && q.lo !== null ? r1(clamp(s - q.lo, 0, 100)) : null,
});

function forecastDays(S, o, mod, weights, bt) {
  const days = [];
  for (let h = 1; h <= H; h++) {
    const t = S.num(o) + h, p = mod.predict(t), s = combine(p, weights);
    days.push({
      date: ds(t), score: r1(s), ...rangeFrom(s, bt && bt.day ? bt.day[h - 1] : null),
      factors: Object.fromEntries(FACTORS.map(f => [f.key, r1(p[f.key])])),
      events: mod.evActive(t), ferien: mod.ferActive(t),
    });
  }
  return days;
}

// Prognosesicherheit = Trefferquote im Backtesting x Datenqualität x Stichprobengröße
function confidenceParts(S, o, bt) {
  const quality = Math.min(1, S.cntR(o - 364, o, o) / 365) * Math.min(1, S.cntR(0, o, o) / 1095);
  const nEval = btOk(bt) ? bt.nEval : 0;
  const sample = nEval / (nEval + 10);
  const value = btOk(bt) && bt.hitRate !== null ? bt.hitRate * quality * sample : 0;
  return { value, quality, sample, nEval };
}

function segmentsOf(days, bt, conf) {
  const scores = days.map(d => d.score);
  return SEGMENTS.map((sg, k) => {
    const s = segMean(scores, sg), b = btOk(bt) ? bt.seg[k] : null;
    return {
      label: sg.label, from: days[sg.from - 1].date, to: days[sg.to - 1].date, score: r1(s), band: band(s), ...rangeFrom(s, b),
      confidence: b && b.hit !== null ? Math.round(b.hit * conf.quality * conf.sample * 100) : 0, mae: b ? b.mae : null,
    };
  });
}

/* ---------- Faktoren */
function phaseOf(S, o, st) {
  const diff = st.m14 !== null && st.m90 !== null ? st.m14 - st.m90 : 0;
  const sd365 = sdev(S.score.slice(Math.max(0, o - 364), o + 1).filter(x => x !== null)) || 25;
  const t = diff / (sd365 / Math.sqrt(14));
  const phase = t >= 1.5 ? 'gut' : t <= -1.5 ? 'schlecht' : t >= 0.75 ? 'eher gut' : t <= -0.75 ? 'eher schlecht' : 'normal';
  return { phase, diff };
}

function factorDetails(S, o, mod, days) {
  const st = mod.stats;
  const weekday = st.weekday.map((w, i) => ({ day: WD[i], eff: r1(w.eff), t: r1(w.t), used: r1(w.shrunk) }));
  const strong = weekday.filter(w => w.t !== null && Math.abs(w.t) >= WEEKDAY_SHOWN).sort((a, b) => Math.abs(b.eff) - Math.abs(a.eff));
  const rhythm = Math.abs(st.acf[7].r) > 2 / Math.sqrt(st.acf[7].n || 1);

  const mid = mod.seasonDev(S.num(o) + 7);
  const midRel = relation(mid);
  const seasonWord = proven(midRel) ? 'belegt' : midRel.key === 'schwach' ? 'schwacher Hinweis' : 'nicht belastbar, zählt kaum';

  const used = key => [...new Set(days.flatMap(d => d[key]))];
  const evName = k => k === 'manuell_event' ? 'eingetragenes Event' : (st.events[k] ? st.events[k].def.label : k);
  const evText = k => `${evName(k)}: ${k === 'manuell_event' ? 'Effekt wie andere Events' : relation(st.events[k]).text}`;
  const evActive = used('events'), ferActive = used('ferien');

  return {
    weekday,
    text: {
      historisch: `Normalniveau (60 und 180 Tage): ${Math.round(st.base)}. `
        + (strong.length ? `Wiederkehrendes Wochenmuster: ${strong.slice(0, 2).map(w => `${w.day} ${sgn(w.eff)}`).join(', ')} Punkte. ` : 'Kein belastbares Wochentagsmuster. ')
        + (rhythm ? `Wochenrhythmus messbar (Korrelation ${comma(st.acf[7].r.toFixed(2))}).` : 'Kein messbarer Wochenrhythmus.'),
      saisonal: mid.n >= 2
        ? `Gleiche Zeit in ${mid.n} Vorjahren: im Schnitt ${sgn(mid.effect)} Punkte gegenüber dem Jahresniveau (${seasonWord}).`
        : 'Zu wenige Vorjahre mit Daten für diesen Zeitraum.',
      events: evActive.length ? evActive.map(evText).join('. ') + '.' : 'Im Prognosezeitraum liegt kein bekanntes Fortnite-Event.',
      aktuell: `Letzte 3 Tage: ${Math.round(st.m3)}, letzte 7 Tage: ${Math.round(st.m7 ?? st.m3)}. `
        + `Der Einfluss klingt mit einer gemessenen Trägheit von ${comma(st.phi.toFixed(2))} pro Tag ab.`,
      ferien: ferActive.length ? ferActive.map(k => `${st.ferien[k].def.label}: ${relation(st.ferien[k]).text}`).join('. ') + '.'
        : 'Keine Ferien oder Feiertage im Prognosezeitraum.',
      trends: `Steigung der letzten 90 Tage: ${sgn(st.slope * 30)} Punkte pro Monat (wird gedämpft fortgeschrieben).`,
    },
  };
}

function factorsOf(days, weights, cfg, bt, st, details) {
  const asPct = x => Math.round(x * 1000) / 10;
  return FACTORS.map(f => {
    const v = wMean(days.map(d => d.factors[f.key]));
    return {
      key: f.key, label: f.label, score: r1(v), weight: asPct(weights[f.key]), defaultWeight: asPct(normW(cfg.weights)[f.key]),
      optimizedWeight: btOk(bt) ? asPct(bt.weights.optimized[f.key]) : null,
      impact: v === null ? null : r1(weights[f.key] * (v - st.base)),
      backtest: bt && bt.perFactor ? bt.perFactor[f.key] : null,
      detail: details.text[f.key],
    };
  });
}

/* ---------- Shop-Phasen: Zeitfenster, Monatsprofil, Top-Shops */
function analysisOf(S, o, st, phase, weekday) {
  const windowOf = k => {
    const v = S.score.slice(Math.max(0, o - k + 1), o + 1).filter(x => x !== null);
    return { days: k, mean: r1(mean(v)), top: pct(v.filter(x => x >= 80).length, v.length), weak: pct(v.filter(x => x < 20).length, v.length), n: v.length };
  };
  // Monatsprofil über alle Jahre: Abweichung vom jeweiligen Jahresniveau
  const months = Array.from({ length: 12 }, () => []);
  for (let i = 0; i <= o; i++) {
    const s = S.score[i], year = S.meanR(i - 182, i + 182, o);
    if (s === null || year === null) continue;
    months[Number(ds(S.num(i)).slice(5, 7)) - 1].push(s - year);
  }
  // Top-Shops (Score >= 80) im letzten Jahr und ihr mittlerer Abstand
  const tops = [];
  for (let i = Math.max(0, o - 364); i <= o; i++) if (S.score[i] !== null && S.score[i] >= 80) tops.push(i);
  return {
    windows: [7, 14, 30, 90, 365].map(windowOf), phase: phase.phase, phaseDiff: r1(phase.diff), base: r1(st.base), weekday,
    acf: Object.fromEntries(Object.entries(st.acf).map(([k, a]) => [k, r1(a.r * 100) / 100])),
    monthProfile: months.map((a, k) => ({ month: MON[k], dev: r1(mean(a)), n: a.length })),
    topGap: tops.length > 1 ? r1((tops[tops.length - 1] - tops[0]) / (tops.length - 1)) : null,
    topCount365: tops.length,
  };
}

/* ---------- Heutiger Shop */
// Einfluss des heutigen Shops: dieselbe Prognose, wenn heute ein durchschnittlicher Tag gewesen wäre
function todayImpact(S, o, ctx, daily, base, weights, total) {
  const alt = { ...daily, score: S.score.slice() };
  alt.score[o] = base;
  const mod2 = buildModel(makeSeries(alt), o, ctx);
  const total2 = wMean(Array.from({ length: H }, (_, h) => combine(mod2.predict(S.num(o) + h + 1), weights)));
  return total - total2;
}
// Wie oft kam im letzten Jahr innerhalb von 14 Tagen ein besserer Tag als der heutige?
function chanceOfBetter(S, o) {
  const today = S.score[o];
  let better = 0, n = 0;
  for (let i = Math.max(0, o - 364); i + H <= o; i++) {
    const v = S.score.slice(i + 1, i + H + 1).filter(x => x !== null);
    if (v.length < 10) continue;
    n++; if (Math.max(...v) > today) better++;
  }
  return pct(better, n);
}

/* ---------- Event-Kalender: die nächsten 30 Tage */
function calendarOf(S, o, st, meta, hol, manualEvents, season = {}) {
  const t0 = S.num(o) + 1, from = ds(t0), to = ds(t0 + 29), fcEnd = ds(t0 + H - 1);
  const cal = [];
  const add = (e, always) => { if (e.end >= from && (always || e.start <= to)) cal.push({ ...e, inForecast: e.start <= fcEnd }); };
  const yNow = Number(from.slice(0, 4));

  const dm = n => ds(n).slice(8, 10) + '.' + ds(n).slice(5, 7) + '.';
  for (const ev of FN_EVENTS) for (const y of [yNow - 1, yNow, yNow + 1]) {
    const w = eventWindow(ev, meta, y, S.num(o)), a = w.a, b = w.b;
    const running = S.num(o) >= a && S.num(o) <= b;
    const sections = meta.sectionHits[ev.key] || [];
    const proof = (meta.recent[ev.key] || 0) >= 3 || sections.length > 0;
    const hint = sections.length ? `Shop-Abschnitte heute: ${sections.slice(0, 3).join(', ')}` : `${meta.recent[ev.key]} passende neue Items in den letzten 3 Wochen`;
    const years = Object.entries(meta.eventYears[ev.key] || {}).filter(([, n]) => n >= EVENT_MIN_ITEMS).map(([yy]) => Number(yy)).filter(yy => yy < y);
    const starts = (meta.eventStarts || {})[ev.key] || {};
    const past = Object.keys(starts).map(Number).filter(yy => yy < y).slice(-3).map(yy => `${yy}: ${dm(dn(starts[yy]))}`);
    let why, status = 'vermutet';
    if (w.src === 'abschnitt') {
      status = 'bestätigt';
      why = `Start erkannt am ${dm(a)} (Shop-Abschnitt „${w.sections.slice(0, 2).join('“, „')}“)` +
        (w.ended ? `, Abschnitt seit ${dm(b + 1)} weg, Event vorbei` : `, Ende geschätzt aus der üblichen Dauer von ${ev.len} Tagen`);
    } else if (w.src === 'items') {
      status = 'bestätigt';
      why = `Start erkannt am ${dm(a)} (neue passende Items im Shop), Ende geschätzt aus der üblichen Dauer von ${ev.len} Tagen`;
    } else {
      why = (w.offYears >= 2 ? `geschätzt aus den echten Starts der Vorjahre (${past.join(', ')})` : 'übliche Zeit') +
        `, in den Vorjahren ${years.length ? 'nachweisbar ' + years.slice(-4).join(', ') : 'nicht nachweisbar'}` +
        (running && proof ? `. Erste Hinweise: ${hint}` : '');
    }
    add({ kind: 'fortnite', key: ev.key, name: ev.label, start: ds(a), end: ds(b), status, why, ...effectInfo(st.events[ev.key]) });
  }
  if (st.nextSeason !== null) {
    const se = st.seasonEndKnown;
    add({ kind: 'fortnite', key: 'saisonstart', name: se ? 'Neue Saison' : 'Neue Saison (geschätzt)', start: ds(st.nextSeason), end: ds(st.nextSeason + 6),
      status: se ? 'bestätigt' : 'vermutet',
      why: se ? `aktuelle Saison${season.name ? ' (' + season.name + ')' : ''} endet laut Battle Pass am ${dmy(season.end)}` + (season.source ? ', Quelle: ' + season.source : '')
        : 'aus den bisherigen Saisonlängen geschätzt (offizielles Saisonende in data/forecast/config.json eintragen)',
      ...effectInfo(st.events.saisonstart) }, se);   // offizielles Saisonende immer zeigen, auch wenn es weiter weg ist
  }
  for (const e of manualEvents) {
    const isEvent = e.type === 'event';
    add({ kind: 'fortnite', key: isEvent ? 'manuell_event' : 'kooperation', name: e.name || 'Eingetragenes Event', start: e.start, end: e.end,
      status: 'bestätigt', why: e.source ? 'Quelle: ' + e.source : 'von Hand eingetragen',
      ...(isEvent ? { relation: { key: 'kein', text: 'Effekt wie der Schnitt der wiederkehrenden Events' } } : effectInfo(st.events.kooperation)) });
  }
  for (const def of FIXED_HOLIDAYS) for (const y of [yNow - 1, yNow]) {
    const [a, b] = def.win(y);
    add({ kind: 'feiertag', key: def.key, name: def.label, start: ds(a), end: ds(b), status: 'bestätigt', why: 'fester Termin', ...effectInfo(st.ferien[def.key]) });
  }
  const inRange = ([d]) => d >= from && d <= to;
  for (const [d, n] of Object.entries(hol.dePublic).filter(inRange)) {
    add({ kind: 'feiertag', key: 'feiertag_de', name: n + ' (DE)', start: d, end: d, status: 'bestätigt', why: 'OpenHolidays API', ...effectInfo(st.ferien.feiertag_de) });
  }
  for (const [d, n] of Object.entries(hol.intlPublic).filter(inRange)) {
    add({ kind: 'feiertag', key: 'feiertag_int', name: n.join(', '), start: d, end: d, status: 'bestätigt', why: 'Nager.Date API', ...effectInfo(st.ferien.feiertag_int) });
  }
  // Schulferien der Bundesländer nach Namen zusammenfassen (z. B. alle "Weihnachtsferien")
  const periods = new Map();
  for (const p of hol.periods) {
    if (p.end < from || p.start > to) continue;
    const name = p.name || 'Schulferien';
    const g = periods.get(name) || { start: p.start, end: p.end, n: 0 };
    if (p.start < g.start) g.start = p.start;
    if (p.end > g.end) g.end = p.end;
    g.n += p.states;
    periods.set(name, g);
  }
  for (const [name, g] of periods) {
    const m = Number(g.start.slice(5, 7)), key = m >= 6 && m <= 9 ? 'sommerferien' : 'schulferien';
    add({ kind: 'ferien', key, name, start: g.start, end: g.end, status: 'bestätigt',
      why: `${Math.min(16, g.n)} von 16 Bundesländern (OpenHolidays API)`, ...effectInfo(st.ferien[key]) });
  }
  return cal.sort((a, b) => a.start.localeCompare(b.start) || a.name.localeCompare(b.name));
}

/* ---------- Analyzer Verdict */
function verdictOf({ days, total, st, phase, factors, calendar, todayScore, impact, bt }) {
  const v = [];
  v.push(`Für ${dmy(days[0].date)} bis ${dmy(days[H - 1].date)} erwartet der Analyzer ${Math.round(total)} von 100 Punkten (${band(total)}). 50 entspricht einem typischen Shop-Tag des letzten Jahres.`);
  const m14 = Math.round(st.m14), m90 = Math.round(st.m90);
  v.push({
    gut: `Gerade läuft eine gute Phase: Die letzten 14 Tage lagen bei ${m14} Punkten, deutlich über dem 90-Tage-Schnitt von ${m90}.`,
    schlecht: `Gerade läuft eine schwache Phase: Die letzten 14 Tage lagen bei ${m14} Punkten, deutlich unter dem 90-Tage-Schnitt von ${m90}.`,
    'eher gut': `Die letzten 14 Tage (${m14}) liegen etwas über dem 90-Tage-Schnitt (${m90}), eine leicht gute Phase.`,
    'eher schlecht': `Die letzten 14 Tage (${m14}) liegen etwas unter dem 90-Tage-Schnitt (${m90}), eine leicht schwache Phase.`,
  }[phase] || `Die letzten 14 Tage (${Math.round(st.m14 ?? st.base)}) liegen im normalen Bereich des 90-Tage-Schnitts (${Math.round(st.m90 ?? st.base)}).`);

  const ranked = factors.filter(f => f.impact !== null).sort((a, b) => Math.abs(b.impact) - Math.abs(a.impact));
  const list = fs => fs.slice(0, 2).map(f => `${f.label} (${sgn(f.impact)})`).join(', ');
  const up = ranked.filter(f => f.impact >= 0.5), down = ranked.filter(f => f.impact <= -0.5);
  if (up.length) v.push(`Nach oben ziehen vor allem: ${list(up)}.`);
  if (down.length) v.push(`Nach unten ziehen: ${list(down)}.`);
  if (!up.length && !down.length) v.push('Kein Faktor weicht deutlich vom Normalniveau ab.');

  const inFc = calendar.filter(c => c.inForecast && c.relation);
  const evProven = inFc.filter(c => proven(c.relation)), evNone = inFc.filter(c => c.relation.key === 'kein');
  if (evProven.length) v.push(`Belegte Einflüsse im Zeitraum: ${evProven.slice(0, 3).map(c => `${c.name} (${sgn(c.effect)})`).join(', ')}.`);
  if (evNone.length) v.push(`Ohne nachweisbaren Einfluss in den Vorjahren und deshalb neutral bewertet: ${evNone.slice(0, 3).map(c => c.name).join(', ')}.`);

  v.push(`Der heutige Shop hat ${Math.round(todayScore)} Punkte und verschiebt die Prognose um ${sgn(impact)} Punkte.`);
  if (btOk(bt)) {
    v.push(`Im Backtesting (${bt.nEval} Prognosen von ${dmy(bt.from)} bis ${dmy(bt.to)}) lag der 14-Tage-Wert im Schnitt ${comma(bt.mae)} Punkte daneben, eine einfache Fortschreibung des 90-Tage-Schnitts ${comma(bt.maeNaive)} Punkte.`);
  } else {
    v.push('Für ein Backtesting reicht die Historie noch nicht, die Prognosesicherheit ist deshalb 0 %.');
  }
  return v;
}

/* ---------- Alles zusammen */
function buildReport({ S, o, ctx, daily, cfg, bt, source, hol, log }) {
  const weights = btOk(bt) ? bt.weights.active : normW(cfg.weights);
  const mod = buildModel(S, o, ctx), st = mod.stats;
  const dataDate = ds(S.num(o)), firstScored = S.score.findIndex(x => x !== null);

  const days = forecastDays(S, o, mod, weights, bt);
  const total = wMean(days.map(d => d.score));
  const conf = confidenceParts(S, o, bt);
  const segments = segmentsOf(days, bt, conf);
  const details = factorDetails(S, o, mod, days);
  const factors = factorsOf(days, weights, cfg, bt, st, details);
  const phase = phaseOf(S, o, st);
  const calendar = calendarOf(S, o, st, ctx.meta, hol, ctx.manualEvents, ctx.season || {});
  const todayScore = S.score[o];
  const impact = todayImpact(S, o, ctx, daily, st.base, weights, total);
  const historyLen = Math.min(120, o + 1);
  const accuracy = accuracyOf(bt, Math.round(conf.value * 100) / 100, log, S, o);

  const report = {
    status: 'ok', version: FORECAST_VERSION, generated: new Date().toISOString(), dataDate, source,
    score: Math.round(total), band: band(total), confidence: Math.round(conf.value * 100),
    confidenceParts: {
      hitRate: btOk(bt) && bt.hitRate !== null ? Math.round(bt.hitRate * 100) : null, quality: Math.round(conf.quality * 100),
      sample: Math.round(conf.sample * 100), n: conf.nEval, tol: btOk(bt) ? bt.tol : null,
      maeSkill: btOk(bt) && bt.maeNaive ? Math.round((1 - bt.mae / bt.maeNaive) * 100) : null,
    },
    period: { from: days[0].date, to: days[H - 1].date },
    segments, days, factors,
    analysis: analysisOf(S, o, st, phase, details.weekday),
    today: {
      date: dataDate, score: todayScore, raw: daily.raw[o], inShop: daily.inShop[o], debuts: daily.debuts[o],
      longBack: daily.longBack[o], collab: daily.collab[o], impact: r1(impact), pBetter: chanceOfBetter(S, o),
    },
    calendar,
    verdict: verdictOf({ days, total, st, phase: phase.phase, factors, calendar, todayScore, impact, bt }),
    backtest: bt ? { ...bt, day: undefined, points: undefined } : null,
    accuracy,
    live: accuracy.live,
    history: Array.from({ length: historyLen }, (_, k) => { const i = o - historyLen + 1 + k; return [ds(S.num(i)), S.score[i]]; }),
    method: {
      topK: TOP_K, horizonWeights: HW.map(x => Math.round(x * 100) / 100),
      scoredSince: ds(S.num(firstScored)), daysWithData: S.cntR(0, o, o),
    },
  };
  return { report, total };
}

module.exports = { buildReport, relation, FORECAST_VERSION };
