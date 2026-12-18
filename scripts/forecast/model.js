// Das Prognosemodell zu einem Prognosetag o (Index in der Score-Reihe).
// Jeder der sechs Faktoren sagt den Tages-Score für einen Zieltag t (Tagnummer) voraus und sieht dabei NUR Scores
// bis einschließlich o. Die Faktoren werden später mit den Gewichten gemischt (util.combine).
'use strict';
const { dn, wday, yearOf, mean, sdev, clamp, H } = require('./util');
const { FN_EVENTS, EVENT_MIN_ITEMS, eventWindow, eventActiveOn } = require('./calendar');
const { shrinkF, shrinkStats, featureEffect, windowEffect } = require('./effects');

const WEEKDAY_CRIT = 2.7;        // 7 Wochentage = 7 Tests gleichzeitig, deshalb strengere Schwelle als 1,96

// Gemeinsame Grundlage aller Faktoren
function baseLevels(S, o) {
  const m = k => S.meanR(o - k + 1, o, o);                  // Mittel der letzten k Tage
  const m90 = m(90) ?? m(30) ?? 50;
  // Normalniveau: Mittel aus 60- und 180-Tage-Schnitt (im Backtesting stabiler als ein einzelnes Fenster)
  const base = 0.5 * (m(60) ?? m90) + 0.5 * (m(180) ?? m90);
  return { m, base, naive: m90 };
}

// Scores des letzten Jahres (364 Tage bis o) mit Mittel und Streuung
function lastYear(S, o) {
  const pts = [];
  for (let i = Math.max(0, o - 363); i <= o; i++) if (S.score[i] !== null) pts.push([i, S.score[i]]);
  const vals = pts.map(p => p[1]);
  return { pts, mean: mean(vals) ?? 50, sd: sdev(vals) || 1 };
}

// Autokorrelation der Scores mit Abstand `lag` Tagen innerhalb des letzten Jahres
function autocorr(S, o, yr, lag) {
  let num = 0, den = 0, n = 0;
  for (const [i, s] of yr.pts) {
    den += (s - yr.mean) ** 2;
    const j = i - lag;
    if (j >= 0 && S.score[j] !== null && j >= o - 363) { num += (s - yr.mean) * (S.score[j] - yr.mean); n++; }
  }
  return den && n > 30 ? { r: num / den, n } : { r: 0, n };
}
const significant = a => a.n ? Math.abs(a.r) > 2 / Math.sqrt(a.n) : false;

/* ---------- Faktor 1: Historische Shop-Muster (Wochentage, Wochenrhythmus, Normalniveau) */
function historicalFactor(S, o, base, yr, acf) {
  const byDay = Array.from({ length: 7 }, () => []);
  for (const [i, s] of yr.pts) byDay[wday(S.num(i))].push(s);
  const weekday = byDay.map(a => {
    if (a.length < 8) return { eff: 0, t: null, shrunk: 0, n: a.length };
    const eff = mean(a) - yr.mean, t = eff / (yr.sd / Math.sqrt(a.length));
    return { eff, t, shrunk: eff * shrinkF(t, WEEKDAY_CRIT), n: a.length };
  });
  // letzter bekannter Score am gleichen Wochentag wie t
  const lastSameWeekday = t => {
    const first = Math.ceil((t - S.num(o)) / 7);
    for (let k = first; k < first + 4; k++) {
      const j = S.idx(t - 7 * k);
      if (j >= 0 && j <= o && S.score[j] !== null) return S.score[j];
    }
    return null;
  };
  const useRhythm = significant(acf[7]) && acf[7].r > 0;
  const predict = t => {
    const wd = weekday[wday(t)].shrunk, expected = base + wd;
    if (!useRhythm) return expected;
    const same = lastSameWeekday(t);
    return same === null ? expected : expected + acf[7].r * (same - base - wd);
  };
  return { predict, weekday };
}

/* ---------- Faktor 2: Saisonale Muster (gleiche Zeit in den Vorjahren, relativ zum jeweiligen Jahresniveau) */
function seasonalFactor(S, o, base) {
  const seasonDev = t => {
    const devs = [];
    for (let k = 1; k <= 5; k++) {
      const c = S.idx(t - Math.round(365.25 * k));
      if (c - 3 < 0) break;
      const win = S.meanR(c - 3, c + 3, o), cnt = S.cntR(c - 3, c + 3, o), year = S.meanR(c - 182, c + 182, o);
      if (win !== null && year !== null && cnt >= 4) devs.push(win - year);
    }
    return shrinkStats(devs);
  };
  const predict = t => { const st = seasonDev(t); return st.n >= 2 ? base + st.shrunk : null; };
  return { predict, seasonDev };
}

/* ---------- Faktor 3: Fortnite-Events (nur Jahre, in denen das Event in den Daten nachweisbar ist) */
function eventsFactor(S, o, base, ctx) {
  const today = S.num(o), yNow = yearOf(today);
  const stats = {};
  for (const ev of FN_EVENTS) {
    const years = ctx.meta.eventYears[ev.key] || {};
    const wins = [];
    // echte Zeiträume der Vorjahre (so weit erkannt), sonst die übliche Zeit
    for (let y = yNow - 6; y <= yNow; y++) if ((years[y] || 0) >= EVENT_MIN_ITEMS) { const w = eventWindow(ev, ctx.meta, y, today); wins.push([w.a, w.b]); }
    stats[ev.key] = { ...windowEffect(S, o, wins), def: ev };
  }
  const seasonWins = ctx.meta.seasons.map(s => [dn(s.start), dn(s.start) + 6]);
  stats.saisonstart = { ...windowEffect(S, o, seasonWins), def: { key: 'saisonstart', label: 'Start einer neuen Saison' } };
  // Kooperations-Drops: Tage mit auffällig vielen neuen Kollaborations-Items (gilt nur für eingetragene Kooperationen)
  const cd = ctx.daily.collabDebut, collabWins = [];
  for (let i = Math.max(0, o - 5 * 365); i <= o; i++) {
    if (cd[i] >= 4 && !(i > 0 && cd[i - 1] >= 4)) collabWins.push([S.num(i), S.num(i) + 2]);
  }
  stats.kooperation = { ...windowEffect(S, o, collabWins), def: { key: 'kooperation', label: 'Große Kooperation' } };

  // Saisonstarts: letzter bekannter und geschätzter nächster (Median der letzten 6 Saisonlängen)
  const pastStarts = ctx.meta.seasons.map(s => dn(s.start)).filter(n => n <= today);
  const lastSeason = pastStarts.length ? pastStarts[pastStarts.length - 1] : null;
  const gaps = pastStarts.slice(1).map((n, i) => n - pastStarts[i]).filter(g => g >= 40 && g <= 140).slice(-6);
  let nextSeason = null, seasonEndKnown = false;
  // Offizielles Saisonende (Battle Pass) aus der Konfiguration: gilt, sobald die Saison begonnen hat und noch läuft
  const se = ctx.season;
  if (se && se.end && dn(se.end) > today && (!se.start || dn(se.start) <= today)) { nextSeason = dn(se.end); seasonEndKnown = true; }
  else if (lastSeason !== null && gaps.length >= 2) {
    const g = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)];
    nextSeason = lastSeason + g;
    while (nextSeason <= today) nextSeason += g;
  }

  const manual = (ctx.manualEvents || []).filter(e => e.start && e.end);
  const inSeasonStart = (t, s) => s !== null && t >= s && t <= s + 6;
  const active = t => {
    const keys = FN_EVENTS.filter(ev => eventActiveOn(ev, ctx.meta, t, today)).map(ev => ev.key);
    if (inSeasonStart(t, lastSeason) || inSeasonStart(t, nextSeason)) keys.push('saisonstart');
    for (const e of manual) {
      if (t >= dn(e.start) && t <= dn(e.end) && dn(e.start) <= today + H) keys.push(e.type === 'event' ? 'manuell_event' : 'kooperation');
    }
    return [...new Set(keys)];
  };
  // Eingetragene Events ohne eigene Historie bekommen den Schnitt der belegten wiederkehrenden Events
  const recurring = FN_EVENTS.map(e => stats[e.key].shrunk).filter(x => x);
  const effect = k => k === 'manuell_event' ? (mean(recurring) || 0) : (stats[k] ? stats[k].shrunk : 0);
  const predict = t => base + clamp(active(t).reduce((a, k) => a + effect(k), 0), -30, 30);
  return { predict, active, stats, lastSeason, nextSeason, seasonEndKnown };
}

/* ---------- Faktor 4: Aktuelle Shop-Entwicklung (die letzten 3 Tage, abklingend mit der gemessenen Trägheit) */
function currentFactor(S, o, base, m, acf) {
  const phi = clamp(acf[1].r, 0, 0.95), m3 = m(3) ?? base;
  const predict = t => base + Math.pow(phi, t - S.num(o)) * (m3 - base);
  return { predict, phi, m3 };
}

/* ---------- Faktor 5: Ferien und Feiertage */
function holidayFactor(S, o, base, ctx) {
  const stats = {};
  for (const f of ctx.hf.feats) stats[f.key] = { ...featureEffect(S, o, f.test), def: f };
  const active = t => ctx.hf.feats.filter(f => f.test(t) === true).map(f => f.key);
  const predict = t => base + clamp(active(t).reduce((a, k) => a + stats[k].shrunk, 0), -25, 25);
  return { predict, active, stats };
}

/* ---------- Faktor 6: Sonstige Trends (Steigung der letzten 90 Tage, gedämpft fortgeschrieben) */
function trendFactor(S, o, base) {
  const pts = [];
  for (let i = Math.max(0, o - 89); i <= o; i++) if (S.score[i] !== null) pts.push([i, S.score[i]]);
  let slope = 0;
  if (pts.length >= 30) {
    const mx = mean(pts.map(p => p[0])), my = mean(pts.map(p => p[1]));
    let sxy = 0, sxx = 0;
    for (const [x, y] of pts) { sxy += (x - mx) * (y - my); sxx += (x - mx) ** 2; }
    slope = sxx ? sxy / sxx : 0;
  }
  const predict = t => base + clamp(slope * (S.idx(t) - (o - 44.5)) * 0.5, -15, 15);
  return { predict, slope };
}

function buildModel(S, o, ctx) {
  const { m, base, naive } = baseLevels(S, o);
  const yr = lastYear(S, o);
  const acf = { 1: autocorr(S, o, yr, 1), 7: autocorr(S, o, yr, 7), 14: autocorr(S, o, yr, 14), 28: autocorr(S, o, yr, 28) };

  const hist = historicalFactor(S, o, base, yr, acf);
  const seas = seasonalFactor(S, o, base);
  const ev = eventsFactor(S, o, base, ctx);
  const cur = currentFactor(S, o, base, m, acf);
  const fer = holidayFactor(S, o, base, ctx);
  const trend = trendFactor(S, o, base);

  const predict = t => ({
    historisch: hist.predict(t), saisonal: seas.predict(t), events: ev.predict(t),
    aktuell: cur.predict(t), ferien: fer.predict(t), trends: trend.predict(t),
  });
  const stats = {
    base, naive, m7: m(7), m14: m(14), m30: m(30), m90: m(90), m365: m(365),
    weekday: hist.weekday, acf, events: ev.stats, nextSeason: ev.nextSeason, seasonEndKnown: ev.seasonEndKnown, lastSeason: ev.lastSeason,
    phi: cur.phi, m3: cur.m3, ferien: fer.stats, slope: trend.slope,
  };
  return { predict, evActive: ev.active, ferActive: fer.active, seasonDev: seas.seasonDev, stats };
}

module.exports = { buildModel };
