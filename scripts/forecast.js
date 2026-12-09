// Shop Forecast Analyzer: holt die Daten, rechnet die Prognose (Bausteine in scripts/forecast/) und schreibt
//  data/forecast/latest.json    alles, was die Seite forecast.html anzeigt
//  data/forecast/daily.json     Tageswerte aller bisherigen Shops (Cache, falls die API einmal ausfällt)
//  data/forecast/holidays.json  Ferien und Feiertage (Cache, vergangene Jahre werden nie neu geladen)
//  data/forecast/log.json       eine Zeile pro Tag mit der damaligen Prognose (für den späteren Echt-Vergleich)
// Läuft im Workflow nach scripts/update.js. Ein zweiter Lauf am selben Tag macht nichts (keine unnötigen API-Aufrufe),
// außer mit --force.
'use strict';
const fs = require('fs');
const { ds, r1, isDate, DEFAULT_WEIGHTS, normW, buildDaily, scoreSeries, makeSeries, deriveMeta, sectionHits, holidayFeatures, backtest } = require('./forecast/index');
const { read, write, loadItems, loadHolidays } = require('./forecast/sources');
const { buildReport } = require('./forecast/report');

const DIR = 'data/forecast';
const FILES = {
  config: DIR + '/config.json', latest: DIR + '/latest.json', daily: DIR + '/daily.json',
  holidays: DIR + '/holidays.json', log: DIR + '/log.json', shop: 'data/shop.json',
};
const TODAY = new Date().toISOString().slice(0, 10);
const FORCE = process.argv.includes('--force');

function loadConfig() {
  const cfg = { weights: DEFAULT_WEIGHTS, optimize: true, hitTolerance: null, events: [], ...read(FILES.config, {}) };
  // Von Hand eingetragene Events nur mit gültigen Daten übernehmen
  cfg.manualEvents = (Array.isArray(cfg.events) ? cfg.events : [])
    .filter(e => e && isDate(e.start) && isDate(e.end) && e.end >= e.start);
  return cfg;
}

// Tageswerte frisch aus der API, sonst aus dem Cache. null, wenn es gar keine Daten gibt.
async function loadDaily(sections) {
  try {
    const { items, count, withHist } = await loadItems(TODAY);
    const daily = buildDaily(items, TODAY), meta = deriveMeta(items, TODAY, sections);
    write(FILES.daily, { v: 1, generated: TODAY, ...daily, meta });
    return { daily, meta, source: { api: 'fortnite-api.com /v2/cosmetics/br (shopHistory)', items: count, itemsWithHistory: withHist, fresh: true } };
  } catch (e) {
    console.warn('Item-Historie nicht abrufbar: ' + e.message + '. Nutze den gespeicherten Stand.');
    const cached = read(FILES.daily, null);
    if (!cached || !Array.isArray(cached.raw)) return { error: e };
    const [y, m, d] = cached.generated.split('-');
    const meta = { ...cached.meta, sectionHits: sectionHits(sections) };   // Shop-Abschnitte sind immer von heute
    return { daily: cached, meta, source: { api: `gespeicherter Stand vom ${d}.${m}.${y}`, fresh: false, error: e.message } };
  }
}

async function main() {
  fs.mkdirSync(DIR, { recursive: true });
  const cfg = loadConfig();
  const prev = read(FILES.latest, null);
  if (!FORCE && prev && prev.dataDate === TODAY) { console.log('Prognose für heute existiert schon, nichts zu tun.'); return; }

  const shop = read(FILES.shop, {});
  const sections = [...new Set((shop.offers || []).map(o => o.section).filter(Boolean))];
  const { daily, meta, source, error } = await loadDaily(sections);
  if (!daily) {
    if (!prev) write(FILES.latest, { status: 'error', generated: new Date().toISOString(), message: 'Noch keine Item-Historie verfügbar: ' + error.message }, true);
    return;
  }

  daily.score = scoreSeries(daily.raw);
  const S = makeSeries(daily);
  let o = S.L - 1;                                         // letzter Tag mit Score = Prognosetag
  while (o >= 0 && S.score[o] === null) o--;
  if (o < 0) throw new Error('Keine bewertbaren Tage');
  const dataDate = ds(S.num(o));
  const firstYear = Number(ds(S.num(S.score.findIndex(x => x !== null))).slice(0, 4));
  const hol = await loadHolidays(FILES.holidays, firstYear, TODAY);
  const ctx = { meta, hf: holidayFeatures(hol), daily, manualEvents: cfg.manualEvents };

  const bt = backtest(S, ctx, cfg);
  const log = read(FILES.log, []).filter(x => x.d !== dataDate);
  const { report: out, total } = buildReport({ S, o, ctx, daily, cfg, bt, source, hol, log });
  write(FILES.latest, out, true);

  log.push({ d: dataDate, s: r1(total), c: out.confidence, seg: out.segments.map(s => s.score), t: out.today.score });
  log.sort((a, b) => a.d.localeCompare(b.d));
  write(FILES.log, log.slice(-400));

  const weights = bt && !bt.insufficient ? bt.weights.active : normW(cfg.weights);
  const btText = !bt ? '–' : bt.insufficient ? 'zu wenig Daten' : `${bt.nEval} Prognosen, MAE ${bt.mae} (naiv ${bt.maeNaive})`;
  console.log(`Forecast ${dataDate}: ${out.score}/100 ${out.band}, Sicherheit ${out.confidence} %, Backtesting ${btText}`);
  console.log('Gewichte aktiv:', Object.entries(weights).map(([k, x]) => k + ' ' + Math.round(x * 100) + '%').join(', '),
    bt && bt.weights ? `(optimiert: ${bt.weights.usedOptimized ? 'ja' : 'nein'})` : '');
}

main().catch(e => { console.error('Forecast-Fehler: ' + (e.stack || e.message)); process.exitCode = 1; });
