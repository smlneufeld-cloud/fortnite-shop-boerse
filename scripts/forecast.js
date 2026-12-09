// Shop Forecast Analyzer: holt die Daten, rechnet die Prognose (scripts/forecast-lib.js) und schreibt
//  data/forecast/latest.json    alles, was die Seite forecast.html anzeigt
//  data/forecast/daily.json     Tageswerte aller bisherigen Shops (Cache, falls die API einmal ausfällt)
//  data/forecast/holidays.json  Ferien und Feiertage (Cache, vergangene Jahre werden nie neu geladen)
//  data/forecast/log.json       eine Zeile pro Tag mit der damaligen Prognose (für den späteren Echt-Vergleich)
// Läuft im Workflow nach scripts/update.js. Ein zweiter Lauf am selben Tag macht nichts (keine unnötigen API-Aufrufe),
// außer mit --force.
'use strict';
const fs = require('fs');
const L = require('./forecast-lib');
const { dn, ds, r1, mean, sdev, band, FACTORS, SEGMENTS, H } = L;

const DIR = 'data/forecast';
const F = { cfg: DIR + '/config.json', latest: DIR + '/latest.json', daily: DIR + '/daily.json', hol: DIR + '/holidays.json', log: DIR + '/log.json' };
const TODAY = new Date().toISOString().slice(0, 10);
const FORCE = process.argv.includes('--force');
const read = (f, fb) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fb; } };
const write = (f, o, pretty) => fs.writeFileSync(f, JSON.stringify(o, null, pretty ? 1 : 0));

async function getJson(url, { timeout = 60000, retries = 2, headers = {} } = {}) {
  let err;
  for (let k = 0; k <= retries; k++) {
    try {
      const ac = new AbortController(), tm = setTimeout(() => ac.abort(), timeout);
      try {
        const r = await fetch(url, { signal: ac.signal, headers: { 'Accept': 'application/json', ...headers } });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return await r.json();
      } finally { clearTimeout(tm); }
    } catch (e) { err = e; if (k < retries) await new Promise(res => setTimeout(res, 2000 * (k + 1))); }
  }
  throw err;
}

/* ---------- Item-Historie (fortnite-api.com) */
async function loadItems() {
  // responseFlags=4 = Shop-Historie mitliefern (dieselbe Option wie in scripts/update.js für /v2/shop)
  const j = await getJson('https://fortnite-api.com/v2/cosmetics/br?responseFlags=4', { timeout: 180000, retries: 1 });
  const list = j && Array.isArray(j.data) ? j.data : null;
  if (!list || list.length < 1000) throw new Error('Unerwartete Antwort der Cosmetics-API');
  const items = list.map(c => L.normItem(c, TODAY)).filter(Boolean);
  const withHist = items.filter(i => i.dates.length).length;
  if (withHist < 500) throw new Error(`Nur ${withHist} Items mit Shop-Historie, die API liefert sie offenbar nicht mehr`);
  return { items, count: list.length, withHist };
}

/* ---------- Ferien und Feiertage */
const STATES = 16;
const txt = n => Array.isArray(n) ? ((n.find(x => x.language === 'DE') || n[0] || {}).text || '') : String(n || '');
async function loadYear(y) {
  const rec = { fetched: TODAY, ok: { school: false, de: false, intl: false }, school: {}, schoolPeriods: [], dePublic: {}, intl: {} };
  const q = `validFrom=${y}-01-01&validTo=${y}-12-31&languageIsoCode=DE`;
  try {
    const a = await getJson(`https://openholidaysapi.org/SchoolHolidays?countryIsoCode=DE&${q}`, { retries: 1 });
    if (Array.isArray(a) && a.length) {
      const per = {};
      for (const h of a) {
        if (!h.startDate || !h.endDate) continue;
        const states = h.nationwide ? Array.from({ length: STATES }, (_, i) => 'S' + i)
          : [...new Set((h.subdivisions || []).map(s => String(s.code || '').split('-').slice(0, 2).join('-')).filter(Boolean))];
        if (!states.length) continue;
        for (let n = dn(h.startDate); n <= dn(h.endDate); n++) { const d = ds(n); if (!d.startsWith(String(y))) continue; (per[d] = per[d] || new Set()); states.forEach(s => per[d].add(s)); }
        rec.schoolPeriods.push({ name: txt(h.name), start: h.startDate.slice(0, 10), end: h.endDate.slice(0, 10), states: states.length });
      }
      for (const [d, s] of Object.entries(per)) rec.school[d] = Math.round(Math.min(1, s.size / STATES) * 100) / 100;
      rec.ok.school = true;
    }
  } catch (e) { console.warn(`Schulferien ${y}: ${e.message}`); }
  try {
    const a = await getJson(`https://openholidaysapi.org/PublicHolidays?countryIsoCode=DE&${q}`, { retries: 1 });
    if (Array.isArray(a) && a.length) {
      for (const h of a) if (h.nationwide && h.startDate) for (let n = dn(h.startDate); n <= dn(h.endDate || h.startDate); n++) rec.dePublic[ds(n)] = txt(h.name);
      rec.ok.de = true;
    }
  } catch (e) { console.warn(`Feiertage DE ${y}: ${e.message}`); }
  let intlOk = 0;
  for (const cc of ['US', 'GB']) {
    try {
      const a = await getJson(`https://date.nager.at/api/v3/PublicHolidays/${y}/${cc}`, { retries: 1 });
      if (Array.isArray(a) && a.length) {
        for (const h of a) if (h.global && h.date) (rec.intl[h.date] = rec.intl[h.date] || []).push(`${h.localName || h.name} (${cc})`);
        intlOk++;
      }
    } catch (e) { console.warn(`Feiertage ${cc} ${y}: ${e.message}`); }
  }
  rec.ok.intl = intlOk === 2;
  return rec;
}
async function loadHolidays(firstYear) {
  const cache = read(F.hol, { years: {} });
  const yNow = Number(TODAY.slice(0, 4));
  const age = d => (dn(TODAY) - dn(d || '2000-01-01'));
  let calls = 0;
  for (let y = Math.max(firstYear, yNow - 5); y <= yNow + 1; y++) {
    const c = cache.years[y];
    const complete = c && c.ok.school && c.ok.de && c.ok.intl;
    const stale = !c || (!complete && age(c.fetched) >= 7) || (y >= yNow && age(c.fetched) >= 30);
    if (!stale) continue;
    const rec = await loadYear(y); calls++;
    // Nichts Funktionierendes durch einen Fehlschlag ersetzen
    if (c) for (const k of ['school', 'de', 'intl']) if (!rec.ok[k] && c.ok[k]) {
      rec.ok[k] = true;
      if (k === 'school') { rec.school = c.school; rec.schoolPeriods = c.schoolPeriods; }
      if (k === 'de') rec.dePublic = c.dePublic;
      if (k === 'intl') rec.intl = c.intl;
    }
    cache.years[y] = rec;
  }
  if (calls) write(F.hol, cache);
  const hol = { school: {}, schoolYears: [], dePublic: {}, dePublicYears: [], intlPublic: {}, intlYears: [], periods: [] };
  for (const [y, c] of Object.entries(cache.years)) {
    if (c.ok.school) { Object.assign(hol.school, c.school); hol.schoolYears.push(Number(y)); hol.periods.push(...c.schoolPeriods); }
    if (c.ok.de) { Object.assign(hol.dePublic, c.dePublic); hol.dePublicYears.push(Number(y)); }
    if (c.ok.intl) { Object.assign(hol.intlPublic, c.intl); hol.intlYears.push(Number(y)); }
  }
  return hol;
}

/* ---------- Texte */
const dmy = d => { const [y, m, t] = d.split('-'); return `${t}.${m}.${y}`; };
const dm = d => { const [, m, t] = d.split('-'); return `${t}.${m}.`; };
const sgn = x => { const v = Math.round(x); return (v >= 0 ? '+' : '−') + Math.abs(v); };
const WD = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
const MON = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
function relation(st) {
  if (!st || st.n < 2 || st.t === null) return { key: 'daten', text: st && st.n === 1 ? 'nur 1 Vergleichsjahr, kein Nachweis möglich' : 'zu wenig Vergleichsdaten' };
  const a = Math.abs(st.t);
  if (a >= st.crit) return { key: st.effect >= 0 ? 'plus' : 'minus', text: `Zusammenhang belegt: im Schnitt ${sgn(st.effect)} Punkte (${st.n} Vergleiche)` };
  if (a > 1) return { key: 'schwach', text: `schwacher Hinweis: ${sgn(st.effect)} Punkte, nicht sicher (${st.n} Vergleiche)` };
  return { key: 'kein', text: `kein Zusammenhang nachweisbar (${sgn(st.effect || 0)} Punkte, ${st.n} Vergleiche)` };
}

/* ---------- Hauptlauf */
(async () => {
  fs.mkdirSync(DIR, { recursive: true });
  const cfg = { weights: L.DEFAULT_WEIGHTS, optimize: true, hitTolerance: null, events: [], ...read(F.cfg, {}) };
  const prev = read(F.latest, null);
  if (!FORCE && prev && prev.dataDate === TODAY) { console.log('Prognose für heute existiert schon, nichts zu tun.'); return; }

  const shop = read('data/shop.json', {});
  const sections = [...new Set((shop.offers || []).map(o => o.section).filter(Boolean))];
  let daily = null, meta = null, source = {};
  try {
    const { items, count, withHist } = await loadItems();
    daily = L.buildDaily(items, TODAY);
    meta = L.deriveMeta(items, TODAY, sections);
    source = { api: 'fortnite-api.com /v2/cosmetics/br (shopHistory)', items: count, itemsWithHistory: withHist, fresh: true };
    write(F.daily, { v: 1, generated: TODAY, ...daily, meta });
  } catch (e) {
    console.warn('Item-Historie nicht abrufbar: ' + e.message + '. Nutze den gespeicherten Stand.');
    const c = read(F.daily, null);
    if (!c || !Array.isArray(c.raw)) {
      if (!prev) write(F.latest, { status: 'error', generated: new Date().toISOString(), message: 'Noch keine Item-Historie verfügbar: ' + e.message }, true);
      process.exitCode = 0; return;
    }
    daily = c; meta = c.meta; source = { api: 'gespeicherter Stand vom ' + dmy(c.generated), fresh: false, error: e.message };
    meta.sectionHits = {}; for (const ev of L.FN_EVENTS) meta.sectionHits[ev.key] = sections.filter(s => ev.kw.test(s));
  }

  daily.score = L.scoreSeries(daily.raw);
  const S = L.makeSeries(daily);
  let o = S.L - 1; while (o >= 0 && S.score[o] === null) o--;
  if (o < 0) throw new Error('Keine bewertbaren Tage');
  const dataDate = ds(S.num(o));
  const firstScored = S.score.findIndex(x => x !== null);
  const hol = await loadHolidays(Number(ds(S.num(firstScored)).slice(0, 4)));
  const hf = L.holidayFeatures(hol);
  const manualEvents = (Array.isArray(cfg.events) ? cfg.events : []).filter(e => e && /^\d{4}-\d\d-\d\d$/.test(e.start || '') && /^\d{4}-\d\d-\d\d$/.test(e.end || '') && e.end >= e.start);
  const ctx = { meta, hf, daily, manualEvents };

  const bt = L.backtest(S, ctx, cfg);
  const wAct = bt && !bt.insufficient ? bt.weights.active : L.normW(cfg.weights);
  const mod = L.buildModel(S, o, ctx);
  const days = [];
  for (let h = 1; h <= H; h++) {
    const t = S.num(o) + h, p = mod.predict(t), s = L.combine(p, wAct);
    const e = bt && bt.day ? bt.day[h - 1] : null;
    days.push({ date: ds(t), score: r1(s), lo: e && e.hi !== null ? r1(L.clamp(s - e.hi, 0, 100)) : null, hi: e && e.lo !== null ? r1(L.clamp(s - e.lo, 0, 100)) : null,
      factors: Object.fromEntries(FACTORS.map(f => [f.key, r1(p[f.key])])), events: mod.evActive(t), ferien: mod.ferActive(t) });
  }
  const scores = days.map(d => d.score);
  const total = L.wMean(scores);

  // Prognosesicherheit = Trefferquote im Backtesting x Datenqualität x Stichprobengröße
  const last365 = S.cntR(o - 364, o, o);
  const quality = Math.min(1, last365 / 365) * Math.min(1, S.cntR(0, o, o) / 1095);
  const nEval = bt && !bt.insufficient ? bt.nEval : 0;
  const sizeF = nEval / (nEval + 10);
  const conf = bt && !bt.insufficient && bt.hitRate !== null ? bt.hitRate * quality * sizeF : 0;
  const segments = SEGMENTS.map((sg, k) => {
    const s = L.segMean(scores, sg), b = bt && !bt.insufficient ? bt.seg[k] : null;
    return { label: sg.label, from: days[sg.from - 1].date, to: days[sg.to - 1].date, score: r1(s), band: band(s),
      lo: b && b.hi !== null ? r1(L.clamp(s - b.hi, 0, 100)) : null, hi: b && b.lo !== null ? r1(L.clamp(s - b.lo, 0, 100)) : null,
      confidence: b && b.hit !== null ? Math.round(b.hit * quality * sizeF * 100) : 0, mae: b ? b.mae : null };
  });

  // Faktor-Analyse
  const st = mod.stats;
  const fac = FACTORS.map(f => {
    const v = L.wMean(days.map(d => d.factors[f.key]));
    return { key: f.key, label: f.label, score: r1(v), weight: Math.round(wAct[f.key] * 1000) / 10,
      defaultWeight: Math.round(L.normW(cfg.weights)[f.key] * 1000) / 10,
      optimizedWeight: bt && !bt.insufficient ? Math.round(bt.weights.optimized[f.key] * 1000) / 10 : null,
      impact: v === null ? null : r1(wAct[f.key] * (v - st.base)), backtest: bt && bt.perFactor ? bt.perFactor[f.key] : null };
  });
  const det = {};
  const phaseDiff = st.m14 !== null && st.m90 !== null ? st.m14 - st.m90 : 0;
  const sd365 = sdev(S.score.slice(Math.max(0, o - 364), o + 1).filter(x => x !== null)) || 25;
  const phaseT = phaseDiff / (sd365 / Math.sqrt(14));
  const phase = phaseT >= 1.5 ? 'gut' : phaseT <= -1.5 ? 'schlecht' : phaseT >= 0.75 ? 'eher gut' : phaseT <= -0.75 ? 'eher schlecht' : 'normal';
  const wdSig = st.weekday.map((w, i) => ({ day: WD[i], eff: r1(w.eff), t: r1(w.t), used: r1(w.shrunk) }));
  const strongWd = wdSig.filter(w => w.t !== null && Math.abs(w.t) >= 2.7).sort((a, b) => Math.abs(b.eff) - Math.abs(a.eff));
  det.historisch = `Normalniveau (60 und 180 Tage): ${Math.round(st.base)}. ` + (strongWd.length
    ? `Wiederkehrendes Wochenmuster: ${strongWd.slice(0, 2).map(w => `${w.day} ${sgn(w.eff)}`).join(', ')} Punkte. `
    : 'Kein belastbares Wochentagsmuster. ')
    + (Math.abs(st.acf[7].r) > 2 / Math.sqrt(st.acf[7].n || 1) ? `Wochenrhythmus messbar (Korrelation ${st.acf[7].r.toFixed(2).replace('.', ',')}).` : 'Kein messbarer Wochenrhythmus.');
  const mid = mod.seasonDev(S.num(o) + 7);
  det.saisonal = mid.n >= 2 ? `Gleiche Zeit in ${mid.n} Vorjahren: im Schnitt ${sgn(mid.effect)} Punkte gegenüber dem Jahresniveau, ${relation(mid).text.split(':')[0].toLowerCase()}.`
    : 'Zu wenige Vorjahre mit Daten für diesen Zeitraum.';
  if (mid.n >= 2) det.saisonal = `Gleiche Zeit in ${mid.n} Vorjahren: im Schnitt ${sgn(mid.effect)} Punkte gegenüber dem Jahresniveau (${relation(mid).key === 'plus' || relation(mid).key === 'minus' ? 'belegt' : relation(mid).key === 'schwach' ? 'schwacher Hinweis' : 'nicht belastbar, zählt kaum'}).`;
  const actEv = [...new Set(days.flatMap(d => d.events))];
  const evName = k => k === 'manuell_event' ? 'eingetragenes Event' : (st.events[k] ? st.events[k].def.label : k);
  det.events = actEv.length ? actEv.map(k => `${evName(k)}: ${k === 'manuell_event' ? 'Effekt wie andere Events' : relation(st.events[k]).text}`).join('. ') + '.'
    : 'Im Prognosezeitraum liegt kein bekanntes Fortnite-Event.';
  det.aktuell = `Letzte 3 Tage: ${Math.round(st.m3)}, letzte 7 Tage: ${Math.round(st.m7 ?? st.m3)}. Der Einfluss klingt mit einer gemessenen Trägheit von ${st.phi.toFixed(2).replace('.', ',')} pro Tag ab.`;
  const actFer = [...new Set(days.flatMap(d => d.ferien))];
  det.ferien = actFer.length ? actFer.map(k => `${st.ferien[k].def.label}: ${relation(st.ferien[k]).text}`).join('. ') + '.'
    : 'Keine Ferien oder Feiertage im Prognosezeitraum.';
  det.trends = `Steigung der letzten 90 Tage: ${sgn(st.slope * 30)} Punkte pro Monat (wird gedämpft fortgeschrieben).`;
  fac.forEach(f => { f.detail = det[f.key]; });

  // Analyse der Zeitfenster 7 / 14 / 30 / 90 Tage
  const win = k => { const v = S.score.slice(Math.max(0, o - k + 1), o + 1).filter(x => x !== null); return { days: k, mean: r1(mean(v)), top: v.length ? Math.round(v.filter(x => x >= 80).length / v.length * 100) : null, weak: v.length ? Math.round(v.filter(x => x < 20).length / v.length * 100) : null, n: v.length }; };
  const windows = [7, 14, 30, 90, 365].map(win);
  // Monatsprofil über alle Jahre (Abweichung vom jeweiligen Jahresniveau)
  const months = Array.from({ length: 12 }, () => []);
  for (let i = 0; i <= o; i++) { const s = S.score[i]; if (s === null) continue; const y = S.meanR(i - 182, i + 182, o); if (y === null) continue; months[Number(ds(S.num(i)).slice(5, 7)) - 1].push(s - y); }
  const monthProfile = months.map((a, k) => ({ month: MON[k], dev: r1(mean(a)), n: a.length }));
  // Wie oft kommen Top-Shops (Score >= 80)? Mittlerer Abstand im letzten Jahr
  const tops = []; for (let i = Math.max(0, o - 364); i <= o; i++) if (S.score[i] !== null && S.score[i] >= 80) tops.push(i);
  const topGap = tops.length > 1 ? r1((tops[tops.length - 1] - tops[0]) / (tops.length - 1)) : null;

  // Heutiger Shop und sein Einfluss: dieselbe Prognose, wenn heute ein durchschnittlicher Tag gewesen wäre
  const todayScore = S.score[o];
  const alt = { ...daily, score: S.score.slice() }; alt.score[o] = st.base;
  const S2 = L.makeSeries(alt), mod2 = L.buildModel(S2, o, ctx);
  const total2 = L.wMean(Array.from({ length: H }, (_, h) => L.combine(mod2.predict(S.num(o) + h + 1), wAct)));
  // Chance, dass in 14 Tagen ein besserer Tag kommt (aus dem letzten Jahr gemessen)
  let better = 0, nb = 0;
  for (let i = Math.max(0, o - 364); i + H <= o; i++) { const v = S.score.slice(i + 1, i + H + 1).filter(x => x !== null); if (v.length < 10) continue; nb++; if (Math.max(...v) > todayScore) better++; }

  // Event-Kalender: die nächsten 30 Tage
  const t0 = S.num(o) + 1, tEnd = t0 + 29, fcEnd = t0 + H - 1;
  const cal = [];
  const push = (e) => { if (e.end >= ds(t0) && e.start <= ds(tEnd)) cal.push({ ...e, inForecast: e.start <= ds(fcEnd) }); };
  const yNow = Number(ds(t0).slice(0, 4));
  for (const ev of L.FN_EVENTS) for (const y of [yNow - 1, yNow]) {
    const [a, b] = ev.win(y), stv = st.events[ev.key];
    const running = S.num(o) >= a && S.num(o) <= b;
    const proof = (meta.recent[ev.key] || 0) >= 3 || (meta.sectionHits[ev.key] || []).length > 0;
    const yrs = Object.entries(meta.eventYears[ev.key] || {}).filter(([, n]) => n >= 3).map(([yy]) => Number(yy)).filter(yy => yy < y);
    const hint = (meta.sectionHits[ev.key] || []).length ? `Shop-Abschnitte heute: ${meta.sectionHits[ev.key].slice(0, 3).join(', ')}` : `${meta.recent[ev.key]} passende neue Items in den letzten 3 Wochen`;
    push({ kind: 'fortnite', key: ev.key, name: ev.label, start: ds(a), end: ds(b), status: running && proof ? 'bestätigt' : 'vermutet',
      why: running && proof ? hint
        : `übliche Zeit, in den Vorjahren ${yrs.length ? 'nachweisbar ' + yrs.slice(-4).join(', ') : 'nicht nachweisbar'}` + (proof ? `. Erste Hinweise: ${hint}` : ''),
      effect: stv.effect, t: stv.t, n: stv.n, relation: relation(stv) });
  }
  if (st.nextSeason !== null) push({ kind: 'fortnite', key: 'saisonstart', name: 'Neue Saison (geschätzt)', start: ds(st.nextSeason), end: ds(st.nextSeason + 6), status: 'vermutet',
    why: 'aus den bisherigen Saisonlängen geschätzt', effect: st.events.saisonstart.effect, t: st.events.saisonstart.t, n: st.events.saisonstart.n, relation: relation(st.events.saisonstart) });
  for (const e of manualEvents) push({ kind: 'fortnite', key: e.type === 'event' ? 'manuell_event' : 'kooperation', name: e.name || 'Eingetragenes Event', start: e.start, end: e.end, status: 'bestätigt',
    why: e.source ? 'Quelle: ' + e.source : 'von Hand eingetragen', ...(e.type === 'event' ? { relation: { key: 'kein', text: 'Effekt wie der Schnitt der wiederkehrenden Events' } }
      : { effect: st.events.kooperation.effect, t: st.events.kooperation.t, n: st.events.kooperation.n, relation: relation(st.events.kooperation) }) });
  for (const def of L.FIXED_HOLIDAYS) for (const y of [yNow - 1, yNow]) { const [a, b] = def.win(y); const s = st.ferien[def.key];
    push({ kind: 'feiertag', key: def.key, name: def.label, start: ds(a), end: ds(b), status: 'bestätigt', why: 'fester Termin', effect: s.effect, t: s.t, n: s.n, relation: relation(s) }); }
  const deP = Object.entries(hol.dePublic).filter(([d]) => d >= ds(t0) && d <= ds(tEnd));
  for (const [d, n] of deP) push({ kind: 'feiertag', key: 'feiertag_de', name: n + ' (DE)', start: d, end: d, status: 'bestätigt', why: 'OpenHolidays API', ...pick(st.ferien.feiertag_de) });
  const intl = Object.entries(hol.intlPublic).filter(([d]) => d >= ds(t0) && d <= ds(tEnd));
  for (const [d, n] of intl) push({ kind: 'feiertag', key: 'feiertag_int', name: n.join(', '), start: d, end: d, status: 'bestätigt', why: 'Nager.Date API', ...pick(st.ferien.feiertag_int) });
  const per = new Map();
  for (const p of hol.periods) { if (p.end < ds(t0) || p.start > ds(tEnd)) continue; const k = p.name || 'Schulferien'; const g = per.get(k) || { start: p.start, end: p.end, n: 0 }; g.start = g.start < p.start ? g.start : p.start; g.end = g.end > p.end ? g.end : p.end; g.n += p.states; per.set(k, g); }
  for (const [n, g] of per) { const k = Number(g.start.slice(5, 7)) >= 6 && Number(g.start.slice(5, 7)) <= 9 ? 'sommerferien' : 'schulferien';
    push({ kind: 'ferien', key: k, name: n, start: g.start, end: g.end, status: 'bestätigt', why: `${Math.min(16, g.n)} von 16 Bundesländern (OpenHolidays API)`, ...pick(st.ferien[k]) }); }
  cal.sort((a, b) => a.start.localeCompare(b.start) || a.name.localeCompare(b.name));
  function pick(s) { return { effect: s.effect, t: s.t, n: s.n, relation: relation(s) }; }

  // Analyzer Verdict
  const v = [];
  const lbl = band(total);
  v.push(`Für ${dmy(days[0].date)} bis ${dmy(days[H - 1].date)} erwartet der Analyzer ${Math.round(total)} von 100 Punkten (${lbl}). 50 entspricht einem typischen Shop-Tag des letzten Jahres.`);
  v.push(phase === 'gut' ? `Gerade läuft eine gute Phase: Die letzten 14 Tage lagen bei ${Math.round(st.m14)} Punkten, deutlich über dem 90-Tage-Schnitt von ${Math.round(st.m90)}.`
    : phase === 'schlecht' ? `Gerade läuft eine schwache Phase: Die letzten 14 Tage lagen bei ${Math.round(st.m14)} Punkten, deutlich unter dem 90-Tage-Schnitt von ${Math.round(st.m90)}.`
    : phase === 'eher gut' ? `Die letzten 14 Tage (${Math.round(st.m14)}) liegen etwas über dem 90-Tage-Schnitt (${Math.round(st.m90)}), eine leicht gute Phase.`
    : phase === 'eher schlecht' ? `Die letzten 14 Tage (${Math.round(st.m14)}) liegen etwas unter dem 90-Tage-Schnitt (${Math.round(st.m90)}), eine leicht schwache Phase.`
    : `Die letzten 14 Tage (${Math.round(st.m14 ?? st.base)}) liegen im normalen Bereich des 90-Tage-Schnitts (${Math.round(st.m90 ?? st.base)}).`);
  const ranked = fac.filter(f => f.impact !== null).sort((a, b) => Math.abs(b.impact) - Math.abs(a.impact));
  const up = ranked.filter(f => f.impact >= 0.5), down = ranked.filter(f => f.impact <= -0.5);
  if (up.length) v.push(`Nach oben ziehen vor allem: ${up.slice(0, 2).map(f => `${f.label} (${sgn(f.impact)})`).join(', ')}.`);
  if (down.length) v.push(`Nach unten ziehen: ${down.slice(0, 2).map(f => `${f.label} (${sgn(f.impact)})`).join(', ')}.`);
  if (!up.length && !down.length) v.push('Kein Faktor weicht deutlich vom Normalniveau ab.');
  const evProven = cal.filter(c => c.inForecast && c.relation && (c.relation.key === 'plus' || c.relation.key === 'minus'));
  const evNone = cal.filter(c => c.inForecast && c.relation && c.relation.key === 'kein');
  if (evProven.length) v.push(`Belegte Einflüsse im Zeitraum: ${evProven.slice(0, 3).map(c => `${c.name} (${sgn(c.effect)})`).join(', ')}.`);
  if (evNone.length) v.push(`Ohne nachweisbaren Einfluss in den Vorjahren und deshalb neutral bewertet: ${evNone.slice(0, 3).map(c => c.name).join(', ')}.`);
  v.push(`Der heutige Shop hat ${Math.round(todayScore)} Punkte und verschiebt die Prognose um ${sgn(total - total2)} Punkte.`);
  if (bt && !bt.insufficient) v.push(`Im Backtesting (${bt.nEval} Prognosen von ${dmy(bt.from)} bis ${dmy(bt.to)}) lag der 14-Tage-Wert im Schnitt ${String(bt.mae).replace('.', ',')} Punkte daneben, eine einfache Fortschreibung des 90-Tage-Schnitts ${String(bt.maeNaive).replace('.', ',')} Punkte.`);
  else v.push('Für ein Backtesting reicht die Historie noch nicht, die Prognosesicherheit ist deshalb 0 %.');

  // Echt-Vergleich früherer Prognosen aus dem Log
  const log = read(F.log, []).filter(x => x.d !== dataDate);
  const live = [];
  for (const x of log) { const i = S.idx(dn(x.d)); if (i + H > o) continue; const a = L.wMean(S.score.slice(i + 1, i + H + 1)); if (a !== null && x.s !== null) live.push(Math.abs(x.s - a)); }
  const out = {
    status: 'ok', version: 1, generated: new Date().toISOString(), dataDate, source,
    score: Math.round(total), band: lbl, confidence: Math.round(conf * 100),
    confidenceParts: { hitRate: bt && bt.hitRate !== null ? Math.round(bt.hitRate * 100) : null, quality: Math.round(quality * 100), sample: Math.round(sizeF * 100), n: nEval, tol: bt && !bt.insufficient ? bt.tol : null, maeSkill: bt && !bt.insufficient && bt.maeNaive ? Math.round((1 - bt.mae / bt.maeNaive) * 100) : null },
    period: { from: days[0].date, to: days[H - 1].date },
    segments, days, factors: fac,
    analysis: { windows, phase, phaseDiff: r1(phaseDiff), base: r1(st.base), weekday: wdSig, acf: Object.fromEntries(Object.entries(st.acf).map(([k, a]) => [k, r1(a.r * 100) / 100])), monthProfile, topGap, topCount365: tops.length },
    today: { date: dataDate, score: todayScore, raw: daily.raw[o], inShop: daily.inShop[o], debuts: daily.debuts[o], longBack: daily.longBack[o], collab: daily.collab[o], impact: r1(total - total2), pBetter: nb ? Math.round(better / nb * 100) : null },
    calendar: cal, verdict: v,
    backtest: bt ? { ...bt, day: undefined } : null,
    live: { n: live.length, mae: r1(mean(live)) },
    history: Array.from({ length: Math.min(120, o + 1) }, (_, k) => { const i = o - Math.min(120, o + 1) + 1 + k; return [ds(S.num(i)), S.score[i]]; }),
    method: { topK: L.TOP_K, horizonWeights: L.HW.map(x => Math.round(x * 100) / 100), scoredSince: ds(S.num(firstScored)), daysWithData: S.cntR(0, o, o) },
  };
  write(F.latest, out, true);
  log.push({ d: dataDate, s: r1(total), c: out.confidence, seg: segments.map(s => s.score), t: todayScore });
  log.sort((a, b) => a.d.localeCompare(b.d));
  write(F.log, log.slice(-400));
  console.log(`Forecast ${dataDate}: ${out.score}/100 ${lbl}, Sicherheit ${out.confidence} %, Backtesting ${bt ? (bt.insufficient ? 'zu wenig Daten' : `${bt.nEval} Prognosen, MAE ${bt.mae} (naiv ${bt.maeNaive})`) : '–'}`);
  console.log('Gewichte aktiv:', Object.entries(wAct).map(([k, x]) => k + ' ' + Math.round(x * 100) + '%').join(', '), bt && bt.weights ? `(optimiert: ${bt.weights.usedOptimized ? 'ja' : 'nein'})` : '');
})().catch(e => { console.error('Forecast-Fehler: ' + (e.stack || e.message)); process.exitCode = 1; });
