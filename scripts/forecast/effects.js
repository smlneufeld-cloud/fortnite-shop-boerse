// Wie stark hängt die Shop-Qualität mit einem Merkmal (Feiertag, Ferien) oder einem Zeitfenster (Event) zusammen?
// Pro Jahr wird ein Unterschied gemessen; über die Jahre entsteht daraus ein Mittelwert mit t-Wert. Nur ein
// statistisch belegter Unterschied fließt voll in die Prognose ein, ein unsicherer anteilig, ein zufälliger gar nicht.
'use strict';
const { ds, mean, sdev, clamp, r1 } = require('./util');

// Kritischer t-Wert (zweiseitig 95 %) je Freiheitsgrad
const T_CRIT = [null, 12.71, 4.30, 3.18, 2.78, 2.57, 2.45, 2.36, 2.31, 2.26, 2.23];
const tCrit = df => df < 1 ? Infinity : df <= 10 ? T_CRIT[df] : df <= 20 ? 2.09 : df <= 60 ? 2.0 : 1.96;
// Schrumpfung: bei |t| <= 1 zählt der Effekt gar nicht, ab dem kritischen Wert voll, dazwischen anteilig
const shrinkF = (t, crit) => clamp((Math.abs(t) - 1) / (crit - 1), 0, 1);

// Aus den Unterschieden pro Jahr: Effekt, t-Wert, Anzahl Vergleiche und der geschrumpfte Effekt für die Prognose
function shrinkStats(deltas) {
  const n = deltas.length, eff = mean(deltas);
  if (n < 2) return { effect: r1(eff), t: null, n, crit: null, shrunk: 0 };
  const se = sdev(deltas) / Math.sqrt(n);
  const t = se > 1e-9 ? eff / se : (Math.abs(eff) > 1e-9 ? Math.sign(eff) * 99 : 0);
  const crit = tCrit(n - 1);
  return { effect: r1(eff), t: r1(t), n, crit, shrunk: eff * shrinkF(t, crit) };
}

// Merkmal pro Tag (z. B. "Feiertag"): Mittel an Merkmalstagen minus Mittel an Kontrolltagen. Kontrolltage sind Tage
// ohne Merkmal, höchstens `ctrl` Tage vom nächsten Merkmalstag entfernt. Gruppiert wird nach dem Jahr dieses
// nächsten Merkmalstags. Nur Tage bis o (Prognosetag) zählen.
function featureEffect(S, o, test, years = 5, ctrl = 28) {
  const lo = Math.max(0, o - years * 365), len = o - lo + 1;
  // 1 = Merkmal, 0 = kein Merkmal, -1 = keine Daten für das Jahr
  const flag = new Int8Array(len);
  for (let k = 0; k < len; k++) { const v = test(S.num(lo + k)); flag[k] = v === null ? -1 : v ? 1 : 0; }

  // nächster Merkmalstag vor bzw. nach jedem Tag
  const prev = new Int32Array(len), next = new Int32Array(len);
  for (let k = 0, last = -1; k < len; k++) { if (flag[k] === 1) last = k; prev[k] = last; }
  for (let k = len - 1, last = -1; k >= 0; k--) { if (flag[k] === 1) last = k; next[k] = last; }
  const nearest = k => {
    if (prev[k] < 0) return next[k];
    if (next[k] >= 0 && next[k] - k < k - prev[k]) return next[k];
    return prev[k];
  };

  const groups = new Map();                 // Jahr -> { a: Merkmalstage, b: Kontrolltage }
  for (let k = 0; k < len; k++) {
    const s = S.score[lo + k], near = nearest(k);
    if (s === null || flag[k] < 0 || near < 0) continue;
    if (flag[k] === 0 && Math.abs(k - near) > ctrl) continue;
    const year = Number(ds(S.num(lo + near) + 10).slice(0, 4));   // +10 Tage: Silvester zählt zum neuen Jahr
    const g = groups.get(year) || { a: [], b: [] };
    (flag[k] === 1 ? g.a : g.b).push(s);
    groups.set(year, g);
  }
  const deltas = [];
  for (const g of groups.values()) if (g.a.length >= 1 && g.b.length >= 5) deltas.push(mean(g.a) - mean(g.b));
  return shrinkStats(deltas);
}

// Zeitfenster (z. B. ein Event): Fenster-Mittel minus Mittel der Wochen davor und danach (6-35 Tage Abstand).
// Nur abgeschlossene Fenster, deren Kontrollzeit vor o liegt.
function windowEffect(S, o, wins) {
  const deltas = [];
  for (const [a, b] of wins) {
    const ia = S.idx(a), ib = S.idx(b);
    if (ib + 35 > o || ia - 35 < 0) continue;
    const inWin = S.meanR(ia, ib, o), cnt = S.cntR(ia, ib, o);
    const pre = S.meanR(ia - 35, ia - 6, o), post = S.meanR(ib + 6, ib + 35, o);
    const ctl = pre !== null && post !== null ? (pre + post) / 2 : pre ?? post;
    if (inWin === null || ctl === null || cnt < Math.min(3, ib - ia + 1)) continue;
    deltas.push(inWin - ctl);
  }
  return shrinkStats(deltas);
}

module.exports = { tCrit, shrinkF, shrinkStats, featureEffect, windowEffect };
