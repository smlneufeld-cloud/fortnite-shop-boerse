const H = { 'User-Agent': 'ShopTracker (github.com/smlneufeld-cloud/fortnite-shop-boerse)' };
(async () => {
  for (const u of ['https://fortnite.gg/cosmetics?id=Backpack_Amour', 'https://fortnite.gg/cosmetics?id=EID_DailyDose', 'https://fortnite.gg/shop-history', 'https://fortnite.gg/item-shop-history']) {
    try {
      const r = await fetch(u, { headers: H }); const t = await r.text();
      console.log('URL', u, r.status, t.length, (t.match(/<title>[^<]*/) || [''])[0]);
      for (const k of ['V-Bucks', '2026-12-0', 'Dec 1', 'Dec 01', '01/12', 'shop-history', 'Shop History', 'data-date']) {
        let i = -1, n = 0;
        while ((i = t.indexOf(k, i + 1)) >= 0 && n < 3) { console.log('  HIT', k, JSON.stringify(t.slice(Math.max(0, i - 250), i + 250))); n++; }
      }
    } catch (e) { console.log('ERR', u, e.message); }
  }
})();
