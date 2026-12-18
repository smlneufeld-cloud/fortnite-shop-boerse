// Shop Forecast Analyzer: holt die Daten, rechnet die Prognose (Bausteine in scripts/forecast/) und schreibt
//  data/forecast/latest.json    alles, was die Seite forecast.html anzeigt
//  data/forecast/daily.json     Tageswerte aller bisherigen Shops (Cache, falls die API einmal ausfällt)
//  data/forecast/holidays.json  Ferien und Feiertage (Cache, vergangene Jahre werden nie neu geladen)
//  data/forecast/log.json       eine Zeile pro Tag mit der damaligen Prognose (für den späteren Echt-Vergleich)
//  data/forecast/returns.json   Rückkehr-Prognose je Item (wann kommt ein Item wahrscheinlich zurück?) mit Backtesting
//  data/forecast/stints.json    Shop-Auftritte je Item (Cache für die Rückkehr-Prognose)
// Läuft im Workflow nach scripts/update.js. Ein zweiter Lauf am selben Tag macht nichts (keine unnötigen API-Aufrufe),
// außer mit --force.
'use strict';
const fs = require('fs');
const { ds, r1, isDate, DEFAULT_WEIGHTS, normW, buildDaily, scoreSeries, makeSeries, deriveMeta, sectionHits, deriveLiveRuns, holidayFeatures, backtest } = require('./forecast/index');
const { read, write, loadItems, loadHolidays } = require('./forecast/sources');
const { buildReport, FORECAST_VERSION } = require('./forecast/report');
const { buildStints, decodeStints } = require('./forecast/stints');
const R = require('./forecast/returns');
const { backtestReturns, buildReturns } = require('./forecast/returns-report');

const DIR = 'data/forecast';
const FILES = {
  config: DIR + '/config.json', latest: DIR + '/latest.json', daily: DIR + '/daily.json',
  holidays: DIR + '/holidays.json', log: DIR + '/log.json', shop: 'data/shop.json',
  returns: DIR + '/returns.json', stints: DIR + '/stints.json', items: 'data/items.json',
};
const TODAY = new Date().toISOString().slice(0, 10);
const FORCE = process.argv.includes('--force');

function loadConfig() {
  const cfg = { weights: DEFAULT_WEIGHTS, optimize: true, hitTolerance: null, events: [], ...read(FILES.config, {}) };
  // Von Hand eingetragene Events nur mit gültigen Daten übernehmen
  cfg.manualEvents = (Array.isArray(cfg.events) ? cfg.events : [])
    .filter(e => e && isDate(e.start) && isDate(e.end) && e.end >= e.start);
  // Offizielles Saisonende (Battle Pass); ungültige Angaben werden ignoriert
  const se = cfg.season || {};
  cfg.season = isDate(se.end) && (!se.start || isDate(se.start)) ? se : null;
  return cfg;
}

// Shop-Abschnitte der letzten 120 Tage aus dem eigenen Archiv (data/days): daran erkennt der Forecast laufende Events
function loadArchive() {
  try {
    const files = fs.readdirSync('data/days').filter(f => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().slice(-120);
    return files.map(f => {
      const day = read('data/days/' + f, {});
      return { date: f.slice(0, 10), sections: [...new Set((day.offers || []).map(x => x.s).filter(Boolean))] };
    });
  } catch (e) { console.warn('Shop-Archiv nicht lesbar: ' + e.message); return []; }
}

// Tageswerte frisch aus der API, sonst aus dem Cache. null, wenn es gar keine Daten gibt.
async function loadDaily(sections) {
  try {
    const { items, count, withHist } = await loadItems(TODAY);
    const daily = buildDaily(items, TODAY), meta = deriveMeta(items, TODAY, sections);
    write(FILES.daily, { v: 1, generated: TODAY, ...daily, meta });
    try { write(FILES.stints, buildStints(items, TODAY)); }               // eigener Fehler: Tageswerte bleiben frisch
    catch (e) { console.warn('Auftritte nicht gespeichert: ' + e.message); }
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

// Rückkehr-Prognose je Item. Läuft für sich: Ein Fehler hier hält den Tages-Forecast nicht auf.
function runReturns(source) {
  try {
    const file = read(FILES.stints, null);
    if (!file || !file.items) throw new Error('keine Auftritte gespeichert');
    const stints = decodeStints(file);
    const meta = new Map((read(FILES.items, {}).items || []).map(i => [i.id, i]));
    const items = R.prepare(stints, meta);
    let T = 0;
    for (const it of items) T = Math.max(T, it.st[it.st.length - 1].e);   // letzter Tag mit Shop-Daten
    const t0 = Date.now();
    const bt = backtestReturns(items, T);
    const out = buildReturns(items, meta, T, bt, { api: source.api, stints: file.generated, fresh: !!source.fresh && file.generated === TODAY });
    write(FILES.returns, out);
    const b30 = bt.horizons[30];
    console.log(`Rückkehr-Prognose ${out.dataDate}: ${out.listed} Items, Verlässlichkeit ${out.level}` +
      (b30 ? `, 30 Tage Skill ${b30.skill} %` : '') + (bt.topWeek ? `, Top ${bt.topWeek.size} Woche ${bt.topWeek.hits} Treffer (Zufall ${bt.topWeek.random})` : '') +
      ` (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
  } catch (e) {
    console.warn('Rückkehr-Prognose fehlgeschlagen: ' + (e.stack || e.message));
  }
}

async function main() {
  fs.mkdirSync(DIR, { recursive: true });
  const cfg = loadConfig();
  const prev = read(FILES.latest, null);
  if (!FORCE && prev && prev.dataDate === TODAY && prev.version === FORECAST_VERSION) {
    // Rückkehr-Prognose beim ersten Lauf fehlgeschlagen? Dann jetzt nachholen (braucht keinen API-Aufruf).
    const ret = read(FILES.returns, null);
    const st = read(FILES.stints, null);
    if ((!ret || ret.dataDate !== TODAY) && st && st.generated === TODAY) { console.log('Prognose für heute existiert schon, hole die Rückkehr-Prognose nach.'); runReturns(prev.source || {}); }
    else console.log('Prognose für heute existiert schon, nichts zu tun.');
    return;
  }

  const shop = read(FILES.shop, {});
  const sections = [...new Set((shop.offers || []).map(o => o.section).filter(Boolean))];
  const { daily, meta, source, error } = await loadDaily(sections);
  if (meta) meta.liveRuns = deriveLiveRuns([...loadArchive(), { date: TODAY, sections }]);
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
  const ctx = { meta, hf: holidayFeatures(hol), daily, manualEvents: cfg.manualEvents, season: cfg.season };

  const bt = backtest(S, ctx, cfg);
  const log = read(FILES.log, []).filter(x => x.d !== dataDate);
  const { report: out, total } = buildReport({ S, o, ctx, daily, cfg, bt, source, hol, log });
  write(FILES.latest, out, true);

  log.push({ d: dataDate, s: r1(total), c: out.confidence, seg: out.segments.map(s => s.score), t: out.today.score });
  log.sort((a, b) => a.d.localeCompare(b.d));
  write(FILES.log, log.slice(-400));
  runReturns(source);

  const weights = bt && !bt.insufficient ? bt.weights.active : normW(cfg.weights);
  const btText = !bt ? '–' : bt.insufficient ? 'zu wenig Daten' : `${bt.nEval} Prognosen, MAE ${bt.mae} (naiv ${bt.maeNaive})`;
  console.log(`Forecast ${dataDate}: ${out.score}/100 ${out.band}, Sicherheit ${out.confidence} %, Backtesting ${btText}`);
  console.log('Gewichte aktiv:', Object.entries(weights).map(([k, x]) => k + ' ' + Math.round(x * 100) + '%').join(', '),
    bt && bt.weights ? `(optimiert: ${bt.weights.usedOptimized ? 'ja' : 'nein'})` : '');
}

main().catch(e => { console.error('Forecast-Fehler: ' + (e.stack || e.message)); process.exitCode = 1; });
