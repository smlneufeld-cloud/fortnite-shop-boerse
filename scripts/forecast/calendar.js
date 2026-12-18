// Kalender: feste Feiertage, wiederkehrende Fortnite-Events, Saisonstarts und Ferien-Merkmale pro Tag.
'use strict';
const { dn, ds, yearOf, monthOf } = require('./util');

// Gaußsche Osterformel (gregorianisch), liefert die Tagnummer des Ostersonntags
function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25),
    g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4,
    l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451),
    month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return dn(`${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`);
}
const md = (y, s) => dn(`${y}-${s}`);

// Liegt Tag n in dem Fenster eines Termins? Fenster können über den Jahreswechsel gehen, deshalb auch das Vorjahr prüfen.
function inWindow(def, n) {
  const y = yearOf(n);
  return [y - 1, y].some(yy => { const [a, b] = def.win(yy); return n >= a && n <= b; });
}

// Feste Termine (immer berechenbar): Fenster je Jahr als [erster Tag, letzter Tag]
const FIXED_HOLIDAYS = [
  { key: 'weihnachten', label: 'Weihnachten', win: y => [md(y, '12-24'), md(y, '12-26')] },
  { key: 'neujahr', label: 'Silvester und Neujahr', win: y => [md(y, '12-31'), md(y + 1, '01-01')] },
  { key: 'ostern', label: 'Ostern', win: y => [easter(y) - 2, easter(y) + 1] },
  { key: 'valentinstag', label: 'Valentinstag', win: y => [md(y, '02-10'), md(y, '02-14')] },
  { key: 'halloween', label: 'Halloween', win: y => [md(y, '10-25'), md(y, '10-31')] },
];

// Wiederkehrende Fortnite-Events. `win` ist die übliche Zeit im Jahr (nur Ausgangspunkt), `len` die typische Dauer in
// Tagen, `kw` passende Item-Namen, `sec` passende Shop-Abschnitte. Der echte Start wird jedes Jahr aus den Daten
// erkannt (siehe eventWindow): Epic verschiebt Events von Jahr zu Jahr um einige Tage.
const FN_EVENTS = [
  { key: 'winterfest', label: 'Winterfest', win: y => [md(y, '12-13'), md(y + 1, '01-02')], len: 21, sec: /winterfest/i,
    kw: /winter|festive|holiday|christmas|xmas|snow|frost|krampus|santa|jolly|gingerbread|nutcracker|tinsel|sleigh|reindeer/i },
  { key: 'fortnitemares', label: 'Fortnitemares (Halloween-Event)', win: y => [md(y, '10-01'), md(y, '11-03')], len: 34, sec: /fortnitemares|halloween/i,
    kw: /fortnitemares|halloween|spooky|zombie|vampire|pumpkin|witch|skelet|ghost|haunt|undead|monster|scream/i },
  { key: 'geburtstag', label: 'Fortnite-Geburtstag (Jubiläum)', win: y => [md(y, '09-19'), md(y, '10-02')], len: 14, sec: /birthday|geburtstag/i,
    kw: /birthday|anniversary|cake|party|celebrat/i },
  { key: 'liebe', label: 'Valentins-Event in Fortnite', win: y => [md(y, '02-05'), md(y, '02-16')], len: 12, sec: /valentin|love ?& ?legends/i,
    kw: /valentin|love|heart|cupid|crush|sweetheart|romance/i },
  { key: 'fruehling', label: 'Frühlings- und Oster-Event', win: y => [easter(y) - 10, easter(y) + 7], len: 18, sec: /spring|frühling|easter|ostern/i,
    kw: /spring|easter|bunny|egg|bloom|blossom|bunn/i },
  { key: 'sommer', label: 'Sommer-Event', win: y => [md(y, '06-25'), md(y, '08-10')], len: 47, sec: /summer|sommer/i,
    kw: /summer|beach|surf|pool|tropic|splash|sunny|vacation/i },
];
const EVENT_MIN_ITEMS = 3;       // so viele passende neue Items braucht ein Event, um in einem Jahr als nachweisbar zu gelten
const START_EARLY = 7;           // so viele Tage vor der üblichen Zeit darf ein Event frühestens erkannt werden
const START_DAY_MIN = 2;         // am Starttag selbst mindestens so viele passende Erstauftritte im Shop
const SECTION_GAP = 2;           // Shop-Abschnitt so viele Tage nicht mehr gesehen = Event vorbei
const MAX_SHIFT = 14;            // eine Schätzung verschiebt die übliche Zeit um höchstens so viele Tage

// Echter Start eines Events je Jahr aus der Shop-Historie: erster Tag ab (übliche Zeit - 7 Tage), an dem mindestens
// 2 passende Items zum ersten Mal im Shop waren und in der Woche ab dann mindestens 3. Liefert { Jahr: "JJJJ-MM-TT" }.
function deriveEventStarts(items, today) {
  const t = dn(today), starts = {};
  for (const ev of FN_EVENTS) {
    const debuts = new Map();
    for (const it of items) {
      if (!it.dates || !it.dates.length || !ev.kw.test(it.name + ' ' + it.set + ' ' + it.series)) continue;
      const d = dn(it.dates[0]);
      if (d <= t) debuts.set(d, (debuts.get(d) || 0) + 1);
    }
    starts[ev.key] = {};
    const y0 = yearOf(Math.min(t, ...debuts.keys()));
    for (let y = y0; y <= yearOf(t); y++) {
      const [a, b] = ev.win(y);
      for (let d = a - START_EARLY; d <= Math.min(b, t); d++) {
        if ((debuts.get(d) || 0) < START_DAY_MIN) continue;
        let week = 0;
        for (let k = 0; k < 7; k++) week += debuts.get(d + k) || 0;
        if (week >= EVENT_MIN_ITEMS) { starts[ev.key][y] = ds(d); break; }
      }
    }
  }
  return starts;
}

// Laufende Events aus dem Shop-Archiv (data/days): zusammenhängende Tage mit einem passenden Shop-Abschnitt
// (z. B. "Winterfest"). archive = [{ date, sections }], liefert pro Event den letzten Lauf { start, last, sections }.
function deriveLiveRuns(archive) {
  const runs = {};
  const days = [...archive].sort((x, y) => x.date.localeCompare(y.date));
  for (const ev of FN_EVENTS) {
    let run = null;
    for (const day of days) {
      const hits = (day.sections || []).filter(s => ev.sec.test(s));
      if (!hits.length) continue;
      if (run && dn(day.date) - dn(run.last) <= SECTION_GAP) { run.last = day.date; hits.forEach(h => run.sections.add(h)); }
      else run = { start: day.date, last: day.date, sections: new Set(hits) };
    }
    if (run) runs[ev.key] = { start: run.start, last: run.last, sections: [...run.sections] };
  }
  return runs;
}

const median = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };

// Zeitraum eines Events im Jahr y, so wie er am Tag `today` (Tagnummer) bekannt war. Nutzt nur, was bis dahin passiert
// ist (kein Daten-Leakage im Backtesting):
//  1. Shop-Abschnitt des Events gesehen  -> Start = erster Tag mit Abschnitt (bzw. früherer Item-Start), bestätigt
//  2. passende neue Items im Shop        -> erkannter Start, bestätigt
//  3. sonst                              -> übliche Zeit, verschoben um den mittleren Versatz der letzten Jahre, vermutet
// Ende = Start + typische Dauer, bzw. letzter Tag mit Abschnitt, wenn der Abschnitt seit 2 Tagen fehlt.
function eventWindow(ev, meta, y, today) {
  const [a0] = ev.win(y);
  const starts = (meta.eventStarts || {})[ev.key] || {};
  const known = s => s && dn(s) <= today;
  const fromItems = known(starts[y]) ? dn(starts[y]) : null;
  const live = (meta.liveRuns || {})[ev.key];
  const liveOk = live && known(live.start) && dn(live.start) >= a0 - 30 && dn(live.start) <= a0 + ev.len + 14;
  if (liveOk || fromItems !== null) {
    const a = Math.min(...[liveOk ? dn(live.start) : Infinity, fromItems ?? Infinity]);
    const ended = liveOk && dn(live.last) <= today - SECTION_GAP - 1;
    const b = ended ? dn(live.last) : Math.max(a + ev.len - 1, liveOk ? Math.min(dn(live.last), today) : a);
    return { a, b, src: liveOk ? 'abschnitt' : 'items', ended, sections: liveOk ? live.sections : [] };
  }
  // Versatz der erkannten Starts gegenüber der üblichen Zeit in den letzten bis zu 5 Jahren
  const offs = [];
  for (let yy = y - 1; yy >= y - 8 && offs.length < 5; yy--) if (known(starts[yy])) offs.push(dn(starts[yy]) - ev.win(yy)[0]);
  const off = offs.length >= 2 ? Math.max(-MAX_SHIFT, Math.min(MAX_SHIFT, median(offs))) : 0;
  return { a: a0 + off, b: a0 + off + ev.len - 1, src: 'vermutet', off, offYears: offs.length };
}

// Ist ein Event an Tag n aktiv (Stand: today)? Prüft das Fenster dieses und des Vorjahres (Jahreswechsel).
function eventActiveOn(ev, meta, n, today) {
  const y = yearOf(n);
  return [y - 1, y].some(yy => { const w = eventWindow(ev, meta, yy, today); return n >= w.a && n <= w.b; });
}

// Saisonstarts: der Tag, an dem die meisten Items einer Saison ins Spiel kamen (das große Update zum Saisonstart).
// Das früheste "added" taugt nicht: Epic ordnet ältere Items nachträglich neuen Saisons zu. Saisons mit wenigen Items
// oder einem Sammeldatum (Altbestand beim Start der API) zählen nicht.
function deriveSeasons(items) {
  const bySeason = new Map();
  for (const it of items) {
    if (!it.intro || !isFinite(it.intro.v) || !it.added) continue;
    const s = bySeason.get(it.intro.v) || { v: it.intro.v, text: it.intro.text, days: new Map(), n: 0 };
    s.n++;
    s.days.set(it.added, (s.days.get(it.added) || 0) + 1);
    bySeason.set(it.intro.v, s);
  }
  for (const s of bySeason.values()) {
    let best = null;
    for (const [d, c] of s.days) if (!best || c > best[1] || (c === best[1] && d < best[0])) best = [d, c];
    s.first = best[0];
  }
  const perDate = new Map();
  for (const s of bySeason.values()) perDate.set(s.first, (perDate.get(s.first) || 0) + 1);
  const candidates = [...bySeason.values()].filter(s => s.n >= 10 && perDate.get(s.first) === 1).sort((a, b) => a.v - b.v);
  // nur zeitlich aufsteigende Starts behalten
  const seasons = [];
  for (const s of candidates) {
    if (!seasons.length || s.first > seasons[seasons.length - 1].start) seasons.push({ start: s.first, label: s.text || ('Saison ' + s.v) });
  }
  return seasons;
}

// Pro Event: in welchen Jahren passende Items neu kamen, und wie viele in den letzten 3 Wochen
function deriveEventYears(items, today) {
  const t = dn(today), eventYears = {}, recent = {};
  for (const ev of FN_EVENTS) {
    eventYears[ev.key] = {}; recent[ev.key] = 0;
    for (const it of items) {
      if (!it.added || !ev.kw.test(it.name + ' ' + it.set + ' ' + it.series)) continue;
      const a = dn(it.added), y0 = Number(it.added.slice(0, 4));
      for (const y of [y0 - 1, y0]) {
        const [s, e] = ev.win(y);
        if (a >= s - 3 && a <= e) eventYears[ev.key][y] = (eventYears[ev.key][y] || 0) + 1;
      }
      if (a > t - 21 && a <= t) recent[ev.key]++;
    }
  }
  return { eventYears, recent };
}

// Abschnitte im heutigen Shop (data/shop.json), die zu einem Event passen: zusätzlicher Hinweis auf ein laufendes Event
function sectionHits(sections) {
  return Object.fromEntries(FN_EVENTS.map(ev => [ev.key, (sections || []).filter(s => ev.sec.test(s))]));
}

// Alles, was das Modell aus den Items braucht. Wird in daily.json zwischengespeichert.
function deriveMeta(items, today, shopSections) {
  return { seasons: deriveSeasons(items), ...deriveEventYears(items, today), eventStarts: deriveEventStarts(items, today),
    sectionHits: sectionHits(shopSections) };
}

// Feiertags- und Ferien-Merkmale pro Tag. test(n) liefert true/false, oder null, wenn für das Jahr keine Daten
// vorliegen (der Tag zählt dann weder als Merkmals- noch als Kontrolltag).
function holidayFeatures(hol) {
  const school = new Map(Object.entries(hol.school || {}));          // Datum -> Anteil der 16 Bundesländer
  const schoolYears = new Set((hol.schoolYears || []).map(Number));
  const deP = new Map(Object.entries(hol.dePublic || {}));             // Datum -> Name
  const dePYears = new Set((hol.dePublicYears || []).map(Number));
  const intl = new Map(Object.entries(hol.intlPublic || {}));          // Datum -> Namen
  const intlYears = new Set((hol.intlYears || []).map(Number));
  const summer = n => monthOf(n) >= 6 && monthOf(n) <= 9;
  const schoolShare = n => school.get(ds(n)) || 0;
  const ifYear = (years, n, fn) => years.has(yearOf(n)) ? fn() : null;

  const feats = [
    { key: 'sommerferien', label: 'Sommerferien (Deutschland)', kind: 'ferien',
      test: n => ifYear(schoolYears, n, () => summer(n) && schoolShare(n) >= 0.25) },
    { key: 'schulferien', label: 'Schulferien (Deutschland)', kind: 'ferien',
      test: n => ifYear(schoolYears, n, () => !summer(n) && schoolShare(n) >= 0.5) },
    { key: 'feiertag_de', label: 'Feiertag in Deutschland', kind: 'feiertag',
      test: n => ifYear(dePYears, n, () => deP.has(ds(n))) },
    { key: 'feiertag_int', label: 'Feiertag USA / Großbritannien', kind: 'feiertag',
      test: n => ifYear(intlYears, n, () => intl.has(ds(n))) },
    ...FIXED_HOLIDAYS.map(def => ({ key: def.key, label: def.label, kind: 'feiertag', fixed: def, test: n => inWindow(def, n) })),
  ];
  return { feats };
}

module.exports = { easter, inWindow, FIXED_HOLIDAYS, FN_EVENTS, EVENT_MIN_ITEMS, sectionHits, deriveMeta, deriveEventStarts,
  deriveLiveRuns, eventWindow, eventActiveOn, holidayFeatures };
