// Holt den aktuellen Item Shop und schreibt:
//  data/history.json          Gesamtwert pro Tag (für den Graphen)
//  data/shop.json             Shop von heute + was neu / raus ist gegenüber dem letzten Tag
//  data/shop-base.json        Shop des Vortags (nur für dieses Skript, die Seite lädt ihn nicht)
//  data/seen.json             wann ein Angebot / Item zuletzt im Shop war
//  data/days/JJJJ-MM-TT.json  Tagesarchiv (kompakt) + data/days/index.json
'use strict';
const fs = require('fs');
const { readJson, todayUtc, dateOnly, DAY_MS, COLLAB_SERIES } = require('./lib/common');

const FILES = {
  history: 'data/history.json', shop: 'data/shop.json', base: 'data/shop-base.json', seen: 'data/seen.json',
  daysDir: 'data/days', daysIndex: 'data/days/index.json',
};
// responseFlags=4: liefert die Shop-Historie (shopHistory) der Items mit, ohne die gibt es keine Comebacks
const SHOP_API = 'https://fortnite-api.com/v2/shop?responseFlags=4';
const GG_SHOP = 'https://fortnite.gg/shop';
const GG_USER_AGENT = 'ShopTracker (github.com/smlneufeld-cloud/fortnite-shop-boerse)';
const FETCH_TIMEOUT_MS = 60000;            // ohne Zeitlimit hinge ein hängender Server den ganzen Workflow auf
const ARCHIVE_IMG_BASE = 'https://fortnite-api.com/images/cosmetics/br/newdisplayassets/';
const DEFAULT_SECTION = 'Weitere Angebote';
const MONEY_SECTION = 'Echtgeld-Angebote';
const SUSPICIOUS_NEW_SHARE = 0.5;          // mehr neue Angebote als dieser Anteil deutet auf eine falsche Datenbasis
const TODAY = todayUtc();

/* ---------- Angebote aus der API */

// Ein Shop-Angebot enthält je nach Art Kosmetik-Items (brItems), Musik (tracks),
// Instrumente, Autos oder Lego-Sets. Alles einsammeln.
function allItems(entry) {
  return [entry.brItems, entry.tracks, entry.instruments, entry.cars, entry.legoKits, entry.items]
    .filter(Array.isArray).flat();
}
const itemName = i => i.name || i.title || null;
const itemImage = i => i.images?.icon || i.images?.smallIcon || i.images?.featured
  || i.images?.large || i.images?.small || i.albumArt || null;
const hasHistory = i => Array.isArray(i.shopHistory);

// Schlüssel, unter dem wir ein Item über die Tage wiedererkennen (unabhängig vom Preis)
function trackKey(entry) {
  if (entry.bundle?.name) return 'bundle:' + entry.bundle.name;
  const first = allItems(entry)[0] || {};
  return first.id || entry.offerId || entry.devName || 'unknown';
}

// Wann wurde das jüngste Item des Angebots ins Spiel gebracht (Feld "added")? Damit lässt sich
// unterscheiden, ob ein neues Angebot eine Neuerscheinung oder ein Rückkehrer eines älteren Items ist.
function releaseDate(entry) {
  let newest = null;
  for (const i of allItems(entry)) {
    const d = i.added ? dateOnly(i.added) : null;
    if (d && (!newest || d > newest)) newest = d;
  }
  return newest;
}

// Alle Shop-Tage der Items bis heute, sortiert und ohne Doppelte
const shopDays = items => [...new Set(items.flatMap(i => hasHistory(i) ? i.shopHistory : [])
  .map(dateOnly).filter(d => d <= TODAY))].sort();

// Pause vor dem jetzigen Auftritt (mehrere Tage am Stück zählen als ein Auftritt), der letzte Shop-Tag davor
// und der erste Tag des jetzigen Auftritts (back). pause: null = vorher nie im Shop, undefined = keine Historie.
// Ein Comeback ist ein Item nur an dem Tag, an dem es zurückkommt (back === heute). War es gestern schon da,
// läuft der Auftritt weiter und es zählt nicht mehr als Comeback.
function previousStint(items) {
  if (!items.some(hasHistory)) return { pause: undefined, prev: null, back: null };
  const days = shopDays(items);
  let stintStart = TODAY;
  for (let k = days.length - 1; k >= 0; k--) {
    if (days[k] === stintStart) continue;
    const gap = Math.round((Date.parse(stintStart) - Date.parse(days[k])) / DAY_MS);
    if (gap <= 1) { stintStart = days[k]; continue; }
    return { pause: gap, prev: days[k], back: stintStart };
  }
  return { pause: null, prev: null, back: stintStart };
}

// Letzter Shop-Tag vor heute laut API (unabhängig von unseren eigenen Schlüsseln). Ein Angebot gilt nur als
// schon dagewesen, wenn ALLE seine Items an dem Tag im Shop waren. Bundles zählen als eigenes Angebot: Ein neues
// Bundle bleibt neu, auch wenn seine Teile vorher einzeln im Shop waren (dafür gibt es den Schlüssel "bundle:Name").
function lastShopDayOfAll(entry, items) {
  const withHistory = entry.bundle ? [] : items.filter(hasHistory);
  const lastPerItem = withHistory.map(i => i.shopHistory.map(dateOnly).filter(d => d < TODAY).sort().pop() || null);
  const allKnown = lastPerItem.length && lastPerItem.length === items.length && lastPerItem.every(Boolean);
  return allKnown ? lastPerItem.sort()[0] : null;
}

function offerImage(entry, first) {
  const renders = entry.newDisplayAsset?.renderImages || [];
  return entry.bundle?.image
    || (renders.find(r => r.productTag === 'Product.BR') || renders[0])?.image
    || itemImage(first)
    || null;
}

function toOffer(entry) {
  const items = allItems(entry);
  const outfits = items.filter(i => i.type?.value === 'outfit');
  const main = outfits.length ? outfits : items;
  const { pause, prev: prevShop, back } = previousStint(main);
  const history = shopDays(main);
  const first = items[0] || {};
  const name = entry.bundle?.name || itemName(first) || entry.devName || 'Unbekannt';
  const ids = items.map(i => i.id).filter(Boolean).sort().join('+');
  const price = entry.finalPrice || 0;
  // Position im Shop: Bereiche nach layout.rank (höher = weiter oben), darin nach
  // sortPriority (näher an 0 = weiter vorne). Angebote ohne Bereich kommen ans Ende.
  const layout = entry.layout || {};
  const sub = Number((entry.layoutId || '').split('.').pop());
  return {
    id: `${ids || entry.offerId || name}|${entry.bundle?.name || ''}|${price}`,
    track: trackKey(entry), offerId: entry.offerId || null, name, price, image: offerImage(entry, first),
    lastSeen: null, rel: releaseDate(entry),
    section: (layout.name || '').trim() || DEFAULT_SECTION,
    category: layout.category || null,
    rank: Number.isFinite(layout.rank) ? layout.rank : -1,
    sub: Number.isFinite(sub) ? sub : 0,
    prio: entry.sortPriority || 0,
    color: entry.colors?.color1 ? '#' + entry.colors.color1.slice(0, 6) : null,
    until: entry.outDate || null,
    banner: entry.banner?.value || null,
    outfit: outfits.length > 0,
    collab: items.some(i => COLLAB_SERIES.test(i.series?.value || '')),
    shopLast: lastShopDayOfAll(entry, items),
    ...(pause !== undefined ? { pause } : {}),
    ...(prevShop ? { prevShop } : {}),
    ...(back ? { back } : {}),
    // Shop-Historie des Items: wie oft, seit wann, die letzten Tage
    ...(history.length ? { histCount: history.length, firstShop: history[0], hist: history.slice(-15) } : {}),
  };
}

// In Shop-Reihenfolge: Bereich (rank), dann Priorität, dann Unterposition, dann Name
const byShopOrder = (a, b) => b.rank - a.rank || b.prio - a.prio || b.sub - a.sub || a.name.localeCompare(b.name);

/* ---------- fortnite.gg: Spieler-Bewertungen (🔥 4 … 💩 0) und Echtgeld-Angebote */

const HTML_ENTITIES = { amp: '&', apos: "'", quot: '"', lt: '<', gt: '>' };
// HTML-Entities in einem Durchgang auflösen (so wird "&amp;lt;" zu "&lt;" und nicht doppelt zu "<")
const decodeHtml = s => s.replace(/&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|(amp|apos|quot|lt|gt));/g, (m, dec, hex, name) =>
  dec ? String.fromCharCode(+dec) : hex ? String.fromCharCode(parseInt(hex, 16)) : HTML_ENTITIES[name]);

// Attribute stehen mal in '…', mal in "…"
const Q = `['"]`;
const GG_RX = {
  item: new RegExp(`class=${Q}fn-item(?:\\s[^'"]*)?${Q}`),
  name: new RegExp(`<h3 class=${Q}fn-item-name${Q}>([\\s\\S]*?)</h3>`),
  vbucks: new RegExp(`alt=${Q}V-Bucks${Q}>\\s*([\\d.,]+)`),
  priceText: new RegExp(`class=${Q}fn-item-price${Q}>([^<]*)<`),
  votes: new RegExp(`data-total=${Q}(\\d+)${Q} data-sum=${Q}(\\d+)${Q}`),
  id: new RegExp(`data-id=${Q}(\\d+)${Q}`),
  ts: new RegExp(`data-ts=${Q}(\\d+)${Q}`),
  voteCount: new RegExp(`data-vote=${Q}(\\d)${Q}>[^<]*<div class=${Q}vote-count${Q}>([^<]*)<`, 'g'),
};

function parseGGItem(html) {
  const name = GG_RX.name.exec(html);
  if (!name) return null;
  const vb = GG_RX.vbucks.exec(html), txt = GG_RX.priceText.exec(html), votes = GG_RX.votes.exec(html);
  const id = GG_RX.id.exec(html), ts = GG_RX.ts.exec(html);
  // Stimmen je Emoji, so wie fortnite.gg sie anzeigt (z. B. "1.8K"); 4 = 🔥 … 0 = 💩
  const counts = {};
  for (const m of html.matchAll(GG_RX.voteCount)) counts[m[1]] = m[2].trim();
  return {
    ggId: id ? id[1] : null,
    name: decodeHtml(name[1].trim()),
    vbucks: vb ? Number(vb[1].replace(/[.,]/g, '')) : null,
    priceText: !vb && txt ? txt[1].trim() : null,
    total: votes ? Number(votes[1]) : 0,
    sum: votes ? Number(votes[2]) : 0,
    until: ts ? new Date(Number(ts[1]) * 1000).toISOString() : null,
    counts,
  };
}

// Eine Anfrage pro Lauf. Ist die Seite nicht erreichbar oder blockiert, läuft alles andere normal weiter (null).
async function loadGG() {
  try {
    const res = await fetch(GG_SHOP, {
      headers: { 'User-Agent': GG_USER_AGENT, Accept: 'text/html' }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) { console.warn('fortnite.gg nicht erreichbar: HTTP ' + res.status); return null; }
    const html = await res.text();
    const list = html.split(GG_RX.item).slice(1).map(parseGGItem).filter(Boolean);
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

// Namen vergleichbar machen; "… Bundle" und "… Pack" am Ende zählen nicht (fortnite.gg: "Takumi Bundle", API: "Takumi")
const normName = t => String(t).toLowerCase().replace(/[’‘`]/g, "'").replace(/\s+/g, ' ').trim().replace(/ (bundle|pack)$/, '');

// Bewertungen an die Angebote hängen (Zuordnung über Name + Preis, sonst nur Name) und Echtgeld-Angebote liefern
function applyGG(gg, offers) {
  const byKey = new Map(), byName = new Map();
  const put = (map, key, g) => map.set(key, map.has(key) ? null : g);   // doppelte Treffer gelten als unklar
  for (const g of gg) {
    if (g.vbucks === null) continue;
    put(byKey, normName(g.name) + '|' + g.vbucks, g);
    put(byName, normName(g.name), g);
  }
  let rated = 0;
  for (const o of offers) {
    const key = normName(o.name) + '|' + o.price;
    const g = byKey.has(key) ? byKey.get(key) : byName.get(normName(o.name));
    if (g && g.total) { o.gg = ggInfo(g); rated++; }
  }
  const money = gg.filter(g => g.vbucks === null && g.priceText).map(g => ({
    id: 'gg:' + g.ggId, track: 'gg:' + g.ggId, name: g.name, price: 0, money: g.priceText,
    image: null, section: MONEY_SECTION, category: null, rank: -2, sub: 0, prio: 0,
    color: null, until: g.until, banner: null, gg: g.total ? ggInfo(g) : null,
  }));
  console.log('fortnite.gg:', gg.length, 'Items gelesen,', rated, 'Angebote mit Bewertung,', money.length, 'Echtgeld-Angebote');
  return money;
}

/* ---------- Gespeicherte Stände */

// 1) Gesamtwert für den Graphen (ein Punkt pro Tag, ein späterer Lauf am selben Tag ersetzt ihn)
function updateHistory(date, vbucks, offerCount) {
  const history = readJson(FILES.history, []);
  const point = { date, vbucks, offers: offerCount };
  const i = history.findIndex(h => h.date === date);
  if (i >= 0) history[i] = point; else history.push(point);
  fs.writeFileSync(FILES.history, JSON.stringify(history, null, 1));
  return history;
}

// 2) seen.json führt zwei Arten von Einträgen, jeweils { last: letzter Tag im Shop, prev: letzter Tag davor }:
//    - pro Angebot (offerId "v2:/...", bei Bundles zusätzlich "bundle:Name"): entscheidet, was NEU ist.
//      Ein Angebot ist neu, wenn es am letzten früheren Tag nicht im Shop war, so wie Epic es zählt.
//    - pro Item (z. B. "Character_..."): für "Zuletzt im Shop" und die Pause vor einem Comeback.
//    Mehrere Läufe am selben Tag ergeben immer dasselbe Ergebnis. Setzt o.lastSeen und o.offerSeen.
function updateSeen(date, offers) {
  const seen = readJson(FILES.seen, {});
  const items = seen.items || {};
  const since = seen.since || date;
  const latestBefore = (...days) => days.filter(d => d && d < date).sort().pop() || null;
  const daysOf = rec => rec ? [rec.last, rec.prev] : [];
  const itemBefore = {}, offerBefore = new Map();
  for (const o of offers) {
    itemBefore[o.track] = latestBefore(itemBefore[o.track], ...daysOf(items[o.track]), o.shopLast);
    const keys = [o.offerId, o.track.startsWith('bundle:') ? o.track : null].filter(Boolean);
    offerBefore.set(o, latestBefore(...keys.flatMap(k => daysOf(items[k]))));
  }
  for (const o of offers) {
    o.lastSeen = itemBefore[o.track];
    o.offerSeen = offerBefore.get(o);
    items[o.track] = { last: date, prev: itemBefore[o.track] };
    if (o.offerId) items[o.offerId] = { last: date, prev: o.offerSeen };
  }
  fs.writeFileSync(FILES.seen, JSON.stringify({ since, items }));
  return since;
}

// 3) Vergleich mit dem letzten früheren Tag.
//    "Neu" = das Angebot war am letzten früheren Tag nicht im Shop (steht in seen.json). Das bleibt auch bei
//    mehreren Läufen am selben Tag richtig, selbst wenn der erste Lauf nach Mitternacht noch den alten
//    Shop erwischt hat. "Raus" braucht den Shop des Vortags, der in shop-base.json steht.
function compareWithPreviousDay(date, offers, history, old, oldBase) {
  const base = (old.date && old.date < date && Array.isArray(old.offers)) ? { date: old.date, offers: old.offers }
    : (oldBase && oldBase.date && oldBase.date < date ? oldBase : null);
  const prevDay = history.map(h => h.date).filter(d => d < date).pop() || null;
  const added = prevDay ? offers.filter(o => !o.offerSeen || o.offerSeen < prevDay) : [];
  if (added.length > offers.length * SUSPICIOUS_NEW_SHARE) {
    console.warn('Achtung: ungewöhnlich viele neue Angebote (' + added.length + '). Datenbasis prüfen.');
  }
  let removed = [];
  if (base) {
    const now = new Set(offers.map(o => o.track));
    removed = base.offers.filter(o => !now.has(o.track));
  } else if (old.date === date) {
    removed = old.removed || [];            // kein Vortagsstand vorhanden: bisherigen Wert behalten
  }
  return { base, added, removed, compared: base ? base.date : prevDay };
}

// 4) fortnite.gg. Klappt der Abruf nicht, bleiben die Werte vom letzten Lauf heute.
async function attachFortniteGG(date, offers, old) {
  const gg = await loadGG();
  if (gg) return { money: applyGG(gg, offers), ggSource: GG_SHOP };
  if (old.date !== date) return { money: [], ggSource: null };
  const prevGG = new Map((old.offers || []).filter(o => o.gg).map(o => [o.id, o.gg]));
  for (const o of offers) if (prevGG.has(o.id)) o.gg = prevGG.get(o.id);
  return { money: old.money || [], ggSource: old.ggSource || null };
}

// 5) Tagesarchiv für die Shop-Historie: data/days/JJJJ-MM-TT.json (kompakte Feldnamen) + data/days/index.json
function slimOffer(o, addedIds) {
  const r = { id: o.id, n: o.name, p: o.price, s: o.section };
  if (o.image) r.i = o.image.startsWith(ARCHIVE_IMG_BASE) ? o.image.slice(ARCHIVE_IMG_BASE.length) : o.image;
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
}
function writeDayArchive(date, offers, money, added) {
  const addedIds = new Set(added.map(o => o.id));
  fs.mkdirSync(FILES.daysDir, { recursive: true });
  fs.writeFileSync(`${FILES.daysDir}/${date}.json`,
    JSON.stringify({ date, img: ARCHIVE_IMG_BASE, offers: offers.concat(money).map(o => slimOffer(o, addedIds)) }));
  const days = readJson(FILES.daysIndex, []);
  if (!days.includes(date)) days.push(date);
  days.sort();
  fs.writeFileSync(FILES.daysIndex, JSON.stringify(days));
}

/* ---------- Ablauf */

async function fetchShop() {
  const res = await fetch(SHOP_API, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error('API-Fehler: ' + res.status);
  return (await res.json()).data;
}

async function main() {
  const data = await fetchShop();

  // Absicherung: Liefert die API noch den Shop vom Vortag (Lauf kurz nach dem Reset), nichts speichern.
  // Der zweite geplante Lauf eine Stunde später holt den neuen Shop dann nach.
  const apiDate = data && data.date ? dateOnly(data.date) : null;
  if (apiDate && apiDate < TODAY) {
    console.log(`Shop noch nicht aktualisiert (API-Stand ${apiDate}, heute ${TODAY}). Es wird nichts gespeichert.`);
    return;
  }

  const offers = (data.entries || []).map(toOffer).sort(byShopOrder);
  const vbucks = offers.reduce((sum, o) => sum + o.price, 0);
  if (!offers.length || !vbucks) throw new Error('Keine Shop-Daten erhalten');

  const date = TODAY;
  fs.mkdirSync('data', { recursive: true });
  const history = updateHistory(date, vbucks, offers.length);
  const since = updateSeen(date, offers);
  const old = readJson(FILES.shop, {});
  const { base, added, removed, compared } = compareWithPreviousDay(date, offers, history, old, old.base || readJson(FILES.base, null));
  const { money, ggSource } = await attachFortniteGG(date, offers, old);

  fs.writeFileSync(FILES.shop, JSON.stringify({ date, compared, trackingSince: since,
    vbuckIcon: data.vbuckIcon || null, ggSource, offers, money, added, removed }));
  if (base) fs.writeFileSync(FILES.base, JSON.stringify(base));
  writeDayArchive(date, offers, money, added);

  const withImage = offers.filter(o => o.image).length;
  console.log(date, vbucks, 'V-Bucks,', offers.length, 'Angebote (' + withImage + ' mit Bild),',
    added.length, 'neu,', removed.length, 'raus');
  console.log('Beispiele:', offers.slice(0, 4).map(o => o.name + (o.image ? '' : ' (ohne Bild)')).join(' | '));
}

main().catch(e => { console.error('Shop-Update fehlgeschlagen: ' + (e.stack || e.message)); process.exitCode = 1; });
