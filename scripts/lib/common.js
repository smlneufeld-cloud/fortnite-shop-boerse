// Gemeinsame Bausteine der Node-Skripte (update.js, items.js, forecast/): Dateien, Netz, Datum, Item-Erkennung.
'use strict';
const fs = require('fs');

/* ---------- Dateien */
// JSON-Datei lesen; fehlt sie oder ist sie kaputt, gilt der Ersatzwert
function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
// JSON-Datei schreiben; pretty = mit Einrückung (eine Stelle), sonst kompakt
function writeJson(file, value, pretty) {
  fs.writeFileSync(file, JSON.stringify(value, null, pretty ? 1 : 0));
}

/* ---------- Netz */
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// JSON abrufen mit Zeitlimit und Wiederholungen. Die Pause vor dem k-ten neuen Versuch ist backoffMs * k.
async function fetchJson(url, { timeout = 60000, retries = 2, backoffMs = 2000 } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const abort = new AbortController(), timer = setTimeout(() => abort.abort(), timeout);
    try {
      const res = await fetch(url, { signal: abort.signal, headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.json();
    } catch (e) {
      lastError = e;
      if (attempt < retries) await sleep(backoffMs * (attempt + 1));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError;
}

/* ---------- Datum */
const DAY_MS = 864e5;
const todayUtc = () => new Date().toISOString().slice(0, 10);    // "2026-12-10"
const isDate = s => /^\d{4}-\d\d-\d\d$/.test(s || '');
const dateOnly = d => String(d).slice(0, 10);                     // "2026-12-10T00:00:00Z" -> "2026-12-10"

/* ---------- Items */
// Kollaborationen und Icon-Serie erkennt man an der Item-Reihe (series)
const COLLAB_SERIES = /icon|marvel|\bdc\b|star wars|gaming legends|lego/i;

module.exports = { readJson, writeJson, sleep, fetchJson, DAY_MS, todayUtc, isDate, dateOnly, COLLAB_SERIES };
