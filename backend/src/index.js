// Fortnite Account Tracker – Backend (Cloudflare Worker)
//
// GET /api/health                           → Status, ob der API-Key eingerichtet ist
// GET /api/account?name=&platform=&window=  → Account + Statistiken (normalisiert, gecacht)
//
// Inventar fremder Accounts gibt es bei keiner offiziellen/autorisierten API; dieses Backend
// liefert deshalb nur Account und Statistiken.
import { ApiError, ERR, corsHeaders, json, errorBody } from './lib/http.js';
import { cacheGet, cachePut } from './lib/cache.js';
import { allow } from './lib/rateLimit.js';
import { parseQuery, cacheKey } from './services/accountSearch.js';
import { fetchStats, SOURCE } from './services/stats.js';

const VERSION = '1.0.0';
// Standardwerte, falls wrangler.toml [vars] nichts vorgibt
const DEFAULT_TTL_OK_SEC = 600;
const DEFAULT_TTL_MISS_SEC = 120;
const DEFAULT_RATE_PER_MINUTE = 20;
const RATE_WINDOW_SEC = 60;
// Diese Fehler werden kurz gemerkt, damit wiederholte Suchen das Kontingent nicht aufbrauchen
const CACHED_ERRORS = [ERR.ACCOUNT_NOT_FOUND, ERR.STATS_PRIVATE, ERR.NO_STATS];

async function handleAccount(request, env, ctx, url) {
  const q = parseQuery(url);
  const key = cacheKey(q);
  const ttlOk = Number(env.CACHE_TTL_SECONDS) || DEFAULT_TTL_OK_SEC;
  const ttlMiss = Number(env.CACHE_TTL_MISS_SECONDS) || DEFAULT_TTL_MISS_SEC;

  const hit = await cacheGet(key);
  if (hit) {
    if (hit.error) throw new ApiError(hit.error.code, hit.error.status, hit.error.message);
    return { ...hit, cached: true };
  }

  // Nur echte Anfragen an die Quelle zählen gegen das Limit pro IP
  const ip = request.headers.get('CF-Connecting-IP') || 'local';
  const rl = allow(ip, Number(env.RATE_LIMIT_PER_MINUTE) || DEFAULT_RATE_PER_MINUTE, RATE_WINDOW_SEC);
  if (!rl.ok) throw new ApiError(ERR.RATE_LIMITED, 429, 'Zu viele Suchen in kurzer Zeit, bitte kurz warten.', { retryAfter: rl.retryAfter });

  try {
    const data = await fetchStats(env, q);
    const out = { ok: true, ...data, source: SOURCE, fetchedAt: new Date().toISOString() };
    await cachePut(key, out, ttlOk, ctx);
    return { ...out, cached: false };
  } catch (e) {
    if (e instanceof ApiError && CACHED_ERRORS.includes(e.code)) {
      await cachePut(key, { error: { code: e.code, status: e.status, message: e.message } }, ttlMiss, ctx);
    }
    throw e;
  }
}

export default {
  async fetch(request, env, ctx) {
    const cors = corsHeaders(request, env);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const url = new URL(request.url);
    try {
      if (request.method !== 'GET') throw new ApiError(ERR.METHOD_NOT_ALLOWED, 405, 'Nur GET erlaubt.');
      if (url.pathname === '/api/health') {
        return json({ ok: true, version: VERSION, statsConfigured: !!env.FORTNITE_API_KEY, time: new Date().toISOString() }, 200, cors);
      }
      if (url.pathname === '/api/account') {
        const body = await handleAccount(request, env, ctx, url);
        return json(body, 200, cors);
      }
      throw new ApiError(ERR.NOT_FOUND, 404, 'Unbekannter Pfad.');
    } catch (e) {
      const { status, body } = errorBody(e);
      const h = { ...cors };
      if (body.error.retryAfter) h['Retry-After'] = String(body.error.retryAfter);
      if (!(e instanceof ApiError)) console.error('Unerwarteter Fehler', e && e.stack || e);
      return json(body, status, h);
    }
  },
};
