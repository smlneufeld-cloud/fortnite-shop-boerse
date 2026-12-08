// Holt den aktuellen Item Shop und schreibt drei Dateien:
//  data/history.json  Gesamtwert pro Tag (für den Graphen)
//  data/shop.json     Shop von heute + was neu / raus ist gegenüber dem letzten Tag
//  data/seen.json     wann ein Item zuletzt im Shop war
const fs = require('fs');
const HIST = 'data/history.json';
const SHOP = 'data/shop.json';
const SEEN = 'data/seen.json';

const read = (file, fallback) => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
};

// Ein Shop-Angebot enthält je nach Art Kosmetik-Items (brItems), Musik (tracks),
// Instrumente, Autos oder Lego-Sets. Alles einsammeln.
function allItems(e) {
  return [e.brItems, e.tracks, e.instruments, e.cars, e.legoKits, e.items]
    .filter(Array.isArray).flat();
}
const itemName = i => i.name || i.title || null;
const itemImage = i => i.images?.icon || i.images?.smallIcon || i.images?.featured
  || i.images?.large || i.images?.small || i.albumArt || null;

// Schlüssel, unter dem wir ein Item über die Tage wiedererkennen (unabhängig vom Preis)
function trackKey(e) {
  const first = allItems(e)[0] || {};
  if (e.bundle?.name) return 'bundle:' + e.bundle.name;
  return first.id || e.offerId || e.devName || 'unknown';
}

// Ein Angebot = gleiche Items zum gleichen Preis. So gilt ein Item, das mehrere Tage
// unverändert im Shop bleibt, nicht jeden Tag als "neu".
// Manche API-Antworten liefern pro Item eine Liste der früheren Shop-Tage (shopHistory).
// Daraus lässt sich "zuletzt im Shop" auch für Items bestimmen, die wir noch nie gespeichert haben.
function apiLastSeen(e, today) {
  let best = null;
  for (const i of allItems(e)) {
    if (!Array.isArray(i.shopHistory)) continue;
    for (const h of i.shopHistory) {
      const d = String(h).slice(0, 10);
      if (d < today && (!best || d > best)) best = d;
    }
  }
  return best;
}

function toOffer(e) {
  const items = allItems(e);
  const first = items[0] || {};
  const name = e.bundle?.name || itemName(first) || e.devName || 'Unbekannt';
  const render = e.newDisplayAsset?.renderImages || [];
  const image = e.bundle?.image
    || (render.find(r => r.productTag === 'Product.BR') || render[0])?.image
    || itemImage(first)
    || null;
  const ids = items.map(i => i.id).filter(Boolean).sort().join('+');
  const price = e.finalPrice || 0;
  const id = `${ids || e.offerId || name}|${e.bundle?.name || ''}|${price}`;
  // Position im Shop: Bereiche nach layout.rank (höher = weiter oben), darin nach
  // sortPriority (näher an 0 = weiter vorne). Angebote ohne Bereich kommen ans Ende.
  const layout = e.layout || {};
  const sub = Number((e.layoutId || '').split('.').pop());
  return {
    id, track: trackKey(e), name, price, image, lastSeen: null, apiLast: apiLastSeen(e, new Date().toISOString().slice(0, 10)),
    section: (layout.name || '').trim() || 'Weitere Angebote',
    category: layout.category || null,
    rank: Number.isFinite(layout.rank) ? layout.rank : -1,
    sub: Number.isFinite(sub) ? sub : 0,
    prio: e.sortPriority || 0,
    color: e.colors?.color1 ? '#' + e.colors.color1.slice(0, 6) : null,
    until: e.outDate || null,
    banner: e.banner?.value || null,
  };
}

(async () => {
  const res = await fetch('https://fortnite-api.com/v2/shop');
  if (!res.ok) throw new Error('API-Fehler: ' + res.status);
  const { data } = await res.json();

  const offers = (data.entries || []).map(toOffer);
  // in Shop-Reihenfolge bringen
  offers.sort((a, b) => b.rank - a.rank || b.prio - a.prio || b.sub - a.sub
    || a.name.localeCompare(b.name));
  const vbucks = offers.reduce((sum, o) => sum + o.price, 0);
  if (!offers.length || !vbucks) throw new Error('Keine Shop-Daten erhalten');

  const date = new Date().toISOString().slice(0, 10);
  fs.mkdirSync('data', { recursive: true });

  // 1) Gesamtwert für den Graphen
  const history = read(HIST, []);
  const point = { date, vbucks, offers: offers.length };
  const i = history.findIndex(h => h.date === date);
  if (i >= 0) history[i] = point; else history.push(point);
  fs.writeFileSync(HIST, JSON.stringify(history, null, 1));

  // 2) "Zuletzt im Shop": last = letzter Tag im Shop, prev = der Tag davor.
  //    Bei einem zweiten Lauf am selben Tag bleibt prev erhalten.
  const seen = read(SEEN, {});
  const items = seen.items || {};
  const since = seen.since || date;
  for (const o of offers) {
    const rec = items[o.track];
    if (!rec) {
      items[o.track] = { last: date, prev: o.apiLast || null };
      o.lastSeen = o.apiLast || null;
    } else if (rec.last === date) {
      o.lastSeen = rec.prev || o.apiLast || null;
    } else {
      o.lastSeen = rec.last;
      items[o.track] = { last: date, prev: rec.last };
    }
  }
  for (const o of offers) delete o.apiLast;
  fs.writeFileSync(SEEN, JSON.stringify({ since, items }));

  // 3) Vergleich mit dem Shop vom letzten gespeicherten Tag
  const old = read(SHOP, {});
  let added = [], removed = [], compared = null;
  if (old.date && old.date !== date) {
    const oldIds = new Set(old.offers.map(o => o.id));
    const newIds = new Set(offers.map(o => o.id));
    added = offers.filter(o => !oldIds.has(o.id));
    removed = old.offers.filter(o => !newIds.has(o.id));
    compared = old.date;
  } else if (old.date === date) {          // zweiter Lauf am selben Tag: Vergleich behalten
    added = old.added || [];
    removed = old.removed || [];
    compared = old.compared || null;
  }
  fs.writeFileSync(SHOP, JSON.stringify({ date, compared, trackingSince: since,
    vbuckIcon: data.vbuckIcon || null, offers, added, removed }));

  const withImg = offers.filter(o => o.image).length;
  console.log(date, vbucks, 'V-Bucks,', offers.length, 'Angebote (' + withImg + ' mit Bild),',
    added.length, 'neu,', removed.length, 'raus');
  console.log('Beispiele:', offers.slice(0, 4).map(o => o.name + (o.image ? '' : ' (ohne Bild)')).join(' | '));
})();
