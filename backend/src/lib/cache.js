// Caching System: Cloudflare Cache API (pro Rechenzentrum) + kleiner Speicher im Worker.
// Erfolgreiche Abfragen werden länger gemerkt als Fehler wie "nicht gefunden".
const mem = new Map();
const MEM_MAX = 500;

function edgeCache() {
  try { return typeof caches !== 'undefined' && caches.default ? caches.default : null; } catch { return null; }
}
const keyUrl = key => 'https://tracker-cache.internal/' + encodeURIComponent(key);

export async function cacheGet(key, now = Date.now()) {
  const m = mem.get(key);
  if (m) {
    if (m.exp > now) return m.value;
    mem.delete(key);
  }
  const c = edgeCache();
  if (!c) return null;
  try {
    const r = await c.match(keyUrl(key));
    if (!r) return null;
    const v = await r.json();
    if (v && v.__exp > now) { memSet(key, v.value, v.__exp); return v.value; }
  } catch { /* Cache-Fehler ignorieren, dann eben frisch laden */ }
  return null;
}

function memSet(key, value, exp) {
  if (mem.size >= MEM_MAX) mem.delete(mem.keys().next().value);
  mem.set(key, { value, exp });
}

export async function cachePut(key, value, ttlSec, ctx, now = Date.now()) {
  const exp = now + ttlSec * 1000;
  memSet(key, value, exp);
  const c = edgeCache();
  if (!c) return;
  const res = new Response(JSON.stringify({ __exp: exp, value }), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=' + ttlSec },
  });
  const p = c.put(keyUrl(key), res).catch(() => {});
  if (ctx && ctx.waitUntil) ctx.waitUntil(p); else await p;
}

export function _clearMem() { mem.clear(); }
