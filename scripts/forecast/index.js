// Shop Forecast Analyzer: alle Bausteine an einem Ort (für scripts/forecast.js und scripts/forecast-test.js)
//
//  util.js      Datum, Statistik, Konstanten, Mischen der Faktoren
//  daily.js     Items -> Tageswerte -> Tages-Score (0-100)
//  calendar.js  Feiertage, Fortnite-Events, Saisonstarts, Ferien-Merkmale
//  effects.js   Wie stark hängt die Shop-Qualität mit einem Merkmal zusammen (mit statistischer Absicherung)?
//  model.js     Die sechs Faktoren und ihre Prognose für einen Prognosetag
//  backtest.js  Prognosen für vergangene Tage, Fehler, optimierte Gewichte
//  recommendation.js  Token-Empfehlung: Chance auf einen deutlich besseren Tag innerhalb von 14 Tagen
//  accuracy.js  Treffsicherheit: Backtest-Prognosen und echte Prognosen nach Stufe, Zeitabstand, Jahr, Empfehlung
//  report.js    Inhalt von data/forecast/latest.json (Tage, Faktoren, Kalender, Verdict)
//  stints.js    Shop-Auftritte je Item (Cache data/forecast/stints.json)
//  returns.js   Rückkehr-Prognose je Item (wann kommt ein Item zurück?)
//  returns-report.js  Backtesting der Rückkehr-Prognose und Inhalt von data/forecast/returns.json
//  sources.js   Datenabruf (fortnite-api.com, OpenHolidays, Nager.Date) und Dateizugriffe
'use strict';
module.exports = {
  ...require('./util'),
  ...require('./daily'),
  ...require('./calendar'),
  ...require('./effects'),
  ...require('./model'),
  ...require('./recommendation'),
  ...require('./backtest'),
  ...require('./accuracy'),
};
