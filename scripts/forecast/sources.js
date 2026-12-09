// Datenquellen mit Zwischenspeicher:
//  - Shop-Historie aller Items: fortnite-api.com /v2/cosmetics/br?responseFlags=4
//  - Schulferien und Feiertage Deutschland: OpenHolidays API
//  - Feiertage USA und Großbritannien: Nager.Date
'use strict';
const fs = require('fs');
const { dn, ds } = require('./util');
const { normItem } = require('./daily');

const read = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
const write = (file, obj, pretty) => fs.writeFileSync(file, JSON.stringify(obj, null, pretty ? 1 : 0));

// JSON abrufen mit Zeitlimit und Wiederholungen (2 s, 4 s … Pause)
async function getJson(url, { timeout = 60000, retries = 2 } = {}) {
  let err;
  for (let k = 0; k <= retries; k++) {
    const ac = new AbortController(), timer = setTimeout(() => ac.abort(), timeout);
    try {
      const r = await fetch(url, { signal: ac.signal, headers: { Accept: 'application/json' } });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } catch (e) {
      err = e;
      if (k < retries) await new Promise(res => setTimeout(res, 2000 * (k + 1)));
    } finally {
      clearTimeout(timer);
    }
  }
  throw err;
}

/* ---------- Item-Historie */
async function loadItems(today) {
  // responseFlags=4 = Shop-Historie mitliefern (dieselbe Option wie in scripts/update.js für /v2/shop)
  const j = await getJson('https://fortnite-api.com/v2/cosmetics/br?responseFlags=4', { timeout: 180000, retries: 1 });
  const list = j && Array.isArray(j.data) ? j.data : null;
  if (!list || list.length < 1000) throw new Error('Unerwartete Antwort der Cosmetics-API');
  const items = list.map(c => normItem(c, today)).filter(Boolean);
  const withHist = items.filter(i => i.dates.length).length;
  if (withHist < 500) throw new Error(`Nur ${withHist} Items mit Shop-Historie, die API liefert sie offenbar nicht mehr`);
  return { items, count: list.length, withHist };
}

/* ---------- Ferien und Feiertage */
const STATES = 16;
const SOURCES = ['school', 'de', 'intl'];
// Name aus der OpenHolidays-Antwort, bevorzugt auf Deutsch
const nameOf = n => Array.isArray(n) ? ((n.find(x => x.language === 'DE') || n[0] || {}).text || '') : String(n || '');
// Bundesland aus einem Code wie "DE-BY" oder "DE-BY-AU"
const stateOf = s => String(s.code || '').split('-').slice(0, 2).join('-');

async function loadSchoolHolidays(y, rec, query) {
  const list = await getJson(`https://openholidaysapi.org/SchoolHolidays?countryIsoCode=DE&${query}`, { retries: 1 });
  if (!Array.isArray(list) || !list.length) return;
  const statesPerDay = {};
  for (const h of list) {
    if (!h.startDate || !h.endDate) continue;
    const states = h.nationwide ? Array.from({ length: STATES }, (_, i) => 'S' + i)
      : [...new Set((h.subdivisions || []).map(stateOf).filter(Boolean))];
    if (!states.length) continue;
    for (let n = dn(h.startDate); n <= dn(h.endDate); n++) {
      const d = ds(n);
      if (!d.startsWith(String(y))) continue;
      statesPerDay[d] = statesPerDay[d] || new Set();
      states.forEach(s => statesPerDay[d].add(s));
    }
    rec.schoolPeriods.push({ name: nameOf(h.name), start: h.startDate.slice(0, 10), end: h.endDate.slice(0, 10), states: states.length });
  }
  for (const [d, s] of Object.entries(statesPerDay)) rec.school[d] = Math.round(Math.min(1, s.size / STATES) * 100) / 100;
  rec.ok.school = true;
}

async function loadGermanHolidays(rec, query) {
  const list = await getJson(`https://openholidaysapi.org/PublicHolidays?countryIsoCode=DE&${query}`, { retries: 1 });
  if (!Array.isArray(list) || !list.length) return;
  for (const h of list) {
    if (!h.nationwide || !h.startDate) continue;
    for (let n = dn(h.startDate); n <= dn(h.endDate || h.startDate); n++) rec.dePublic[ds(n)] = nameOf(h.name);
  }
  rec.ok.de = true;
}

async function loadIntlHolidays(y, rec) {
  let ok = 0;
  for (const cc of ['US', 'GB']) {
    try {
      const list = await getJson(`https://date.nager.at/api/v3/PublicHolidays/${y}/${cc}`, { retries: 1 });
      if (!Array.isArray(list) || !list.length) continue;
      for (const h of list) if (h.global && h.date) (rec.intl[h.date] = rec.intl[h.date] || []).push(`${h.localName || h.name} (${cc})`);
      ok++;
    } catch (e) { console.warn(`Feiertage ${cc} ${y}: ${e.message}`); }
  }
  rec.ok.intl = ok === 2;
}

async function loadYear(y, today) {
  const rec = { fetched: today, ok: { school: false, de: false, intl: false }, school: {}, schoolPeriods: [], dePublic: {}, intl: {} };
  const query = `validFrom=${y}-01-01&validTo=${y}-12-31&languageIsoCode=DE`;
  try { await loadSchoolHolidays(y, rec, query); } catch (e) { console.warn(`Schulferien ${y}: ${e.message}`); }
  try { await loadGermanHolidays(rec, query); } catch (e) { console.warn(`Feiertage DE ${y}: ${e.message}`); }
  await loadIntlHolidays(y, rec);
  return rec;
}

// Fehlgeschlagene Quelle aus dem alten Cache-Eintrag übernehmen, statt Funktionierendes zu überschreiben
function keepWorking(rec, old) {
  for (const k of SOURCES) {
    if (rec.ok[k] || !old.ok[k]) continue;
    rec.ok[k] = true;
    if (k === 'school') { rec.school = old.school; rec.schoolPeriods = old.schoolPeriods; }
    if (k === 'de') rec.dePublic = old.dePublic;
    if (k === 'intl') rec.intl = old.intl;
  }
}

// Ferien und Feiertage der letzten Jahre bis nächstes Jahr. Vergangene Jahre werden nie neu geladen, das laufende und
// das nächste Jahr monatlich, unvollständige Jahre nach einer Woche erneut.
async function loadHolidays(file, firstYear, today) {
  const cache = read(file, { years: {} });
  const yNow = Number(today.slice(0, 4));
  const age = d => dn(today) - dn(d || '2000-01-01');
  let calls = 0;
  for (let y = Math.max(firstYear, yNow - 5); y <= yNow + 1; y++) {
    const old = cache.years[y];
    const complete = old && SOURCES.every(k => old.ok[k]);
    const stale = !old || (!complete && age(old.fetched) >= 7) || (y >= yNow && age(old.fetched) >= 30);
    if (!stale) continue;
    const rec = await loadYear(y, today); calls++;
    if (old) keepWorking(rec, old);
    cache.years[y] = rec;
  }
  if (calls) write(file, cache);

  // Alle Jahre zu einer Übersicht zusammenführen; nur Jahre mit funktionierender Quelle zählen
  const hol = { school: {}, schoolYears: [], dePublic: {}, dePublicYears: [], intlPublic: {}, intlYears: [], periods: [] };
  for (const [y, c] of Object.entries(cache.years)) {
    if (c.ok.school) { Object.assign(hol.school, c.school); hol.schoolYears.push(Number(y)); hol.periods.push(...c.schoolPeriods); }
    if (c.ok.de) { Object.assign(hol.dePublic, c.dePublic); hol.dePublicYears.push(Number(y)); }
    if (c.ok.intl) { Object.assign(hol.intlPublic, c.intl); hol.intlYears.push(Number(y)); }
  }
  return hol;
}

module.exports = { read, write, getJson, loadItems, loadHolidays };
