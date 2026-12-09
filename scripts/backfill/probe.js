// Einmaliger Test: welche Quellen liefern vergangene Shops?
const get = async (u, opt = {}) => { try { const r = await fetch(u, { headers: { 'User-Agent': 'ShopTracker (github.com/smlneufeld-cloud/fortnite-shop-boerse)', ...(opt.h||{}) } }); const t = await r.text(); return { s: r.status, t }; } catch (e) { return { s: 0, t: e.message }; } };
(async () => {
  const c = await get('https://fortnite-api.com/v2/cosmetics?responseFlags=4');
  try {
    const d = JSON.parse(c.t).data;
    for (const [k, v] of Object.entries(d)) {
      const arr = Array.isArray(v) ? v : (v && Array.isArray(v.items) ? v.items : []);
      const wh = arr.filter(i => Array.isArray(i.shopHistory));
      const inRange = arr.filter(i => (i.shopHistory || []).some(x => x >= '2026-11-30' && x < '2026-12-08'));
      console.log('TYPE', k, arr.length, 'withHist', wh.length, 'inRange', inRange.length, 'keys', Object.keys(arr[0] || {}).join(','));
      if (inRange[0]) console.log('SAMPLE', k, JSON.stringify(inRange[0]).slice(0, 1500));
    }
    const br = d.br || [];
    for (const day of ['2026-11-30','2026-12-01','2026-12-02','2026-12-03','2026-12-04','2026-12-05','2026-12-06','2026-12-07','2026-12-08'])
      console.log('DAY', day, Object.values(d).flatMap(v => Array.isArray(v) ? v : []).filter(i => (i.shopHistory||[]).some(x => String(x).slice(0,10) === day)).length);
  } catch (e) { console.log('cosmetics err', c.s, e.message, c.t.slice(0, 300)); }
  for (const u of ['https://fortnite.gg/shop?date=2026-12-01', 'https://fortnite.gg/shop?date=2026-11-30', 'https://fnbr.co/shop/2026-12-01', 'https://fortnite.gg/shop', 'https://www.theclick.gg/fortnite-item-shop/2026-12-01/']) {
    const r = await get(u);
    const names = [...r.t.matchAll(/fn-item-name['"]>([^<]*)</g)].map(m => m[1]);
    console.log('URL', u, r.s, r.t.length, 'items', names.length, names.slice(0, 8).join(' | '), '::', (r.t.match(/<title>[^<]*/)||[''])[0]);
  }
})();
