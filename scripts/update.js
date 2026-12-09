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
// Wann wurde das jüngste Item des Angebots ins Spiel gebracht (Feld "added")? Damit lässt sich
// unterscheiden, ob ein neues Angebot eine Neuerscheinung oder ein Rückkehrer eines älteren Items ist.
function releaseDate(e) {
  let best = null;
  for (const i of allItems(e)) {
    const d = i.added ? String(i.added).slice(0, 10) : null;
    if (d && (!best || d > best)) best = d;
  }
  return best;
}

// Beliebtheit: Ist ein Skin aus einer Kollaboration / Icon-Serie, und wie lange war er vor
// diesem Auftritt nicht im Shop? Die Shop-Historie kommt aus dem Feld "shopHistory" der API.
const COLLAB = /icon|marvel|\bdc\b|star wars|gaming legends|lego/i;
const TODAY = new Date().toISOString().slice(0, 10);
// Tage zwischen dem vorigen Auftritt und dem jetzigen (mehrere Tage am Stück zählen als ein Auftritt).
// null = vorher nie im Shop, undefined = keine Historie vorhanden.
// Alle Shop-Tage der Items bis heute, sortiert und ohne Doppelte
const histOf = items => [...new Set(items.flatMap(i => Array.isArray(i.shopHistory) ? i.shopHistory : [])
  .map(d => String(d).slice(0, 10)).filter(d => d <= TODAY))].sort();
// Pause vor dem jetzigen Auftritt, der letzte Shop-Tag davor und der erste Tag des jetzigen Auftritts
// (back). Ein Comeback ist ein Item nur an dem Tag, an dem es zurückkommt (back === heute). War es
// gestern schon da, läuft der Auftritt weiter und es zählt nicht mehr als Comeback.
function prevStint(items) {
  if (!items.some(i => Array.isArray(i.shopHistory))) return { pause: undefined, prev: null, back: null };
  const ds = histOf(items);
  let cur = TODAY;
  for (let k = ds.length - 1; k >= 0; k--) {
    if (ds[k] === cur) continue;
    const diff = Math.round((Date.parse(cur) - Date.parse(ds[k])) / 864e5);
    if (diff <= 1) { cur = ds[k]; continue; }
    return { pause: diff, prev: ds[k], back: cur };
  }
  return { pause: null, prev: null, back: cur };
}
const pauseBefore = items => prevStint(items).pause;

function toOffer(e) {
  const items = allItems(e);
  const outfits = items.filter(i => i.type?.value === 'outfit');
  const main = outfits.length ? outfits : items;
  const { pause, prev: prevShop, back } = prevStint(main);
  const hist = histOf(main);
  // Letzter Shop-Tag vor heute laut API (unabhängig von unseren eigenen Schlüsseln). Ein Angebot
  // gilt nur als schon dagewesen, wenn ALLE seine Items an dem Tag im Shop waren.
  // Bundles zählen als eigenes Angebot: Ein neues Bundle bleibt neu, auch wenn seine Teile vorher
  // einzeln im Shop waren (dafür gibt es den Wiedererkennungs-Schlüssel "bundle:Name").
  const withHist = e.bundle ? [] : items.filter(i => Array.isArray(i.shopHistory));
  const lastPerItem = withHist.map(i => i.shopHistory.map(d => String(d).slice(0, 10))
    .filter(d => d < TODAY).sort().pop() || null);
  const shopLast = lastPerItem.length && lastPerItem.length === items.length && lastPerItem.every(Boolean)
    ? lastPerItem.sort()[0] : null;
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
    id, track: trackKey(e), offerId: e.offerId || null, name, price, image, lastSeen: null, rel: releaseDate(e),
    section: (layout.name || '').trim() || 'Weitere Angebote',
    category: layout.category || null,
    rank: Number.isFinite(layout.rank) ? layout.rank : -1,
    sub: Number.isFinite(sub) ? sub : 0,
    prio: e.sortPriority || 0,
    color: e.colors?.color1 ? '#' + e.colors.color1.slice(0, 6) : null,
    until: e.outDate || null,
    banner: e.banner?.value || null,
    outfit: outfits.length > 0,
    collab: items.some(i => COLLAB.test(i.series?.value || '')),
    shopLast,
    ...(pause !== undefined ? { pause } : {}),
    ...(prevShop ? { prevShop } : {}),
    ...(back ? { back } : {}),
    // Shop-Historie des Items: wie oft, seit wann, die letzten Tage
    ...(hist.length ? { histCount: hist.length, firstShop: hist[0], hist: hist.slice(-15) } : {}),
  };
}

// fortnite.gg: Bewertungen der Spieler für die Shop-Items (🔥 4 … 💩 0) und Echtgeld-Angebote.
// Eine Anfrage pro Lauf. Ist die Seite nicht erreichbar oder blockiert, läuft alles andere normal weiter.
const decode = s => s.replace(/&amp;/g, '&').replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#(\d+);/g, (m, n) => String.fromCharCode(+n));
async function loadGG() {
  try {
    const r = await fetch('https://fortnite.gg/shop', { headers: {
      'User-Agent': 'ShopTracker (github.com/smlneufeld-cloud/fortnite-shop-boerse)', 'Accept': 'text/html' } });
    if (!r.ok) { console.warn('fortnite.gg nicht erreichbar: HTTP ' + r.status); return null; }
    const html = await r.text();
    const list = [];
    // Attribute stehen mal in '…', mal in "…"
    const q = `['"]`;
    for (const p of html.split(new RegExp(`class=${q}fn-item(?:\\s[^'"]*)?${q}`)).slice(1)) {
      const name = new RegExp(`<h3 class=${q}fn-item-name${q}>([\\s\\S]*?)</h3>`).exec(p);
      if (!name) continue;
      const vb = new RegExp(`alt=${q}V-Bucks${q}>\\s*([\\d.,]+)`).exec(p);
      const txt = new RegExp(`class=${q}fn-item-price${q}>([^<]*)<`).exec(p);
      const votes = new RegExp(`data-total=${q}(\\d+)${q} data-sum=${q}(\\d+)${q}`).exec(p);
      const id = new RegExp(`data-id=${q}(\\d+)${q}`).exec(p);
      const ts = new RegExp(`data-ts=${q}(\\d+)${q}`).exec(p);
      // Stimmen je Emoji, so wie fortnite.gg sie anzeigt (z. B. "1.8K"); 4 = 🔥 … 0 = 💩
      const counts = {};
      for (const m of p.matchAll(new RegExp(`data-vote=${q}(\\d)${q}>[^<]*<div class=${q}vote-count${q}>([^<]*)<`, 'g'))) counts[m[1]] = m[2].trim();
      list.push({
        ggId: id ? id[1] : null,
        name: decode(name[1].trim()),
        vbucks: vb ? Number(vb[1].replace(/[.,]/g, '')) : null,
        priceText: !vb && txt ? txt[1].trim() : null,
        total: votes ? Number(votes[1]) : 0,
        sum: votes ? Number(votes[2]) : 0,
        until: ts ? new Date(Number(ts[1]) * 1000).toISOString() : null,
        counts,
      });
    }
    if (!list.length) { console.warn('fortnite.gg: keine Items gefunden (Seite blockiert oder geändert).'); return null; }
    return list;
  } catch (e) {
    console.warn('fortnite.gg-Fehler: ' + e.message);
    return null;
  }
}
// Bewertung 0-100: Durchschnitt der Stimmen (0 = 💩 … 4 = 🔥), so wie der Balken auf fortnite.gg
const ggScore = g => g.total ? Math.round(g.sum / (g.total * 4) * 1000) / 10 : null;
const ggInfo = g => ({ score: ggScore(g), votes: g.total, counts: g.counts, ggId: g.ggId });

(async () => {
  // responseFlags=4: liefert die Shop-Historie (shopHistory) der Items mit, ohne die gibt es keine Comebacks
  const res = await fetch('https://fortnite-api.com/v2/shop?responseFlags=4');
  if (!res.ok) throw new Error('API-Fehler: ' + res.status);
  const { data } = await res.json();

  // Absicherung: Liefert die API noch den Shop vom Vortag (Lauf kurz nach dem Reset), nichts speichern.
  // Der zweite geplante Lauf eine Stunde später holt den neuen Shop dann nach.
  const apiDate = data && data.date ? String(data.date).slice(0, 10) : null;
  if (apiDate && apiDate < TODAY) {
    console.log(`Shop noch nicht aktualisiert (API-Stand ${apiDate}, heute ${TODAY}). Es wird nichts gespeichert.`);
    return;
  }

  const offers = (data.entries || []).map(toOffer);
  // in Shop-Reihenfolge bringen
  offers.sort((a, b) => b.rank - a.rank || b.prio - a.prio || b.sub - a.sub
    || a.name.localeCompare(b.name));
  const vbucks = offers.reduce((sum, o) => sum + o.price, 0);
  if (!offers.length || !vbucks) throw new Error('Keine Shop-Daten erhalten');

  const date = TODAY;
  fs.mkdirSync('data', { recursive: true });

  // 1) Gesamtwert für den Graphen
  const history = read(HIST, []);
  // Mehrere Läufe am Tag: "vbucks" ist immer der letzte Stand (Schlusskurs). hi/lo halten den höchsten und
  // niedrigsten gemessenen Stand des Tages fest (für die Dochte im Kerzen-Chart), hiA/loA dasselbe für den
  // Schnitt pro Angebot, n zählt die Messungen mit neuem Shop.
  const i = history.findIndex(h => h.date === date);
  const was = i >= 0 ? history[i] : null;
  const avg = Math.round(vbucks / offers.length);
  const mm = (f, k, v, d) => was ? f(was[k] ?? d, v) : v;
  const point = { date, vbucks, offers: offers.length,
    hi: mm(Math.max, 'hi', vbucks, was && was.vbucks), lo: mm(Math.min, 'lo', vbucks, was && was.vbucks),
    hiA: mm(Math.max, 'hiA', avg, was && Math.round(was.vbucks / (was.offers || 1))),
    loA: mm(Math.min, 'loA', avg, was && Math.round(was.vbucks / (was.offers || 1))),
    n: (was && was.n || (was ? 1 : 0)) + 1 };
  if (i >= 0) history[i] = point; else history.push(point);
  fs.writeFileSync(HIST, JSON.stringify(history, null, 1));

  // 2) seen.json führt zwei Arten von Einträgen, jeweils { last: letzter Tag im Shop, prev: letzter Tag davor }:
  //    - pro Angebot (offerId "v2:/...", bei Bundles zusätzlich "bundle:Name"): entscheidet, was NEU ist.
  //      Ein Angebot ist neu, wenn es am letzten früheren Tag nicht im Shop war, so wie Epic es zählt.
  //    - pro Item (z. B. "Character_..."): für "Zuletzt im Shop" und die Pause vor einem Comeback.
  //    Mehrere Läufe am selben Tag ergeben immer dasselbe Ergebnis.
  const seen = read(SEEN, {});
  const items = seen.items || {};
  const since = seen.since || date;
  const latest = (...ds) => ds.filter(d => d && d < date).sort().pop() || null;
  const recDays = r => r ? [r.last, r.prev] : [];
  const itemBefore = {}, offerBefore = new Map();
  for (const o of offers) {
    itemBefore[o.track] = latest(itemBefore[o.track], ...recDays(items[o.track]), o.shopLast);
    const keys = [o.offerId, o.track.startsWith('bundle:') ? o.track : null].filter(Boolean);
    offerBefore.set(o, latest(...keys.flatMap(k => recDays(items[k]))));
  }
  for (const o of offers) {
    o.lastSeen = itemBefore[o.track];
    o.offerSeen = offerBefore.get(o);
    items[o.track] = { last: date, prev: itemBefore[o.track] };
    if (o.offerId) items[o.offerId] = { last: date, prev: o.offerSeen };
  }
  fs.writeFileSync(SEEN, JSON.stringify({ since, items }));

  // 3) Vergleich mit dem letzten früheren Tag.
  //    "Neu" = das Angebot war am letzten früheren Tag nicht im Shop (steht in seen.json). Das bleibt auch bei
  //    mehreren Läufen am selben Tag richtig, selbst wenn der erste Lauf nach Mitternacht noch den alten
  //    Shop erwischt hat. "Raus" braucht den Shop des Vortags, den shop.json als "base" mitführt.
  const old = read(SHOP, {});
  const base = (old.date && old.date < date && Array.isArray(old.offers)) ? { date: old.date, offers: old.offers }
    : (old.base && old.base.date && old.base.date < date ? old.base : null);
  const prevDay = history.map(h => h.date).filter(d => d < date).pop() || null;
  const added = prevDay ? offers.filter(o => !o.offerSeen || o.offerSeen < prevDay) : [];
  if (added.length > offers.length * 0.5) console.warn('Achtung: ungewöhnlich viele neue Angebote (' + added.length + '). Datenbasis prüfen.');
  let removed = [];
  if (base) {
    const now = new Set(offers.map(o => o.track));
    removed = base.offers.filter(o => !now.has(o.track));
  } else if (old.date === date) {
    removed = old.removed || [];            // kein Vortagsstand vorhanden: bisherigen Wert behalten
  }
  const compared = base ? base.date : prevDay;

  // 4) fortnite.gg: Bewertungen an die Angebote hängen (Zuordnung über Name + Preis) und
  //    Echtgeld-Angebote einsammeln. Klappt der Abruf nicht, bleiben die Werte vom letzten Lauf heute.
  const gg = await loadGG();
  let money = [], ggOk = false;
  if (gg) {
    ggOk = true;
    // Namen vergleichbar machen; "… Bundle" und "… Pack" am Ende zählen nicht (fortnite.gg: "Takumi Bundle", API: "Takumi")
    const norm = t => String(t).toLowerCase().replace(/[’‘`]/g, "'").replace(/\s+/g, ' ').trim().replace(/ (bundle|pack)$/, '');
    const byKey = new Map(), byName = new Map();
    const put = (m, k, g) => m.set(k, m.has(k) ? null : g);   // doppelte Treffer gelten als unklar
    for (const g of gg) {
      if (g.vbucks === null) continue;
      put(byKey, norm(g.name) + '|' + g.vbucks, g);
      put(byName, norm(g.name), g);
    }
    let hit = 0;
    for (const o of offers) {
      const k = norm(o.name) + '|' + o.price;
      const g = byKey.has(k) ? byKey.get(k) : byName.get(norm(o.name));
      if (g && g.total) { o.gg = ggInfo(g); hit++; }
    }
    money = gg.filter(g => g.vbucks === null && g.priceText).map(g => ({
      id: 'gg:' + g.ggId, track: 'gg:' + g.ggId, name: g.name, price: 0, money: g.priceText,
      image: null, section: 'Echtgeld-Angebote', category: null, rank: -2, sub: 0, prio: 0,
      color: null, until: g.until, banner: null, gg: g.total ? ggInfo(g) : null,
    }));
    console.log('fortnite.gg:', gg.length, 'Items gelesen,', hit, 'Angebote mit Bewertung,', money.length, 'Echtgeld-Angebote');
  } else if (old.date === date) {
    const prevGG = new Map((old.offers || []).filter(o => o.gg).map(o => [o.id, o.gg]));
    for (const o of offers) if (prevGG.has(o.id)) o.gg = prevGG.get(o.id);
    money = old.money || [];
  }

  fs.writeFileSync(SHOP, JSON.stringify({ date, compared, trackingSince: since,
    vbuckIcon: data.vbuckIcon || null, ggSource: ggOk ? 'https://fortnite.gg/shop' : (old.date === date ? old.ggSource || null : null),
    offers, money, added, removed, base }));

  // 5) Tagesarchiv für die Shop-Historie: data/days/JJJJ-MM-TT.json (kompakt) + data/days/index.json
  const IMG = 'https://fortnite-api.com/images/cosmetics/br/newdisplayassets/';
  const addedIds = new Set(added.map(o => o.id));
  const slim = o => {
    const r = { id: o.id, n: o.name, p: o.price, s: o.section };
    if (o.image) r.i = o.image.startsWith(IMG) ? o.image.slice(IMG.length) : o.image;
    if (o.money) r.m = o.money;
    if (o.track) r.k = o.track;
    if (o.pause !== undefined) r.pz = o.pause;
    if (o.prevShop) r.pv = o.prevShop;
    if (o.back) r.bk = o.back;
    if (o.histCount) r.hc = o.histCount;
    if (o.gg) r.g = [o.gg.score, o.gg.votes];
    if (o.outfit) r.o = 1;
    if (o.collab) r.c = 1;
    if (addedIds.has(o.id)) r.nw = 1;
    return r;
  };
  fs.mkdirSync('data/days', { recursive: true });
  fs.writeFileSync(`data/days/${date}.json`, JSON.stringify({ date, img: IMG, offers: offers.concat(money).map(slim) }));
  const days = read('data/days/index.json', []);
  if (!days.includes(date)) days.push(date);
  days.sort();
  fs.writeFileSync('data/days/index.json', JSON.stringify(days));

  const withImg = offers.filter(o => o.image).length;
  console.log(date, vbucks, 'V-Bucks,', offers.length, 'Angebote (' + withImg + ' mit Bild),',
    added.length, 'neu,', removed.length, 'raus');
  console.log('Beispiele:', offers.slice(0, 4).map(o => o.name + (o.image ? '' : ' (ohne Bild)')).join(' | '));
})();