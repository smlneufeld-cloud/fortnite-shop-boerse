// Einfache Begrenzung pro IP (gleitendes Fenster, pro Worker-Instanz).
// Schützt das Kontingent des API-Keys bei fortnite-api.com. Bewusst einfach gehalten;
// für harte Grenzen kann später Cloudflare Rate Limiting / Durable Objects ergänzt werden.
const hits = new Map();

export function allow(ip, limit, windowSec, now = Date.now()) {
  const from = now - windowSec * 1000;
  const list = (hits.get(ip) || []).filter(t => t > from);
  if (list.length >= limit) {
    hits.set(ip, list);
    return { ok: false, retryAfter: Math.max(1, Math.ceil((list[0] + windowSec * 1000 - now) / 1000)) };
  }
  list.push(now);
  hits.set(ip, list);
  if (hits.size > 5000) hits.delete(hits.keys().next().value);
  return { ok: true };
}

export function _reset() { hits.clear(); }
