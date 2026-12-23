// Alle Items (läuft täglich in der GitHub Action, braucht keinen API-Key)
//
// Holt alle Battle-Royale-Cosmetics mit Shop-Historie von fortnite-api.com
// (/v2/cosmetics/br?language=de&responseFlags=4) und schreibt eine kompakte Datei
// data/items.json (für die anderen Skripte) sowie data/items/ (kleinere Fassung, die der Reiter
// „Alle Items“ auf der Startseite lädt, siehe lib/items-pack.js).
// Schlägt die API fehl, bleibt die alte Datei stehen (die Seite funktioniert weiter).
'use strict';
const fs = require('fs');
const path = require('path');
const { readJson, fetchJson, todayUtc, isDate, dateOnly, DAY_MS } = require('./lib/common');
const { packItems, startItems } = require('./lib/items-pack');

const OUT = path.join(__dirname, '../data/items.json');
const WEB_DIR = path.join(__dirname, '../data/items');
const API_DE = 'https://fortnite-api.com/v2/cosmetics/br?language=de&responseFlags=4';
const API_EN = 'https://fortnite-api.com/v2/cosmetics/br?language=en';
const FETCH = { timeout: 180000, retries: 2, backoffMs: 3000 };
const MIN_ITEMS = 1000;               // weniger Items = kaputte API-Antwort
const MIN_WITH_HISTORY = 500;         // weniger Items mit Shop-Historie = die API liefert sie nicht mehr
// Alle Typen kommen mit (auch Sprays, Emoticons, Banner); hier ließen sich einzelne ausschließen
const SKIP_TYPES = new Set([]);
const defaultImageUrl = id => 'https://fortnite-api.com/images/cosmetics/br/' + String(id).toLowerCase() + '/smallicon.png';
const TODAY = todayUtc();

// Zusammenhängende Shop-Tage zählen als ein Auftritt
function countStints(dates) {
  let n = 0, prev = null;
  for (const d of dates) {
    const t = Date.parse(d + 'T00:00:00Z');
    if (prev === null || t - prev > DAY_MS) n++;
    prev = t;
  }
  return n;
}

// API-Objekt auf die kurzen Felder von data/items.json reduzieren (n Name, t Typ, r Seltenheit, s Reihe, e englischer
// Name, iv Saison-Nummer, a hinzugefügt, sd Shop-Tage, sa Auftritte, f erster / l letzter Shop-Tag, img Bild)
function compact(c, withHistory, en, seasons) {
  if (!c || !c.id || !c.name) return null;
  if (SKIP_TYPES.has(String((c.type && c.type.value) || '').toLowerCase())) return null;
  const hist = Array.isArray(c.shopHistory) ? c.shopHistory : [];
  const dates = [...new Set(hist.map(dateOnly).filter(d => isDate(d) && d <= TODAY))].sort();
  const iv = c.introduction && c.introduction.backendValue != null ? Number(c.introduction.backendValue) : null;
  const o = {
    id: String(c.id),
    n: String(c.name),
    t: String((c.type && c.type.value) || '').toLowerCase(),
    r: String((c.rarity && c.rarity.value) || '').toLowerCase(),
  };
  if (c.series && c.series.value) o.s = String(c.series.value);
  if (c.set && c.set.value) o.set = String(c.set.value);
  // englischer Name nur, wenn er anders ist (für die Suche nach englischen Namen)
  const enName = en.get(String(c.id).toLowerCase());
  if (enName && enName !== o.n) o.e = enName;
  // Einführungs-Text ("Kapitel 1, Saison 1") einmal pro Saison in seasons statt bei jedem Item
  if (Number.isFinite(iv)) {
    o.iv = iv;
    if (c.introduction.chapter && c.introduction.season) seasons[iv] = 'Kapitel ' + c.introduction.chapter + ', Saison ' + c.introduction.season;
  }
  if (c.added) o.a = dateOnly(c.added);
  // sd = null heißt: für dieses Item ist keine Shop-Historie bekannt (nicht "nie im Shop")
  if (withHistory) {
    o.sd = dates.length;
    if (dates.length) { o.sa = countStints(dates); o.f = dates[0]; o.l = dates[dates.length - 1]; }
  }
  // Bild: Standard-Adresse wird im Browser aus der ID gebaut; nur Abweichungen speichern
  const img = c.images && (c.images.smallIcon || c.images.icon);
  if (!img) o.img = 0;
  else if (img !== defaultImageUrl(c.id)) o.img = String(img);
  return o;
}

async function main() {
  const old = readJson(OUT, null);
  if (old && old.date === TODAY && !process.argv.includes('--force')) {
    console.log('Items heute schon aktualisiert, nichts zu tun.');
    return;
  }
  const j = await fetchJson(API_DE, FETCH);
  const list = j && Array.isArray(j.data) ? j.data : null;
  if (!list || list.length < MIN_ITEMS) throw new Error('Unerwartete Antwort der Cosmetics-API (' + (list ? list.length : 'keine Liste') + ')');
  // Liefert die API die Shop-Historie überhaupt? Sonst nicht "nie im Shop" behaupten.
  const withHistory = list.filter(c => Array.isArray(c.shopHistory) && c.shopHistory.length).length >= MIN_WITH_HISTORY;
  // Englische Namen sind optional: Fehler hier stoppen nichts
  const en = new Map();
  try {
    const je = await fetchJson(API_EN, { ...FETCH, retries: 1 });
    for (const c of (je && je.data) || []) if (c && c.id && c.name) en.set(String(c.id).toLowerCase(), String(c.name));
  } catch (e) { console.warn('Englische Namen nicht geladen:', e.message); }
  const seasons = {};
  const items = list.map(c => compact(c, withHistory, en, seasons)).filter(Boolean);
  const out = {
    date: TODAY,
    source: 'fortnite-api.com /v2/cosmetics/br (language=de, responseFlags=4)',
    shopHistory: withHistory,
    count: items.length,
    seasons,
    items,
  };
  fs.mkdirSync(WEB_DIR, { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(out));
  fs.writeFileSync(path.join(WEB_DIR, 'pack.json'), JSON.stringify(packItems(out)));
  fs.writeFileSync(path.join(WEB_DIR, 'start.json'), JSON.stringify(startItems(out)));
  console.log(`Alle Items gespeichert: ${items.length} Items, Shop-Historie ${withHistory ? 'ja' : 'nein'}, ${(fs.statSync(OUT).size / 1024).toFixed(0)} KB`);
}

main().catch(e => { console.error('Items-Update fehlgeschlagen:', e.message); process.exit(1); });
