/* Account Value Calculation Service
 *
 * Läuft im Browser (tracker.html) und in Node (Tests, scripts/tracker/build-cosmetics.js).
 * Berechnet aus einer Liste von Cosmetics einen hypothetischen Sammlerwert-Indikator in Euro.
 * Grundlage: typische Item-Shop-Preise (V-Bucks) je Typ/Seltenheit × Euro je V-Buck,
 * plus transparente Aufschläge (Kollaboration, nie im Shop, OG, lange nicht im Shop …).
 * KEIN Marktpreis und kein Verkaufspreis. Alle Parameter stehen in data/tracker/value-config.json.
 *
 * Item-Format (data/tracker/cosmetics.json, siehe build-cosmetics.js):
 *  { id, n: Name, t: Typ, r: Seltenheit, s: Serie, set, iv: Einführungs-Saison (1 = Kapitel 1 Saison 1),
 *    it: Einführungs-Text, a: hinzugefügt (YYYY-MM-DD), sd: Shop-Tage (null = unbekannt),
 *    sa: Shop-Auftritte, f: erster Shop-Tag, l: letzter Shop-Tag, img: Bild-URL }
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TrackerValue = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DAY = 86400000;
  const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / DAY);
  const round2 = x => Math.round(x * 100) / 100;

  // Typ-Namen der API vereinheitlichen
  const TYPE_ALIAS = { shoes: 'shoe', kicks: 'shoe', backbling: 'backpack', 'back bling': 'backpack', loading: 'loadingscreen' };
  const normType = t => { t = String(t || '').toLowerCase(); return TYPE_ALIAS[t] || t; };

  function isSeries(item, cfg) { return cfg.seriesRarities.includes(String(item.r || '').toLowerCase()) || !!item.s; }
  function isCollab(item, cfg) {
    const r = String(item.r || '').toLowerCase();
    return cfg.collabRarities.includes(r) || /marvel|\bdc\b|icon|star wars|gaming legends/i.test(item.s || '');
  }

  function basePrice(item, cfg) {
    const table = cfg.basePrices[normType(item.t)];
    if (!table) return { vb: 0, known: false };
    const r = String(item.r || '').toLowerCase();
    if (table[r] != null) return { vb: table[r], known: true };
    if (isSeries(item, cfg) && table.series != null) return { vb: table.series, known: true };
    if (table['*'] != null) return { vb: table['*'], known: !!r };
    return { vb: 0, known: false };
  }

  // Bewertung eines einzelnen Items. Ergebnis enthält jeden Aufschlag mit Begründung.
  function itemValue(item, cfg, today) {
    const b = cfg.bonuses;
    const price = basePrice(item, cfg);
    const baseEur = price.vb * cfg.eurPerVbuck;
    const parts = [];   // { cat, key, f, why }
    const r = String(item.r || '').toLowerCase();
    const hasShopData = item.sd != null;

    if (isCollab(item, cfg)) parts.push({ cat: 'special', key: 'collab', f: b.collab, why: 'Kollaboration / Icon-Serie' });
    if (hasShopData && item.sd === 0 && (cfg.neverInShopTypes || []).includes(normType(item.t)))
      parts.push({ cat: 'special', key: 'never', f: b.neverInShop, why: 'Keine Shop-Historie (Battle Pass, Aktion oder nur im Paket)' });

    if (item.iv != null && item.iv <= b.ogSeasonMax) parts.push({ cat: 'historical', key: 'og', f: b.og, why: 'OG: eingeführt ' + (item.it || 'Kapitel 1, Saison ' + item.iv) });
    else if (item.iv != null && item.iv <= b.chapter1SeasonMax) parts.push({ cat: 'historical', key: 'ch1', f: b.chapter1, why: 'Aus Kapitel 1 (' + (item.it || 'Saison ' + item.iv) + ')' });

    if (hasShopData && item.sd > 0 && item.l && today) {
      const gone = daysBetween(item.l, today);
      if (gone >= b.absentDays2) parts.push({ cat: 'historical', key: 'absent', f: b.absent2, why: 'Seit ' + gone + ' Tagen nicht im Shop' });
      else if (gone >= b.absentDays1) parts.push({ cat: 'historical', key: 'absent', f: b.absent1, why: 'Seit ' + gone + ' Tagen nicht im Shop' });
    }
    if (hasShopData && item.sa > 0 && item.sa <= b.fewAppearancesMax) parts.push({ cat: 'historical', key: 'few', f: b.fewAppearances, why: 'Nur ' + item.sa + '× im Shop' });

    if (r === 'legendary' && b.legendary) parts.push({ cat: 'other', key: 'rarity', f: b.legendary, why: 'Seltenheit Legendär' });
    else if (r === 'epic' && b.epic) parts.push({ cat: 'other', key: 'rarity', f: b.epic, why: 'Seltenheit Episch' });

    const factorSum = parts.reduce((s, p) => s + p.f, 0);
    const byCat = { collection: baseEur, special: 0, historical: 0, other: 0 };
    for (const p of parts) byCat[p.cat] += baseEur * p.f;
    const total = baseEur * (1 + factorSum);

    let relevance = cfg.relevance[0].name;
    for (const t of cfg.relevance) if (factorSum >= t.min) relevance = t.name;

    // Wie vollständig sind die Daten zu diesem Item? (für die Bewertungsgenauigkeit)
    const completeness = (price.known ? 0.4 : 0) + (r ? 0.2 : 0) + (hasShopData ? 0.3 : 0) + (item.iv != null || item.a ? 0.1 : 0);

    return {
      baseVb: price.vb, baseEur, total, byCat, parts, factorSum, relevance, completeness,
      flags: {
        og: parts.some(p => p.key === 'og'),
        collab: parts.some(p => p.key === 'collab'),
        never: parts.some(p => p.key === 'never'),
        special: parts.some(p => p.cat === 'special' || p.key === 'og'),
      },
    };
  }

  // Bewertung einer ganzen Sammlung
  function accountValue(items, cfg, today) {
    const rows = items.map(it => ({ item: it, v: itemValue(it, cfg, today) }));
    const cats = { collection: 0, special: 0, historical: 0, size: 0, other: 0 };
    let sum = 0, rated = 0, compl = 0;
    for (const { v } of rows) {
      for (const k in v.byCat) cats[k] += v.byCat[k];
      sum += v.total;
      if (v.baseVb > 0) rated++;
      compl += v.completeness;
    }
    const cs = cfg.collectionSize;
    const sizeF = Math.min(cs.max, Math.floor(rated / cs.per) * cs.step);
    cats.size = sum * sizeF;
    const eur = sum + cats.size;

    let tier = cfg.tiers[0].name;
    for (const t of cfg.tiers) if (eur >= t.min) tier = t.name;

    const breakdown = Object.entries(cats).map(([k, v]) => ({ key: k, eur: round2(v), pct: eur > 0 ? v / eur * 100 : 0 }));
    // Genauigkeit: Datenvollständigkeit der Items; Spind ist selbst angegeben → höchstens 80 %
    const accuracy = items.length ? Math.round(Math.min(0.8, compl / items.length * 0.8) * 100) : 0;
    const accLabel = accuracy >= 70 ? 'Mittel' : accuracy >= 40 ? 'Eingeschränkt' : 'Niedrig';

    const counts = {};
    for (const it of items) { const t = normType(it.t); counts[t] = (counts[t] || 0) + 1; }
    counts.special = rows.filter(r => r.v.flags.special).length;

    const top = rows.filter(r => r.v.total > 0).sort((a, b) => b.v.total - a.v.total || b.v.factorSum - a.v.factorSum);
    return {
      eur: round2(eur), vb: Math.round(rows.reduce((s, r) => s + r.v.baseVb, 0)),
      sizeFactor: sizeF, breakdown, tier, rated, total: items.length,
      accuracy, accLabel, counts, rows, top,
    };
  }

  return { itemValue, accountValue, normType, isCollab, basePrice, daysBetween };
});
