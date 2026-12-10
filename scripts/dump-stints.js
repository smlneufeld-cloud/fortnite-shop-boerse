// TEMPORÄR (Entwicklung der Rückkehr-Prognose): holt die Shop-Historie und schreibt data/forecast/stints.json
'use strict';
const { loadItems, write } = require('./forecast/sources');
const { buildStints } = require('./forecast/stints');
(async () => {
  const today = new Date().toISOString().slice(0, 10);
  const { items } = await loadItems(today);
  const f = buildStints(items, today);
  write('data/forecast/stints.json', f);
  console.log('stints', Object.keys(f.items).length);
})().catch(e => { console.error(e); process.exit(1); });
