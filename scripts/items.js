// Alle Items (läuft täglich in der GitHub Action, braucht keinen API-Key)
//
// Holt alle Battle-Royale-Cosmetics mit Shop-Historie von fortnite-api.com
// (/v2/cosmetics/br?language=de&responseFlags=4) und schreibt eine kompakte Datei
// data/items.json, die der Reiter „Alle Items“ auf der Startseite lädt.
// Schlägt die API fehl, bleibt die alte Datei stehen (die Seite funktioniert weiter).
'use strict';
const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, '../data/items.json');
const URL = 'https://fortnite-api.com/v2/cosmetics/br?language=de&responseFlags=4';
const URL_EN = 'https://fortnite-api.com/v2/cosmetics/br?language=en';
// Alle Typen kommen mit (auch Sprays, Emoticons, Banner); hier ließen sich einzelne ausschließen
const SKIP_TYPES = new Set([]);
const imgUrl = id => 'https://fortnite-api.com/images/cosmetics/br/' + String(id).toLowerCase() + '/smallicon.png';
const TODAY = new Date().toISOString().slice(0, 10);
const isDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d);

async function getJson(url, { timeout = 180000, retries = 2 } = {}) {
  let err;
  for (let k = 0; k <= retries; k++) {
    const ac = new AbortController(), timer = setTimeout(() => ac.abort(), timeout);
    try {
      const r = await fetch(url, { signal: ac.signal, headers: { Accept: 'application/json' } });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } catch (e) {
      err = e;
      if (k < retries) await new Promise(res => setTimeout(res, 3000 * (k + 1)));
    } finally { clearTimeout(timer); }
  }
  throw err;
}

// Zusammenhängende Shop-Tage zählen als ein Auftritt
function stints(dates) {
  let n = 0, prev = null;
  for (const d of dates) {
    const t = Date.parse(d + 'T00:00:00Z');
    if (prev === null || t - prev > 86400000) n++;
    prev = t;
  }
  return n;
}

function compact(c, withHistory, en, seasons) {
  if (!c || !c.id || !c.name) return null;
  if (SKIP_TYPES.has(String((c.type && c.type.value) || '').toLowerCase())) return null;
  const hist = Array.isArray(c.shopHistory) ? c.shopHistory : [];
  const dates = [...new Set(hist.map(d => String(d).slice(0, 10)).filter(d => isDate(d) && d <= TODAY))].sort();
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
  if (c.added) o.a = String(c.added).slice(0, 10);
  // offizielles Showcase-Video (YouTube-ID), damit die Seite Items mit Video markieren kann
  if (c.showcaseVideo) o.v = String(c.showcaseVideo);
  // sd = null heißt: für dieses Item ist keine Shop-Historie bekannt (nicht "nie im Shop")
  if (withHistory) {
    o.sd = dates.length;
    if (dates.length) { o.sa = stints(dates); o.f = dates[0]; o.l = dates[dates.length - 1]; }
  }
  // Bild: Standard-Adresse wird im Browser aus der ID gebaut; nur Abweichungen speichern
  const img = c.images && (c.images.smallIcon || c.images.icon);
  if (!img) o.img = 0;
  else if (img !== imgUrl(c.id)) o.img = String(img);
  return o;
}

async function main() {
  const old = (() => { try { return JSON.parse(fs.readFileSync(OUT, 'utf8')); } catch { return null; } })();
  if (old && old.date === TODAY && !process.argv.includes('--force')) {
    console.log('Items heute schon aktualisiert, nichts zu tun.');
    return;
  }
  const j = await getJson(URL);
  const list = j && Array.isArray(j.data) ? j.data : null;
  if (!list || list.length < 1000) throw new Error('Unerwartete Antwort der Cosmetics-API (' + (list ? list.length : 'keine Liste') + ')');
  // Liefert die API die Shop-Historie überhaupt? Sonst nicht "nie im Shop" behaupten.
  const withHistory = list.filter(c => Array.isArray(c.shopHistory) && c.shopHistory.length).length >= 500;
  // Englische Namen sind optional: Fehler hier stoppen nichts
  const en = new Map();
  try {
    const je = await getJson(URL_EN, { retries: 1 });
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
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(out));
  console.log(`Alle Items gespeichert: ${items.length} Items, Shop-Historie ${withHistory ? 'ja' : 'nein'}, ${(fs.statSync(OUT).size / 1024).toFixed(0)} KB`);
}

main().catch(e => { console.error('Items-Update fehlgeschlagen:', e.message); process.exit(1); });
