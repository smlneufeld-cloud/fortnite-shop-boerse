// Shop Forecast Analyzer: Rechenkern (ohne Netzwerk, ohne Dateizugriffe).
//
// Idee in Kurzform
//  1. Aus der Shop-Historie aller Items (Feld shopHistory der Fortnite-API) wird für jeden vergangenen Tag
//     rekonstruiert, welche Items an diesem Tag NEU in den Shop kamen (Erstauftritt oder Rückkehr nach einer Pause).
//  2. Daraus entsteht ein Tageswert (Rohwert): Summe der 12 wertvollsten Neuzugänge. Wertvoll = Skin statt
//     Spray, lange Pause oder Erstauftritt, Kollaboration / Icon-Serie.
//  3. Der Tages-Score (0-100) ist der Rang dieses Rohwerts unter den 365 Tagen DAVOR (Perzentil). 50 = ein
//     typischer Tag, 80+ = einer der besten 20 % des letzten Jahres. Es fließt nur ein, was am Tag selbst schon
//     bekannt war, deshalb gibt es hier kein Daten-Leakage.
//  4. Sechs Faktoren sagen jeweils den Tages-Score der nächsten 14 Tage voraus. Jeder Faktor sieht nur Daten bis
//     zum Prognosetag (Origin). Die gewichtete Mischung ist die Prognose.
//  5. Backtesting: Für viele vergangene Origins wird genau so prognostiziert und mit den echten Scores verglichen.
//     Daraus kommen Fehlermaße, die optimierten Gewichte und die Prognosesicherheit.
'use strict';

const DAY = 864e5;
const dn = s => Math.round(Date.parse(String(s).slice(0, 10) + 'T00:00:00Z') / DAY);   // Datum -> Tagnummer
const ds = n => new Date(n * DAY).toISOString().slice(0, 10);                             // Tagnummer -> Datum
const wday = n => (n + 4) % 7;                                                              // 0 = Sonntag
const mean = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
const sdev = a => { if (a.length < 2) return null; const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const r1 = x => x === null || x === undefined || !isFinite(x) ? null : Math.round(x * 10) / 10;

const FACTORS = [
  { key: 'historisch', label: 'Historische Shop-Muster' },
  { key: 'saisonal', label: 'Saisonale Muster' },
  { key: 'events', label: 'Fortnite-Events' },
  { key: 'aktuell', label: 'Aktuelle Shop-Entwicklung' },
  { key: 'ferien', label: 'Ferien und Feiertage' },
  { key: 'trends', label: 'Sonstige Trends' },
];
const DEFAULT_WEIGHTS = { historisch: 30, saisonal: 20, events: 20, aktuell: 15, ferien: 10, trends: 5 };

const SEGMENTS = [
  { label: 'Tag 1–3', from: 1, to: 3 }, { label: 'Tag 4–6', from: 4, to: 6 }, { label: 'Tag 7–9', from: 7, to: 9 },
  { label: 'Tag 10–12', from: 10, to: 12 }, { label: 'Tag 13–14', from: 13, to: 14 },
];
const H = 14;
// Gewicht pro Prognosetag im 14-Tage-Gesamtwert: nähere Tage zählen mehr, weil sie sicherer sind.
const HW = Array.from({ length: H }, (_, i) => Math.pow(0.93, i));

const BANDS = [[80, 'EXCELLENT'], [60, 'GUT'], [40, 'MITTEL'], [20, 'EHER SCHLECHT'], [0, 'SCHLECHT']];
const band = s => s === null ? null : BANDS.find(b => s >= b[0])[1];

/* ---------------------------------------------------------------- Items -> Tageswerte */

// gleiche Erkennung wie scripts/update.js
const COLLAB = /icon|marvel|\bdc\b|star wars|gaming legends|lego/i;
const TYPE_W = { outfit: 1, emote: 0.5, pickaxe: 0.45, glider: 0.45, shoe: 0.4, shoes: 0.4, sidekick: 0.5, backpack: 0.35,
  pet: 0.3, petcarrier: 0.3, music: 0.25, wrap: 0.2, contrail: 0.2, toy: 0.15, loadingscreen: 0.1, spray: 0.1, emoji: 0.1, banner: 0.05 };
const TOP_K = 12;
const novelty = pause => pause === null ? 1 : pause < 14 ? 0.1 : 0.3 + 0.7 * Math.min(1, Math.log(pause / 14) / Math.log(365 / 14));

// API-Objekt (fortnite-api.com /v2/cosmetics/br) auf das Nötige reduzieren und prüfen
function normItem(c, today) {
  if (!c || typeof c !== 'object') return null;
  const dates = [...new Set((Array.isArray(c.shopHistory) ? c.shopHistory : [])
    .map(d => String(d).slice(0, 10)).filter(d => /^\d{4}-\d\d-\d\d$/.test(d) && d <= today))].sort();
  const intro = c.introduction && c.introduction.backendValue !== undefined
    ? { v: Number(c.introduction.backendValue), text: c.introduction.text || null } : null;
  return {
    id: String(c.id || ''), name: String(c.name || ''), type: String((c.type && c.type.value) || '').toLowerCase(),
    series: String((c.series && c.series.value) || ''), set: String((c.set && c.set.value) || ''),
    added: c.added ? String(c.added).slice(0, 10) : null, intro, dates,
  };
}

// Pro Tag: Rohwert, Anzahl Items im Shop, Neuzugänge, Erstauftritte, lange Rückkehrer, Kollaborationen
function buildDaily(items, today) {
  let first = null;
  for (const it of items) if (it.dates.length && (!first || it.dates[0] < first)) first = it.dates[0];
  if (!first) throw new Error('Keine Shop-Historie in den Item-Daten');
  const start = dn(first), L = dn(today) - start + 1;
  const vals = Array.from({ length: L }, () => []);
  const inShop = new Int32Array(L), debuts = new Int32Array(L), longBack = new Int32Array(L), collab = new Int32Array(L),
    collabDebut = new Int32Array(L);
  for (const it of items) {
    if (!it.dates.length) continue;
    const tw = TYPE_W[it.type] ?? 0.25, isC = COLLAB.test(it.series);
    let prev = null;
    for (const d of it.dates) {
      const n = dn(d), i = n - start;
      if (i < 0 || i >= L) continue;
      inShop[i]++;
      if (prev !== null && n - prev <= 1) { prev = n; continue; }      // Auftritt läuft weiter, kein Neuzugang
      const pause = prev === null ? null : n - prev;
      vals[i].push(tw * novelty(pause) * (isC ? 1.5 : 1));
      if (pause === null) debuts[i]++; else if (pause >= 90) longBack[i]++;
      if (isC) { collab[i]++; if (pause === null) collabDebut[i]++; }
      prev = n;
    }
  }
  const raw = new Array(L).fill(null);
  for (let i = 0; i < L; i++) {
    if (!inShop[i]) continue;                                           // Tag ohne Daten
    const v = vals[i].sort((a, b) => b - a).slice(0, TOP_K);
    raw[i] = Math.round(v.reduce((a, b) => a + b, 0) * 1000) / 1000;
  }
  return { start: ds(start), raw, inShop: [...inShop], debuts: [...debuts], longBack: [...longBack], collab: [...collab], collabDebut: [...collabDebut] };
}

// Tages-Score = Perzentil des Rohwerts unter den 365 Tagen davor (mind. 60 Tage mit Daten)
function scoreSeries(raw) {
  const L = raw.length, score = new Array(L).fill(null);
  for (let i = 0; i < L; i++) {
    if (raw[i] === null) continue;
    let lt = 0, eq = 0, n = 0;
    for (let j = Math.max(0, i - 365); j < i; j++) {
      const r = raw[j]; if (r === null) continue;
      n++; if (r < raw[i]) lt++; else if (r === raw[i]) eq++;
    }
    if (n >= 60) score[i] = Math.round((lt + 0.5 * eq) / n * 1000) / 10;
  }
  return score;
}

/* ---------------------------------------------------------------- Kalender: Feiertage, Ferien, Events */

function easter(y) {                       // Gaußsche Osterformel (gregorianisch), liefert Tagnummer
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25),
    g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4,
    l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451),
    month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return dn(`${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`);
}
const md = (y, s) => dn(`${y}-${s}`);

// Feste Termine (immer berechenbar): Fenster je Jahr
const FIXED_HOLIDAYS = [
  { key: 'weihnachten', label: 'Weihnachten', win: y => [md(y, '12-24'), md(y, '12-26')] },
  { key: 'neujahr', label: 'Silvester und Neujahr', win: y => [md(y, '12-31'), md(y + 1, '01-01')] },
  { key: 'ostern', label: 'Ostern', win: y => [easter(y) - 2, easter(y) + 1] },
  { key: 'valentinstag', label: 'Valentinstag', win: y => [md(y, '02-10'), md(y, '02-14')] },
  { key: 'halloween', label: 'Halloween', win: y => [md(y, '10-25'), md(y, '10-31')] },
];

// Wiederkehrende Fortnite-Events. Das Fenster ist die übliche Zeit im Jahr; ob das Event in einem Jahr wirklich
// lief, wird aus den Item-Daten geprüft (mind. 3 passende Items in dem Fenster neu ins Spiel gekommen).
const FN_EVENTS = [
  { key: 'winterfest', label: 'Winterfest', win: y => [md(y, '12-13'), md(y + 1, '01-02')],
    kw: /winter|festive|holiday|christmas|xmas|snow|frost|krampus|santa|jolly|gingerbread|nutcracker|tinsel|sleigh|reindeer/i },
  { key: 'fortnitemares', label: 'Fortnitemares (Halloween-Event)', win: y => [md(y, '10-01'), md(y, '11-03')],
    kw: /fortnitemares|halloween|spooky|zombie|vampire|pumpkin|witch|skelet|ghost|haunt|undead|monster|scream/i },
  { key: 'geburtstag', label: 'Fortnite-Geburtstag (Jubiläum)', win: y => [md(y, '09-19'), md(y, '10-02')],
    kw: /birthday|anniversary|cake|party|celebrat/i },
  { key: 'liebe', label: 'Valentins-Event in Fortnite', win: y => [md(y, '02-05'), md(y, '02-16')],
    kw: /valentin|love|heart|cupid|crush|sweetheart|romance/i },
  { key: 'fruehling', label: 'Frühlings- und Oster-Event', win: y => [easter(y) - 10, easter(y) + 7],
    kw: /spring|easter|bunny|egg|bloom|blossom|bunn/i },
  { key: 'sommer', label: 'Sommer-Event', win: y => [md(y, '06-25'), md(y, '08-10')],
    kw: /summer|beach|surf|pool|tropic|splash|sunny|vacation/i },
];

// Aus den Items abgeleitet: Saisonstarts (frühestes "added" je Saison) und Bestätigung der Events pro Jahr
function deriveMeta(items, today, shopSections) {
  const bySeason = new Map();
  for (const it of items) {
    if (!it.intro || !isFinite(it.intro.v) || !it.added) continue;
    const s = bySeason.get(it.intro.v) || { v: it.intro.v, text: it.intro.text, first: it.added, n: 0 };
    s.n++; if (it.added < s.first) s.first = it.added; bySeason.set(it.intro.v, s);
  }
  // Seasons mit wenigen Items oder einem Sammeldatum (Altbestand beim API-Start) zählen nicht
  const seen = new Map();
  for (const s of bySeason.values()) seen.set(s.first, (seen.get(s.first) || 0) + 1);
  let seasons = [...bySeason.values()].filter(s => s.n >= 10 && seen.get(s.first) === 1).sort((a, b) => a.v - b.v);
  const mono = []; for (const s of seasons) if (!mono.length || s.first > mono[mono.length - 1].start) mono.push({ start: s.first, label: s.text || ('Saison ' + s.v) });
  seasons = mono;

  const eventYears = {}, recent = {};
  const t = dn(today);
  for (const ev of FN_EVENTS) {
    eventYears[ev.key] = {}; recent[ev.key] = 0;
    for (const it of items) {
      if (!it.added) continue;
      const hay = it.name + ' ' + it.set + ' ' + it.series;
      if (!ev.kw.test(hay)) continue;
      const a = dn(it.added), y0 = Number(it.added.slice(0, 4));
      for (const y of [y0 - 1, y0]) {
        const [s, e] = ev.win(y);
        if (a >= s - 3 && a <= e) eventYears[ev.key][y] = (eventYears[ev.key][y] || 0) + 1;
      }
      if (a > t - 21 && a <= t) recent[ev.key]++;
    }
  }
  // Abschnitte im heutigen Shop (data/shop.json) als zusätzliche Bestätigung für ein laufendes Event
  const sectionHits = {};
  for (const ev of FN_EVENTS) sectionHits[ev.key] = (shopSections || []).filter(s => ev.kw.test(s));
  return { seasons, eventYears, recent, sectionHits };
}

// Feiertags- und Ferien-Merkmale pro Tag. Liefert null, wenn für das Jahr keine Daten vorliegen (zählt dann nicht).
function holidayFeatures(hol) {
  const school = new Map(Object.entries(hol.school || {}));          // Datum -> Anteil der 16 Bundesländer
  const schoolYears = new Set((hol.schoolYears || []).map(Number));
  const deP = new Map(Object.entries(hol.dePublic || {}));             // Datum -> Name
  const dePYears = new Set((hol.dePublicYears || []).map(Number));
  const intl = new Map(Object.entries(hol.intlPublic || {}));          // Datum -> Namen
  const intlYears = new Set((hol.intlYears || []).map(Number));
  const yr = n => Number(ds(n).slice(0, 4));
  const inFixed = (def, n) => { const y = yr(n); for (const yy of [y - 1, y]) { const [a, b] = def.win(yy); if (n >= a && n <= b) return true; } return false; };
  const feats = [
    { key: 'sommerferien', label: 'Sommerferien (Deutschland)', kind: 'ferien', test: n => {
      if (!schoolYears.has(yr(n))) return null; const m = Number(ds(n).slice(5, 7));
      return m >= 6 && m <= 9 && (school.get(ds(n)) || 0) >= 0.25; } },
    { key: 'schulferien', label: 'Schulferien (Deutschland)', kind: 'ferien', test: n => {
      if (!schoolYears.has(yr(n))) return null; const m = Number(ds(n).slice(5, 7));
      return !(m >= 6 && m <= 9) && (school.get(ds(n)) || 0) >= 0.5; } },
    { key: 'feiertag_de', label: 'Feiertag in Deutschland', kind: 'feiertag', test: n => dePYears.has(yr(n)) ? deP.has(ds(n)) : null },
    { key: 'feiertag_int', label: 'Feiertag USA / Großbritannien', kind: 'feiertag', test: n => intlYears.has(yr(n)) ? intl.has(ds(n)) : null },
    ...FIXED_HOLIDAYS.map(def => ({ key: def.key, label: def.label, kind: 'feiertag', fixed: def, test: n => inFixed(def, n) })),
  ];
  return { feats, school, deP, intl, schoolYears, dePYears, intlYears };
}

/* ---------------------------------------------------------------- Serien-Hilfen */

function makeSeries(daily) {
  const score = daily.score, L = score.length, start = dn(daily.start);
  const P = new Float64Array(L + 1), C = new Int32Array(L + 1);
  for (let i = 0; i < L; i++) { P[i + 1] = P[i] + (score[i] ?? 0); C[i + 1] = C[i] + (score[i] === null ? 0 : 1); }
  // Mittel der bekannten Scores im Indexbereich [a, b], beschnitten auf [0, lim]
  const meanR = (a, b, lim) => { a = Math.max(0, a); b = Math.min(b, lim, L - 1); if (b < a) return null; const c = C[b + 1] - C[a]; return c ? (P[b + 1] - P[a]) / c : null; };
  const cntR = (a, b, lim) => { a = Math.max(0, a); b = Math.min(b, lim, L - 1); return b < a ? 0 : C[b + 1] - C[a]; };
  return { score, L, start, idx: n => n - start, num: i => i + start, meanR, cntR };
}

// Effekt eines Merkmals: pro Jahr Mittel an Merkmalstagen minus Mittel an Kontrolltagen (bis 28 Tage Abstand, ohne
// Merkmal). Über die Jahre: Mittelwert, t-Wert und ein geschrumpfter Effekt (bei |t| <= 1 null).
// Kritischer t-Wert (zweiseitig 95 %) je Freiheitsgrad
const T_CRIT = [null, 12.71, 4.30, 3.18, 2.78, 2.57, 2.45, 2.36, 2.31, 2.26, 2.23];
const tCrit = df => df < 1 ? Infinity : df <= 10 ? T_CRIT[df] : df <= 20 ? 2.09 : df <= 60 ? 2.0 : 1.96;
// Schrumpfung: bei |t| <= 1 zählt der Effekt gar nicht, ab dem kritischen Wert voll, dazwischen anteilig
const shrinkF = (t, crit) => clamp((Math.abs(t) - 1) / (crit - 1), 0, 1);
function shrinkStats(deltas) {
  const n = deltas.length, eff = mean(deltas);
  if (n < 2) return { effect: r1(eff), t: null, n, crit: null, shrunk: 0 };
  const sd = sdev(deltas), se = sd / Math.sqrt(n);
  const t = se > 1e-9 ? eff / se : (Math.abs(eff) > 1e-9 ? Math.sign(eff) * 99 : 0);
  const crit = tCrit(n - 1);
  return { effect: r1(eff), t: r1(t), n, crit, shrunk: eff * shrinkF(t, crit) };
}
function featureEffect(S, o, test, years = 5, ctrl = 28) {
  const lo = Math.max(0, o - years * 365);
  const f = new Int8Array(o - lo + 1);
  for (let i = lo; i <= o; i++) { const v = test(S.num(i)); f[i - lo] = v === null ? -1 : v ? 1 : 0; }
  // Abstand zum nächsten Merkmalstag (Index), vor- und rückwärts
  const near = new Int32Array(f.length).fill(-1);
  let last = -1e9;
  for (let k = 0; k < f.length; k++) { if (f[k] === 1) last = k; near[k] = last; }
  last = 1e9;
  for (let k = f.length - 1; k >= 0; k--) { if (f[k] === 1) last = k; if (near[k] < 0 || (last - k) < (k - near[k])) near[k] = last < 1e9 ? last : near[k]; }
  const groups = new Map();
  for (let k = 0; k < f.length; k++) {
    const s = S.score[lo + k]; if (s === null || f[k] < 0 || near[k] < 0 || near[k] >= f.length) continue;
    const dist = Math.abs(k - near[k]); if (f[k] === 0 && dist > ctrl) continue;
    const y = Number(ds(S.num(lo + near[k]) + 10).slice(0, 4));
    const g = groups.get(y) || { a: [], b: [] }; (f[k] === 1 ? g.a : g.b).push(s); groups.set(y, g);
  }
  const deltas = [];
  for (const g of groups.values()) if (g.a.length >= 1 && g.b.length >= 5) deltas.push(mean(g.a) - mean(g.b));
  return shrinkStats(deltas);
}
// Effekt eines Ereignisfensters: Fenster-Mittel minus Mittel der Wochen davor und danach (Abstand 6-35 Tage)
function windowEffect(S, o, wins) {
  const deltas = [];
  for (const [a, b] of wins) {
    const ia = S.idx(a), ib = S.idx(b);
    if (ib + 35 > o || ia - 35 < 0) continue;                 // nur abgeschlossene Fenster mit Kontrollzeit
    const inW = S.meanR(ia, ib, o), cnt = S.cntR(ia, ib, o);
    const pre = S.meanR(ia - 35, ia - 6, o), post = S.meanR(ib + 6, ib + 35, o);
    const ctl = pre !== null && post !== null ? (pre + post) / 2 : pre ?? post;
    if (inW === null || ctl === null || cnt < Math.min(3, ib - ia + 1)) continue;
    deltas.push(inW - ctl);
  }
  return shrinkStats(deltas);
}

/* ---------------------------------------------------------------- Modell zu einem Prognosetag o */

function buildModel(S, o, ctx) {
  const sc = S.score;
  const m = k => S.meanR(o - k + 1, o, o);
  // Normalniveau: Mittel aus 60- und 180-Tage-Schnitt (im Backtesting stabiler als ein einzelnes Fenster)
  const m90 = m(90) ?? m(30) ?? 50, base = 0.5 * (m(60) ?? m90) + 0.5 * (m(180) ?? m90);
  const out = { base, naive: m90, m7: m(7), m14: m(14), m30: m(30), m90: m(90), m365: m(365) };

  // --- Faktor 1: Historische Shop-Muster (Wochentage, Wiederholungen, Niveau der letzten 90 Tage)
  const yr = []; for (let i = Math.max(0, o - 363); i <= o; i++) if (sc[i] !== null) yr.push([i, sc[i]]);
  const allMean = mean(yr.map(x => x[1])) ?? 50, allSd = sdev(yr.map(x => x[1])) || 1;
  const wd = Array.from({ length: 7 }, () => []);
  for (const [i, s] of yr) wd[wday(S.num(i))].push(s);
  const wdEff = wd.map(a => {
    if (a.length < 8) return { eff: 0, t: null, shrunk: 0, n: a.length };
    // 7 Wochentage = 7 Tests gleichzeitig, deshalb strengere Schwelle (2,7 statt 1,96)
    const eff = mean(a) - allMean, t = eff / (allSd / Math.sqrt(a.length));
    return { eff, t, shrunk: eff * shrinkF(t, 2.7), n: a.length };
  });
  const acf = lag => {
    let num = 0, den = 0, n = 0;
    for (const [i, s] of yr) { den += (s - allMean) ** 2; const j = i - lag; if (j >= 0 && sc[j] !== null && j >= o - 363) { num += (s - allMean) * (sc[j] - allMean); n++; } }
    return den && n > 30 ? { r: num / den, n } : { r: 0, n };
  };
  const ac7 = acf(7), ac14 = acf(14), ac28 = acf(28), ac1 = acf(1);
  const sig = a => a.n ? Math.abs(a.r) > 2 / Math.sqrt(a.n) : false;
  out.weekday = wdEff; out.acf = { 1: ac1, 7: ac7, 14: ac14, 28: ac28 };
  const lastSame = t => { const n = Math.ceil((t - S.num(o)) / 7); for (let k = n; k < n + 4; k++) { const j = S.idx(t - 7 * k); if (j >= 0 && j <= o && sc[j] !== null) return sc[j]; } return null; };
  const histPred = t => {
    let p = base + wdEff[wday(t)].shrunk;
    if (sig(ac7) && ac7.r > 0) { const ls = lastSame(t); if (ls !== null) p += ac7.r * (ls - base - wdEff[wday(t)].shrunk); }
    return p;
  };

  // --- Faktor 2: Saisonale Muster (gleiche Zeit in den Vorjahren, relativ zum jeweiligen Jahresniveau)
  const seasonDev = t => {
    const devs = [];
    for (let k = 1; k <= 5; k++) {
      const c = S.idx(t - Math.round(365.25 * k));
      if (c - 3 < 0) break;
      const w = S.meanR(c - 3, c + 3, o), cnt = S.cntR(c - 3, c + 3, o), y = S.meanR(c - 182, c + 182, o);
      if (w !== null && y !== null && cnt >= 4) devs.push(w - y);
    }
    return shrinkStats(devs);
  };
  const seasPred = t => { const st = seasonDev(t); return st.n >= 2 ? base + st.shrunk : null; };

  // --- Faktor 3: Fortnite-Events (nur Jahre, in denen das Event in den Daten nachweisbar ist)
  const yNow = Number(ds(S.num(o)).slice(0, 4));
  const evStats = {};
  for (const ev of FN_EVENTS) {
    const yrs = ctx.meta.eventYears[ev.key] || {};
    const wins = []; for (let y = yNow - 6; y <= yNow; y++) if ((yrs[y] || 0) >= 3) wins.push(ev.win(y));
    evStats[ev.key] = { ...windowEffect(S, o, wins), def: ev };
  }
  const seasonWins = ctx.meta.seasons.map(s => [dn(s.start), dn(s.start) + 6]);
  evStats.saisonstart = { ...windowEffect(S, o, seasonWins), def: { key: 'saisonstart', label: 'Start einer neuen Saison' } };
  // Kooperations-Drops: Tage mit auffällig vielen neuen Kollaborations-Items (gilt nur für eingetragene Kooperationen)
  const cd = ctx.daily.collabDebut, cwins = [];
  for (let i = Math.max(0, o - 5 * 365); i <= o; i++) if (cd[i] >= 4 && !(i > 0 && cd[i - 1] >= 4)) cwins.push([S.num(i), S.num(i) + 2]);
  evStats.kooperation = { ...windowEffect(S, o, cwins), def: { key: 'kooperation', label: 'Große Kooperation' } };
  out.events = evStats;
  // Saisonstart-Schätzung für die Zukunft: Mittel der letzten 6 Saisonlängen (nur Daten bis o)
  const pastStarts = ctx.meta.seasons.map(s => dn(s.start)).filter(n => n <= S.num(o));
  const gaps = pastStarts.slice(1).map((n, i) => n - pastStarts[i]).filter(g => g >= 40 && g <= 140).slice(-6);
  let nextSeason = null;
  if (pastStarts.length && gaps.length >= 2) { const g = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)]; nextSeason = pastStarts[pastStarts.length - 1] + g; while (nextSeason <= S.num(o)) nextSeason += g; }
  out.nextSeason = nextSeason; out.lastSeason = pastStarts.length ? pastStarts[pastStarts.length - 1] : null;
  const manual = (ctx.manualEvents || []).filter(e => e.start && e.end);
  const evActive = t => {
    const act = [];
    for (const ev of FN_EVENTS) { const y = Number(ds(t).slice(0, 4)); for (const yy of [y - 1, y]) { const [a, b] = ev.win(yy); if (t >= a && t <= b) act.push(ev.key); } }
    if (out.lastSeason !== null && t >= out.lastSeason && t <= out.lastSeason + 6) act.push('saisonstart');
    if (nextSeason !== null && t >= nextSeason && t <= nextSeason + 6) act.push('saisonstart');
    for (const e of manual) if (t >= dn(e.start) && t <= dn(e.end) && dn(e.start) <= S.num(o) + H) act.push(e.type === 'event' ? 'manuell_event' : 'kooperation');
    return [...new Set(act)];
  };
  const recurring = FN_EVENTS.map(e => evStats[e.key].shrunk).filter(x => x);
  const evEffect = k => k === 'manuell_event' ? (mean(recurring) || 0) : (evStats[k] ? evStats[k].shrunk : 0);
  const evPred = t => base + clamp(evActive(t).reduce((a, k) => a + evEffect(k), 0), -30, 30);

  // --- Faktor 4: Aktuelle Shop-Entwicklung (die letzten 3 Tage, abklingend mit der gemessenen Trägheit)
  const phi = clamp(ac1.r, 0, 0.95), m3 = m(3) ?? base;
  out.phi = phi; out.m3 = m3;
  const curPred = t => base + Math.pow(phi, t - S.num(o)) * (m3 - base);

  // --- Faktor 5: Ferien und Feiertage
  const fStats = {};
  for (const f of ctx.hf.feats) fStats[f.key] = { ...featureEffect(S, o, f.test), def: f };
  out.ferien = fStats;
  const ferActive = t => ctx.hf.feats.filter(f => f.test(t) === true).map(f => f.key);
  const ferPred = t => base + clamp(ferActive(t).reduce((a, k) => a + fStats[k].shrunk, 0), -25, 25);

  // --- Faktor 6: Sonstige Trends (Steigung der letzten 90 Tage, gedämpft)
  const pts = []; for (let i = Math.max(0, o - 89); i <= o; i++) if (sc[i] !== null) pts.push([i, sc[i]]);
  let slope = 0;
  if (pts.length >= 30) {
    const mx = mean(pts.map(p => p[0])), my = mean(pts.map(p => p[1]));
    let a = 0, b = 0; for (const [x, y] of pts) { a += (x - mx) * (y - my); b += (x - mx) ** 2; }
    slope = b ? a / b : 0;
  }
  out.slope = slope;
  const trendPred = t => base + clamp(slope * (S.idx(t) - (o - 44.5)) * 0.5, -15, 15);

  const predict = t => ({
    historisch: histPred(t), saisonal: seasPred(t), events: evPred(t), aktuell: curPred(t), ferien: ferPred(t), trends: trendPred(t),
  });
  return { predict, evActive, ferActive, stats: out, seasonDev };
}

const combine = (p, w) => {
  let a = 0, s = 0;
  for (const f of FACTORS) { const v = p[f.key]; if (v === null || v === undefined || !isFinite(v)) continue; a += w[f.key] * v; s += w[f.key]; }
  return s ? clamp(a / s, 0, 100) : null;
};
const normW = w => { const s = FACTORS.reduce((a, f) => a + Math.max(0, Number(w[f.key]) || 0), 0) || 1; const r = {}; for (const f of FACTORS) r[f.key] = Math.max(0, Number(w[f.key]) || 0) / s; return r; };
const segMean = (arr, seg) => { const v = arr.slice(seg.from - 1, seg.to).filter(x => x !== null); return v.length ? mean(v) : null; };
const wMean = arr => { let a = 0, s = 0; arr.forEach((v, i) => { if (v !== null) { a += HW[i] * v; s += HW[i]; } }); return s ? a / s : null; };

/* ---------------------------------------------------------------- Backtesting */

function backtest(S, ctx, cfg) {
  const sc = S.score, last = S.L - 1;
  let firstKnown = sc.findIndex(x => x !== null);
  if (firstKnown < 0) return null;
  const oMin = Math.max(firstKnown + 730, last - 3 * 365), oMax = last - H;
  const rows = [];
  for (let o = oMin; o <= oMax; o += 3) {
    if (sc[o] === null) continue;
    const mod = buildModel(S, o, ctx);
    const actual = [], fp = {}; for (const f of FACTORS) fp[f.key] = [];
    for (let h = 1; h <= H; h++) {
      const t = S.num(o) + h, p = mod.predict(t);
      actual.push(sc[o + h]);
      for (const f of FACTORS) fp[f.key].push(p[f.key]);
    }
    if (actual.filter(x => x !== null).length < 10) continue;
    rows.push({ o, actual, fp, naive: mod.stats.naive });
  }
  if (rows.length < 20) return { n: rows.length, insufficient: true };

  const evalW = (w, rs) => {
    let e14 = 0, n = 0; const segE = SEGMENTS.map(() => []); const dayE = Array.from({ length: H }, () => []); const errs = [];
    for (const r of rs) {
      const pred = Array.from({ length: H }, (_, h) => { const p = {}; for (const f of FACTORS) p[f.key] = r.fp[f.key][h]; return combine(p, w); });
      const a = wMean(r.actual), p = wMean(pred);
      if (a === null || p === null) continue;
      e14 += Math.abs(p - a); n++; errs.push(p - a);
      SEGMENTS.forEach((s, k) => { const sa = segMean(r.actual, s), sp = segMean(pred, s); if (sa !== null && sp !== null) segE[k].push(sp - sa); });
      pred.forEach((v, h) => { if (v !== null && r.actual[h] !== null) dayE[h].push(v - r.actual[h]); });
    }
    return { mae: n ? e14 / n : Infinity, n, errs, segE, dayE };
  };

  // Chronologische Aufteilung: erste 70 % zum Optimieren, letzte 30 % zum Prüfen (kein Blick in die Zukunft)
  const cut = Math.floor(rows.length * 0.7), train = rows.slice(0, cut), valid = rows.slice(cut);
  const wDef = normW(cfg.weights || DEFAULT_WEIGHTS);
  let wOpt = { ...wDef };
  if (cfg.optimize !== false) {
    let best = evalW(wOpt, train).mae, step = 0.05, improved = true, it = 0;
    while (improved && it++ < 300) {
      improved = false;
      for (const a of FACTORS) for (const b of FACTORS) {
        if (a === b || wOpt[b.key] < step - 1e-9) continue;
        const cand = { ...wOpt }; cand[a.key] += step; cand[b.key] -= step;
        const m = evalW(cand, train).mae;
        if (m < best - 1e-6) { best = m; wOpt = cand; improved = true; }
      }
    }
  }
  const defVal = evalW(wDef, valid), optVal = evalW(wOpt, valid);
  const useOpt = cfg.optimize !== false && optVal.mae < defVal.mae - 0.05;
  const wAct = useOpt ? wOpt : wDef;
  // Gütemaße: nur Prognosen, deren Gewichte nicht an genau diesen Tagen angepasst wurden
  const evalRows = useOpt ? valid : rows;
  const ev = evalW(wAct, evalRows);
  // Toleranz für einen Treffer: halbe Streuung der echten 14-Tage-Werte (so trifft eine Prognose ohne jedes Wissen nur
  // in rund 38 % der Fälle), außer in der Konfiguration ist ein fester Wert eingetragen.
  const act14 = evalRows.map(r => wMean(r.actual)).filter(x => x !== null);
  const tol = Number(cfg.hitTolerance) > 0 ? Number(cfg.hitTolerance) : Math.max(2, Math.round(sdev(act14) * 0.5 * 10) / 10);
  const naiveE = [], fiftyE = [];
  for (const r of evalRows) { const a = wMean(r.actual); if (a === null) continue; naiveE.push(Math.abs(r.naive - a)); fiftyE.push(Math.abs(50 - a)); }
  const q = (arr, p) => { if (!arr.length) return null; const s = [...arr].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))))]; };
  let catHit = 0, catN = 0;
  for (const r of evalRows) {
    const pred = Array.from({ length: H }, (_, h) => { const p = {}; for (const f of FACTORS) p[f.key] = r.fp[f.key][h]; return combine(p, wAct); });
    const a = wMean(r.actual), p = wMean(pred); if (a === null || p === null) continue;
    catN++; if (band(a) === band(p)) catHit++;
  }
  // Einzelne Faktoren: Fehler und Zusammenhang mit dem echten Wert
  const perFactor = {};
  for (const f of FACTORS) {
    const xs = [], ys = [], es = [];
    for (const r of evalRows) { const p = wMean(r.fp[f.key]), a = wMean(r.actual); if (p === null || a === null) continue; xs.push(p); ys.push(a); es.push(Math.abs(p - a)); }
    let corr = null;
    if (xs.length > 10) { const mx = mean(xs), my = mean(ys); let a = 0, b = 0, c = 0; xs.forEach((x, i) => { a += (x - mx) * (ys[i] - my); b += (x - mx) ** 2; c += (ys[i] - my) ** 2; }); corr = b && c ? a / Math.sqrt(b * c) : 0; }
    perFactor[f.key] = { mae: r1(mean(es)), corr: corr === null ? null : Math.round(corr * 100) / 100, n: es.length };
  }
  return {
    n: rows.length, nEval: ev.n, from: ds(S.num(rows[0].o)), to: ds(S.num(rows[rows.length - 1].o)), step: 3,
    mae: r1(ev.mae), maeNaive: r1(mean(naiveE)), mae50: r1(mean(fiftyE)),
    hitRate: ev.errs.length ? ev.errs.filter(e => Math.abs(e) <= tol).length / ev.errs.length : null, tol, sd14: r1(sdev(act14)),
    catHit: catN ? catHit / catN : null,
    seg: SEGMENTS.map((s, k) => ({ label: s.label, mae: r1(mean(ev.segE[k].map(Math.abs))),
      hit: ev.segE[k].length ? ev.segE[k].filter(e => Math.abs(e) <= tol).length / ev.segE[k].length : null,
      lo: q(ev.segE[k], 0.1), hi: q(ev.segE[k], 0.9), n: ev.segE[k].length })),
    day: ev.dayE.map(e => ({ mae: r1(mean(e.map(Math.abs))), lo: q(e, 0.1), hi: q(e, 0.9) })),
    errLo: q(ev.errs, 0.1), errHi: q(ev.errs, 0.9),
    perFactor,
    weights: { default: wDef, optimized: wOpt, active: wAct, usedOptimized: useOpt,
      trainMae: { default: r1(evalW(wDef, train).mae), optimized: r1(evalW(wOpt, train).mae) },
      validMae: { default: r1(defVal.mae), optimized: r1(optVal.mae) }, nTrain: train.length, nValid: valid.length },
  };
}

module.exports = {
  tCrit, shrinkF,
  DAY, dn, ds, wday, mean, sdev, clamp, r1, band, BANDS, FACTORS, DEFAULT_WEIGHTS, SEGMENTS, H, HW, TOP_K,
  normItem, buildDaily, scoreSeries, deriveMeta, holidayFeatures, FIXED_HOLIDAYS, FN_EVENTS, easter,
  makeSeries, featureEffect, windowEffect, buildModel, combine, normW, segMean, wMean, backtest,
};
