// Einmalig: Tagesarchiv (data/days/) für Tage vor dem Start des Trackers aus der Shop-Historie der Items nachbauen.
// Quelle: data/backfill/raw.json (von dump.js, fortnite-api.com /v2/cosmetics?responseFlags=4).
// Die API sagt nur, WELCHE Items an einem Tag im Shop waren. Preise, Bundles und Shop-Bereiche kennt sie nicht.
// Darum: Ein Angebot, das wir ab dem 08.12. selbst gesehen haben (gleiche Items), bekommt seinen echten Preis.
// Alle anderen Items stehen einzeln und ohne Preis (p: null) im Archiv.
// Aufruf: node scripts/backfill/build.js 2026-11-30 2026-12-07
const fs = require('fs');
const [FROM, TO] = process.argv.slice(2);
if (!FROM || !TO) throw new Error('Aufruf: node scripts/backfill/build.js VON BIS');
const read = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const DAY = 864e5;
const addDays = (d, n) => new Date(Date.parse(d) + n * DAY).toISOString().slice(0, 10);
const IMG = 'https://fortnite-api.com/images/cosmetics/br/newdisplayassets/';
const COLLAB = /icon|marvel|\bdc\b|star wars|gaming legends|lego/i;   // wie in scripts/update.js
const SECTION = 'Rekonstruiert';

const raw = read('data/backfill/raw.json').items;
const onDay = new Map();                                // Tag -> Set der Item-IDs im Shop
for (const [id, it] of Object.entries(raw)) for (const d of it.hist) {
  if (!onDay.has(d)) onDay.set(d, new Set());
  onDay.get(d).add(id);
}

// Selbst gesehene Angebote (echte Preise) aus dem Archiv ab dem 08.12.
const known = new Map();
for (const d of read('data/days/index.json')) {
  if (d <= TO) continue;
  for (const o of read(`data/days/${d}.json`).offers) {
    if (o.m) continue;
    const ids = o.id.split('|')[0].split('+').filter(Boolean);
    if (!ids.length || !ids.every(i => raw[i])) continue;
    if (!known.has(o.id)) known.set(o.id, { ...o, ids });
  }
}
// Größere Angebote (Bundles) zuerst, damit die Teile eines Bundles nicht nur einzeln auftauchen
const catalog = [...known.values()].sort((a, b) => b.ids.length - a.ids.length);

// Pause vor dem Auftritt an Tag d, wie prevStint() in scripts/update.js
function stint(ids, d) {
  const ds = [...new Set(ids.flatMap(i => raw[i].hist))].filter(x => x <= d).sort();
  let cur = d;
  for (let k = ds.length - 1; k >= 0; k--) {
    if (ds[k] === cur) continue;
    const diff = Math.round((Date.parse(cur) - Date.parse(ds[k])) / DAY);
    if (diff <= 1) { cur = ds[k]; continue; }
    return { pause: diff, prev: ds[k], back: cur, count: ds.length };
  }
  return { pause: null, prev: null, back: cur, count: ds.length };
}

function buildDay(d) {
  const today = onDay.get(d) || new Set(), yesterday = onDay.get(addDays(d, -1)) || new Set();
  const offers = [], covered = new Set();
  const entry = (ids, base) => {
    const items = ids.map(i => raw[i]);
    const outfits = ids.filter(i => raw[i].type === 'outfit');
    const st = stint(outfits.length ? outfits : ids, d);
    const r = base
      ? { id: base.id, n: base.n, p: base.p, s: SECTION, k: base.k }
      : { id: `${ids[0]}||?`, n: items[0].name || ids[0], p: null, s: SECTION, k: ids[0] };
    const img = base ? base.i : items[0].img;
    if (img) r.i = img.startsWith(IMG) ? img.slice(IMG.length) : img;
    r.pz = st.pause;
    if (st.prev) r.pv = st.prev;
    r.bk = st.back;
    if (st.count) r.hc = st.count;
    if (outfits.length) r.o = 1;
    if (items.some(i => COLLAB.test(i.series || ''))) r.c = 1;
    if (!ids.every(i => yesterday.has(i))) r.nw = 1;
    r.rc = 1;                                            // rekonstruiert
    return r;
  };
  for (const o of catalog) {
    if (!o.ids.every(i => today.has(i))) continue;
    offers.push(entry(o.ids, o));
    o.ids.forEach(i => covered.add(i));
  }
  const rest = [...today].filter(i => !covered.has(i))
    .sort((a, b) => (raw[a].name || a).localeCompare(raw[b].name || b));
  for (const i of rest) offers.push(entry([i], null));
  return { date: d, img: IMG, reconstructed: true,
    note: 'Nachgebaut aus der Shop-Historie der Items (fortnite-api.com). Preise nur für Angebote, die ab dem 08.12. selbst erfasst wurden; Bundles, Shop-Bereiche und fortnite.gg-Bewertungen fehlen.',
    items: today.size, offers };
}

const index = read('data/days/index.json');
for (let d = FROM; d <= TO; d = addDays(d, 1)) {
  if (index.includes(d) && !read(`data/days/${d}.json`).reconstructed) { console.log(d, 'echte Daten vorhanden, übersprungen'); continue; }
  const day = buildDay(d);
  fs.writeFileSync(`data/days/${d}.json`, JSON.stringify(day));
  if (!index.includes(d)) index.push(d);
  const priced = day.offers.filter(o => o.p !== null).length;
  console.log(d, day.items, 'Items,', day.offers.length, 'Einträge,', priced, 'mit echtem Preis,',
    day.offers.filter(o => typeof o.pz === 'number' && o.pz >= 14 && o.bk === d).length, 'Comebacks (ab 14 Tagen)');
}
index.sort();
fs.writeFileSync('data/days/index.json', JSON.stringify(index));
