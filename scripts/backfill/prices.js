// Test: liefert FortniteAPI.io echte Preise für die Items der nachgebauten Tage?
const KEY = process.env.FORTNITEAPI_IO_KEY;
if (!KEY) { console.log('Kein FORTNITEAPI_IO_KEY gesetzt, nichts zu tun.'); process.exit(0); }
const get = async u => { const r = await fetch(u, { headers: { Authorization: KEY } }); const t = await r.text(); return { s: r.status, t }; };
(async () => {
  const l = await get('https://fortniteapi.io/v2/items/list?lang=en');
  console.log('LIST', l.s, l.t.length);
  try {
    const j = JSON.parse(l.t); const items = j.items || [];
    console.log('KEYS', Object.keys(j).join(','), 'n', items.length, 'itemkeys', Object.keys(items[0] || {}).join(','));
    const ex = items.find(i => i.id === 'Character_MowerSeemRide') || items.find(i => (i.shopHistory || []).length);
    console.log('SAMPLE', JSON.stringify(ex).slice(0, 2500));
    const types = {}; for (const i of items) { const t = i.type?.id || i.type; types[t] = (types[t] || 0) + 1; }
    console.log('TYPES', JSON.stringify(types));
  } catch (e) { console.log('parse', e.message, l.t.slice(0, 300)); }
  for (const u of ['https://fortniteapi.io/v2/shop?lang=en&date=2026-12-01', 'https://fortniteapi.io/v1/shop/previous?lang=en', 'https://fortniteapi.io/v2/shop/history?lang=en']) {
    const r = await get(u); console.log('URL', u, r.s, r.t.length, r.t.slice(0, 600).replace(/\s+/g, ' '));
  }
})();
