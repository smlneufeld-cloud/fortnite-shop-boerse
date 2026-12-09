// Einmalig: Shop-Historie aller Items von fortnite-api.com holen und die Item-Listen
// pro Tag (ab FROM) in data/backfill/raw.json speichern. Die Auswertung macht build.js.
const fs = require('fs');
const FROM = '2026-11-01';
(async () => {
  const r = await fetch('https://fortnite-api.com/v2/cosmetics?responseFlags=4');
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const { data } = await r.json();
  const items = {};
  for (const [kind, list] of Object.entries(data)) {
    if (!Array.isArray(list)) continue;
    for (const i of list) {
      const h = (i.shopHistory || []).map(d => String(d).slice(0, 10));
      if (!h.some(d => d >= FROM)) continue;
      items[i.id] = {
        kind, name: i.name || i.title || null, type: i.type?.value || null, rarity: i.rarity?.value || null,
        series: i.series?.value || null, set: i.set?.value || null, artist: i.artist || null,
        added: i.added ? String(i.added).slice(0, 10) : null,
        img: i.images?.icon || i.images?.smallIcon || i.images?.large || i.images?.small || i.albumArt || null,
        hist: [...new Set(h)].sort(),
      };
    }
  }
  fs.mkdirSync('data/backfill', { recursive: true });
  fs.writeFileSync('data/backfill/raw.json', JSON.stringify({ fetched: new Date().toISOString(), items }));
  console.log('Items mit Shop-Auftritten ab', FROM + ':', Object.keys(items).length);
})();
