// Tests für die Account-Bewertung: node scripts/tracker/value-test.js
'use strict';
const assert = require('assert/strict');
const path = require('path');
const V = require('./value.js');
const cfg = require(path.join(__dirname, '../../data/tracker/value-config.json'));
const T = '2026-12-10';

const plain = { id: 'a', n: 'Normal', t: 'outfit', r: 'rare', iv: 30, sd: 40, sa: 20, f: '2024-01-01', l: '2026-11-01' };
const og = { id: 'b', n: 'OG', t: 'outfit', r: 'legendary', iv: 1, sd: 0 };
const collab = { id: 'c', n: 'Held', t: 'outfit', r: 'marvel', s: 'MARVEL-REIHE', iv: 33, sd: 10, sa: 2, f: '2025-02-14', l: '2025-03-01' };
const def = { id: 'd', n: 'Rekrut', t: 'outfit', r: 'common', iv: 1, sd: 0 };
const bag = { id: 'e', n: 'Tasche', t: 'backpack', r: 'epic', sd: 0 };
const unknown = { id: 'f', n: 'Ohne Daten', t: 'outfit', r: 'epic' };

// Einzelwerte
const vp = V.itemValue(plain, cfg, T);
assert.equal(vp.baseVb, 1200);
assert.equal(vp.parts.length, 0);
assert.ok(Math.abs(vp.total - 1200 * cfg.eurPerVbuck) < 1e-9);

const vo = V.itemValue(og, cfg, T);
assert.ok(vo.flags.og && vo.flags.never, 'OG + nie im Shop');
assert.equal(vo.relevance, 'Sehr hoch');

const vc = V.itemValue(collab, cfg, T);
assert.ok(vc.flags.collab);
assert.ok(vc.parts.some(p => p.key === 'absent'), 'seit über einem Jahr weg');
assert.ok(vc.parts.some(p => p.key === 'few'));

assert.equal(V.itemValue(def, cfg, T).total, 0, 'Standard-Skin ist nichts wert');
assert.ok(!V.itemValue(bag, cfg, T).flags.never, 'Rückenschmuck ohne Historie zählt nicht als exklusiv');
const vu = V.itemValue(unknown, cfg, T);
assert.ok(!vu.flags.never, 'ohne Shop-Daten nichts behaupten');
assert.ok(vu.completeness < 1);

// Gesamtwert: Aufschlüsselung muss genau die Summe ergeben
const acc = V.accountValue([plain, og, collab, def, bag, unknown], cfg, T);
const sumParts = acc.breakdown.reduce((s, b) => s + b.eur, 0);
assert.ok(Math.abs(sumParts - acc.eur) < 0.05, 'Teile = Summe');
assert.ok(Math.abs(acc.breakdown.reduce((s, b) => s + b.pct, 0) - 100) < 0.01);
assert.equal(acc.rated, 5);
assert.equal(acc.counts.outfit, 5);
assert.equal(acc.top[0].item.id, 'b', 'OG-Skin ganz oben');
assert.ok(acc.accuracy <= 80);

// Leerer Spind
const empty = V.accountValue([], cfg, T);
assert.equal(empty.eur, 0);
assert.equal(empty.tier, 'Starter');
assert.equal(empty.accuracy, 0);

// Sammlungsgröße: 250 bewertete Items → +10 % (Maximum)
const many = Array.from({ length: 260 }, (_, k) => ({ ...plain, id: 'x' + k }));
assert.equal(V.accountValue(many, cfg, T).sizeFactor, 0.1);

console.log('Bewertung: alle Tests bestanden. Beispiel:', acc.eur.toFixed(2), '€,', acc.tier, ', Genauigkeit', acc.accuracy + ' %');
