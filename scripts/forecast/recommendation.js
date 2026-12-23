// Token-Empfehlung: Lohnt es sich zu warten? Entscheidend ist, wie oft im letzten Jahr innerhalb von 14 Tagen ein
// deutlich besserer Tag als heute kam. Die 14-Tage-Prognose fließt bewusst nicht ein: Sie sagt den Durchschnitt der
// nächsten Tage voraus, beim Warten zählt aber der beste Tag, und im Backtesting hat sie die Empfehlung verschlechtert.
'use strict';
const { H, share } = require('./util');

const BETTER = 10;           // so viele Punkte muss ein späterer Tag besser sein, damit sich Abwarten gelohnt hat
const MIN_WINDOWS = 60;      // so viele abgeschlossene 14-Tage-Fenster braucht es für eine Aussage

// Bester Tag in jedem 14-Tage-Fenster des letzten Jahres, das am Tag o schon vorbei war (kein Blick in die Zukunft)
function bestDays(S, o) {
  const best = [];
  for (let i = Math.max(0, o - 364); i + H <= o; i++) {
    const v = S.score.slice(i + 1, i + H + 1).filter(x => x !== null);
    if (v.length >= 10) best.push(Math.max(...v));
  }
  return best;
}

// Anteil (0..1) der Fenster mit einem mindestens BETTER Punkte besseren Tag als `today`; null bei zu wenig Daten
function chanceOfBetter(best, today) {
  return today === null || best.length < MIN_WINDOWS ? null : share(best, x => x >= today + BETTER);
}

// 0 JETZT EINLÖSEN, 1 EHER EINLÖSEN, 2 ABWARTEN, 3 DEFINITIV ABWARTEN (null = keine Aussage möglich)
function recommendationIndex(chance) {
  if (chance === null) return null;
  if (chance >= 0.9) return 3;
  if (chance >= 0.5) return 2;
  return chance >= 0.2 ? 1 : 0;
}

// Ab diesem Tageswert lautet die Empfehlung "einlösen"
function redeemFrom(best) {
  if (best.length < MIN_WINDOWS) return null;
  let t = 0;
  while (recommendationIndex(chanceOfBetter(best, t)) >= 2) t++;
  return t;
}

module.exports = { BETTER, bestDays, chanceOfBetter, recommendationIndex, redeemFrom };
