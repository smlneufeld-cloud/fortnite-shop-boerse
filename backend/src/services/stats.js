// Fortnite Statistics Service: ruft /v2/stats/br/v2 ab und bringt die Antwort in ein festes Format.
// Felder, die die Quelle nicht liefert, bleiben null (nichts wird erfunden).
import { fortniteGet } from '../lib/fortniteApi.js';
import { ApiError, ERR } from '../lib/http.js';

export const SOURCE = 'fortnite-api.com /v2/stats/br/v2';
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function normMode(m) {
  if (!m || typeof m !== 'object') return null;
  const matches = num(m.matches), wins = num(m.wins), kills = num(m.kills), deaths = num(m.deaths);
  return {
    matches, wins, kills, deaths,
    kd: num(m.kd) ?? (kills != null && deaths ? Math.round(kills / deaths * 1000) / 1000 : null),
    winRate: num(m.winRate) ?? (wins != null && matches ? Math.round(wins / matches * 10000) / 100 : null),
    minutesPlayed: num(m.minutesPlayed),
    top10: num(m.top10), top25: num(m.top25), top3: num(m.top3), top5: num(m.top5), top6: num(m.top6), top12: num(m.top12),
    score: num(m.score),
    playersOutlived: num(m.playersOutlived),
    lastModified: typeof m.lastModified === 'string' ? m.lastModified : null,
  };
}

export function normalizeStats(data, q) {
  if (!data || !data.account || !data.account.id) throw new ApiError(ERR.SOURCE_OFFLINE, 502, 'Unerwartete Antwort der Datenquelle.');
  const s = data.stats || {};
  const all = s.all || {};
  const inputs = ['keyboardMouse', 'gamepad', 'touch'].filter(k => s[k] && s[k].overall);
  let lastModified = null;
  for (const k of ['overall', 'solo', 'duo', 'trio', 'squad', 'ltm']) {
    const lm = all[k] && all[k].lastModified;
    if (lm && (!lastModified || lm > lastModified)) lastModified = lm;
  }
  // Dieselben Modi je Eingabegerät (nur Geräte, für die die Quelle Daten liefert)
  const modes = src => ({
    overall: normMode(src.overall), solo: normMode(src.solo), duo: normMode(src.duo),
    trio: normMode(src.trio), squad: normMode(src.squad), ltm: normMode(src.ltm),
  });
  const byInput = {};
  for (const k of inputs) byInput[k] = modes(s[k]);
  return {
    account: { id: String(data.account.id), name: String(data.account.name || q.name) },
    platform: q.platform,
    timeWindow: q.window,
    battlePass: data.battlePass && num(data.battlePass.level) != null
      ? { level: data.battlePass.level, progress: num(data.battlePass.progress) } : null,
    inputs,
    stats: modes(all),
    byInput,
    statsLastModified: lastModified,
  };
}

export async function fetchStats(env, q, opts) {
  const qs = new URLSearchParams({ name: q.name, accountType: q.platform, timeWindow: q.window, image: 'none' });
  const j = await fortniteGet(env, '/v2/stats/br/v2?' + qs.toString(), opts);
  return normalizeStats(j && j.data, q);
}
