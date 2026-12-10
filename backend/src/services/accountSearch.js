// Account Search Service: prüft den eingegebenen Namen und sucht den Account.
// fortnite-api.com löst den Namen über den Statistik-Endpunkt auf; Groß-/Kleinschreibung
// spielt dort keine Rolle, der Anzeigename kommt so zurück, wie Epic ihn speichert.
import { ApiError, ERR } from '../lib/http.js';

export const PLATFORMS = ['epic', 'psn', 'xbl'];
export const WINDOWS = ['lifetime', 'season'];

// Epic-Anzeigenamen: 3–16 Zeichen; PSN/Xbox ähnlich. Buchstaben (auch Umlaute), Ziffern,
// Leerzeichen, Punkt, Unterstrich, Bindestrich. Höchstens 32 Zeichen als Obergrenze für alle Plattformen.
const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} ._\-]{1,31}$/u;

export function validateName(raw) {
  const name = String(raw == null ? '' : raw).normalize('NFC').trim().replace(/\s+/g, ' ');
  if (name.length < 3) throw new ApiError(ERR.INVALID_USERNAME, 400, 'Der Name muss mindestens 3 Zeichen lang sein.');
  if (name.length > 32) throw new ApiError(ERR.INVALID_USERNAME, 400, 'Der Name ist zu lang.');
  if (!NAME_RE.test(name)) throw new ApiError(ERR.INVALID_USERNAME, 400, 'Der Name enthält ungültige Zeichen.');
  return name;
}

export function parseQuery(url) {
  const name = validateName(url.searchParams.get('name'));
  const platform = (url.searchParams.get('platform') || 'epic').toLowerCase();
  const window = (url.searchParams.get('window') || 'lifetime').toLowerCase();
  if (!PLATFORMS.includes(platform)) throw new ApiError(ERR.INVALID_USERNAME, 400, 'Unbekannte Plattform.');
  if (!WINDOWS.includes(window)) throw new ApiError(ERR.INVALID_USERNAME, 400, 'Unbekannter Zeitraum.');
  return { name, platform, window };
}

export function cacheKey(q) { return ['acct', q.platform, q.window, q.name.toLowerCase()].join(':'); }
