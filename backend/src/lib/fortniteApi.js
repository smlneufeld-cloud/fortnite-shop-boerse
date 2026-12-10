// API Integration Layer: alle Aufrufe an fortnite-api.com laufen hier durch.
// Zeitlimit, ein Wiederholversuch bei Netzwerkfehlern/5xx und Übersetzung der Fehler.
// Der API-Key kommt nur aus env.FORTNITE_API_KEY (Cloudflare Secret) und verlässt den Server nie.
import { ApiError, ERR } from './http.js';

const BASE = 'https://fortnite-api.com';
const USER_AGENT = 'shop-tracker-account-tracker/1.0';
const DEFAULT_RETRY_AFTER_SEC = 60;
const RETRY_BACKOFF_MS = 400;

export async function fortniteGet(env, pathAndQuery, { timeoutMs = 8000, retries = 1, fetchImpl } = {}) {
  if (!env.FORTNITE_API_KEY) throw new ApiError(ERR.NOT_CONFIGURED, 503, 'Statistik-Quelle ist nicht eingerichtet (API-Key fehlt auf dem Server).');
  const doFetch = fetchImpl || fetch;
  let lastErr;
  for (let k = 0; k <= retries; k++) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const r = await doFetch(BASE + pathAndQuery, {
        signal: ac.signal,
        headers: { Authorization: env.FORTNITE_API_KEY, Accept: 'application/json', 'User-Agent': USER_AGENT },
      });
      let body = null;
      try { body = await r.json(); } catch { body = null; }
      if (r.ok) return body;
      const msg = String((body && body.error) || '').toLowerCase();
      if (r.status === 429) {
        throw new ApiError(ERR.RATE_LIMITED, 429, 'API-Limit erreicht, bitte gleich nochmal versuchen.', { retryAfter: Number(r.headers.get('Retry-After')) || DEFAULT_RETRY_AFTER_SEC });
      }
      if (r.status === 403 && /not public|private/.test(msg)) throw new ApiError(ERR.STATS_PRIVATE, 403, 'Die Statistiken dieses Accounts sind nicht öffentlich.');
      if (r.status === 404 && /no stats/.test(msg)) throw new ApiError(ERR.NO_STATS, 404, 'Für diesen Account gibt es keine Statistiken.');
      if (r.status === 404) throw new ApiError(ERR.ACCOUNT_NOT_FOUND, 404, 'Account nicht gefunden.');
      if (r.status === 400) throw new ApiError(ERR.INVALID_USERNAME, 400, 'Ungültiger Benutzername.');
      if (r.status === 401 || r.status === 403) throw new ApiError(ERR.NOT_CONFIGURED, 503, 'Der API-Key des Servers wurde abgelehnt.');
      lastErr = new ApiError(ERR.SOURCE_OFFLINE, 502, 'Datenquelle vorübergehend nicht erreichbar (HTTP ' + r.status + ').');
    } catch (e) {
      if (e instanceof ApiError && e.code !== ERR.SOURCE_OFFLINE) throw e;
      lastErr = e instanceof ApiError ? e : new ApiError(ERR.SOURCE_OFFLINE, 504, 'Datenquelle vorübergehend nicht erreichbar.');
    } finally {
      clearTimeout(timer);
    }
    if (k < retries) await new Promise(res => setTimeout(res, RETRY_BACKOFF_MS * (k + 1)));
  }
  throw lastErr;
}
