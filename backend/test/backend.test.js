// Tests für das Backend mit nachgebauter fortnite-api.com (kein Netz, kein echter Key nötig)
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { _clearMem } from '../src/lib/cache.js';
import { _reset } from '../src/lib/rateLimit.js';
import { validateName } from '../src/services/accountSearch.js';

const ENV = { FORTNITE_API_KEY: 'test-key', ALLOWED_ORIGINS: 'https://smlneufeld-cloud.github.io', RATE_LIMIT_PER_MINUTE: '5' };
const mode = (o) => ({ score: 1, wins: 10, kills: 300, deaths: 90, kd: 3.333, matches: 100, winRate: 10, minutesPlayed: 2000, lastModified: '2026-12-01T10:00:00Z', ...o });
const OK = { status: 200, data: { account: { id: 'abc123', name: 'Ninja' }, battlePass: { level: 87, progress: 40 }, image: null,
  stats: { all: { overall: mode({ matches: 300, wins: 30 }), solo: mode(), duo: mode(), squad: mode(), trio: null, ltm: null }, keyboardMouse: { overall: mode() }, gamepad: null, touch: null } } };

let calls = [];
function mockFetch(handler) {
  calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url, init }); return handler(url, init); };
}
const res = (status, body, headers) => new Response(JSON.stringify(body), { status, headers });
const get = (q, origin = 'https://smlneufeld-cloud.github.io', ip = '1.1.1.1') =>
  worker.fetch(new Request('https://w.example/api/account?' + q, { headers: { Origin: origin, 'CF-Connecting-IP': ip } }), ENV, { waitUntil() {} });

test.beforeEach(() => { _clearMem(); _reset(); });

test('Suche liefert normalisierte Statistiken und sendet den Key nur serverseitig', async () => {
  mockFetch(() => res(200, OK));
  const r = await get('name=ninja');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), 'https://smlneufeld-cloud.github.io');
  const j = await r.json();
  assert.equal(j.ok, true);
  assert.equal(j.account.name, 'Ninja');
  assert.equal(j.battlePass.level, 87);
  assert.equal(j.stats.overall.matches, 300);
  assert.equal(j.stats.trio, null);
  assert.deepEqual(j.inputs, ['keyboardMouse']);
  assert.equal(j.byInput.keyboardMouse.overall.matches, 100);
  assert.equal(j.byInput.gamepad, undefined);
  assert.equal(j.cached, false);
  assert.ok(!JSON.stringify(j).includes('test-key'), 'Key darf nie in der Antwort stehen');
  assert.equal(calls[0].init.headers.Authorization, 'test-key');
  assert.match(calls[0].url, /accountType=epic&timeWindow=lifetime&image=none/);
});

test('Zweite Suche kommt aus dem Cache (auch bei anderer Groß-/Kleinschreibung)', async () => {
  mockFetch(() => res(200, OK));
  await get('name=Ninja');
  const j = await (await get('name=NINJA')).json();
  assert.equal(j.cached, true);
  assert.equal(calls.length, 1);
});

test('Ungültige Namen werden ohne API-Aufruf abgelehnt', async () => {
  mockFetch(() => res(200, OK));
  for (const n of ['ab', '<script>', 'x'.repeat(40), '', 'a/b']) {
    const r = await get('name=' + encodeURIComponent(n));
    assert.equal(r.status, 400, n);
    assert.equal((await r.json()).error.code, 'INVALID_USERNAME');
  }
  assert.equal(calls.length, 0);
  assert.equal(validateName('  Jörg  Müller '), 'Jörg Müller');
});

test('Fehler der Quelle werden übersetzt', async () => {
  const cases = [
    [404, { status: 404, error: 'the requested account does not exist' }, 404, 'ACCOUNT_NOT_FOUND'],
    [404, { status: 404, error: 'the requested account has no stats' }, 404, 'NO_STATS'],
    [403, { status: 403, error: "the requested account's stats are not public" }, 403, 'STATS_PRIVATE'],
    [429, { status: 429, error: 'rate limited' }, 429, 'RATE_LIMITED'],
    [401, { status: 401, error: 'invalid api key' }, 503, 'NOT_CONFIGURED'],
    [503, { status: 503 }, 502, 'SOURCE_OFFLINE'],
  ];
  for (const [up, body, st, code] of cases) {
    _clearMem(); _reset();
    mockFetch(() => res(up, body));
    const r = await get('name=Someone' + up + code.length);
    assert.equal(r.status, st, code);
    assert.equal((await r.json()).error.code, code);
  }
});

test('Netzwerkfehler → Datenquelle offline (mit einem Wiederholversuch)', async () => {
  mockFetch(() => { throw new TypeError('network'); });
  const r = await get('name=Offline');
  assert.equal(r.status, 504);
  assert.equal((await r.json()).error.code, 'SOURCE_OFFLINE');
  assert.equal(calls.length, 2);
});

test('Nicht gefunden wird kurz gecacht', async () => {
  mockFetch(() => res(404, { status: 404, error: 'the requested account does not exist' }));
  await get('name=Ghost');
  const r = await get('name=ghost');
  assert.equal(r.status, 404);
  assert.equal(calls.length, 1);
});

test('Ohne API-Key: klare Meldung, kein Aufruf', async () => {
  mockFetch(() => res(200, OK));
  const r = await worker.fetch(new Request('https://w.example/api/account?name=Ninja'), {}, {});
  assert.equal(r.status, 503);
  assert.equal((await r.json()).error.code, 'NOT_CONFIGURED');
  assert.equal(calls.length, 0);
  const h = await (await worker.fetch(new Request('https://w.example/api/health'), {}, {})).json();
  assert.equal(h.statsConfigured, false);
});

test('Limit pro IP greift', async () => {
  mockFetch(() => res(200, OK));
  for (let k = 0; k < 5; k++) assert.equal((await get('name=Player' + k + 'x')).status, 200);
  const r = await get('name=Player9x');
  assert.equal(r.status, 429);
  assert.ok(Number(r.headers.get('Retry-After')) > 0);
});

test('Fremde Seiten bekommen keinen CORS-Header', async () => {
  mockFetch(() => res(200, OK));
  const r = await get('name=Ninja', 'https://evil.example');
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), null);
});
