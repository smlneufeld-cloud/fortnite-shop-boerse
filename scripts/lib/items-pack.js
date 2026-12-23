// Kompakte Fassung von data/items.json für den Browser.
//   data/items/pack.json   alle Items, spaltenweise statt Objekt pro Item (weniger zu laden und zu lesen)
//   data/items/start.json  nur die neuesten Items, damit der Reiter „Alle Items“ sofort etwas zeigt
// Das Gegenstück (unpackItems) steht in index.html.
'use strict';

const START_COUNT = 120;                                  // = ALL_STEP in index.html (erste Portion Karten)
const PLAIN = ['id', 'n', 'e', 'iv', 'sd', 'sa', 'img'];  // Werte wie sie sind (null = Feld fehlt)
const DICT = ['t', 'r', 's', 'set'];                      // wenige verschiedene Werte: Liste + Nummern
const DATES = ['a', 'f', 'l'];                            // Tage seit 01.01.1970
const DAY_MS = 864e5;

function packItems(data) {
  const { items, ...meta } = data;
  const cols = {};
  for (const k of PLAIN) cols[k] = items.map(c => c[k] ?? null);
  for (const k of DATES) cols[k] = items.map(c => c[k] ? Date.parse(c[k] + 'T00:00:00Z') / DAY_MS : null);
  for (const k of DICT) {
    const nr = new Map();
    const v = items.map(c => {
      if (c[k] === undefined) return null;
      if (!nr.has(c[k])) nr.set(c[k], nr.size);
      return nr.get(c[k]);
    });
    cols[k] = { d: [...nr.keys()], v };
  }
  return { ...meta, cols };
}

// Gleiche Reihenfolge wie „Neueste zuerst“ in index.html
function startItems(data) {
  const coll = new Intl.Collator('de', { sensitivity: 'base', numeric: true });
  const items = data.items.slice()
    .sort((a, b) => (b.a || '').localeCompare(a.a || '') || coll.compare(a.n, b.n))
    .slice(0, START_COUNT);
  return { date: data.date, count: data.items.length, items };
}

module.exports = { packItems, startItems };
