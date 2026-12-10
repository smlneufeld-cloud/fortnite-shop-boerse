// Antworten, Fehlercodes und CORS für das Tracker-Backend
export class ApiError extends Error {
  constructor(code, status, message, extra) {
    super(message);
    this.code = code; this.status = status; this.extra = extra || null;
  }
}

// Fehlercodes, die das Frontend kennt (tracker.html übersetzt sie in Texte)
export const ERR = {
  INVALID_USERNAME: 'INVALID_USERNAME',
  ACCOUNT_NOT_FOUND: 'ACCOUNT_NOT_FOUND',
  STATS_PRIVATE: 'STATS_PRIVATE',
  NO_STATS: 'NO_STATS',
  RATE_LIMITED: 'RATE_LIMITED',
  SOURCE_OFFLINE: 'SOURCE_OFFLINE',
  NOT_CONFIGURED: 'NOT_CONFIGURED',
  NOT_FOUND: 'NOT_FOUND',
  METHOD_NOT_ALLOWED: 'METHOD_NOT_ALLOWED',
  INTERNAL: 'INTERNAL',
};

export function corsHeaders(request, env) {
  const origin = request.headers.get('Origin');
  const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  const h = { 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400', Vary: 'Origin' };
  if (origin && (allowed.includes('*') || allowed.includes(origin))) h['Access-Control-Allow-Origin'] = origin;
  return h;
}

export function json(body, status, headers) {
  return new Response(JSON.stringify(body), {
    status: status || 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...(headers || {}),
    },
  });
}

export function errorBody(e) {
  if (e instanceof ApiError) return { status: e.status, body: { ok: false, error: { code: e.code, message: e.message, ...(e.extra || {}) } } };
  return { status: 500, body: { ok: false, error: { code: ERR.INTERNAL, message: 'Interner Fehler' } } };
}
