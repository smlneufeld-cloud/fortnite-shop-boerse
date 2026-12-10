# Fortnite Account Tracker – Backend

Kleiner Cloudflare Worker, damit der API-Key für die Statistiken **nie im Browser** landet.
Die Website selbst bleibt statisch auf GitHub Pages.

## Aufbau

| Teil | Datei | Aufgabe |
|---|---|---|
| Account Search Service | `src/services/accountSearch.js` | Name prüfen (3–32 Zeichen, erlaubte Zeichen), Plattform/Zeitraum, Cache-Schlüssel |
| Fortnite Statistics Service | `src/services/stats.js` | `/v2/stats/br/v2` abrufen und in ein festes Format bringen (fehlende Felder = `null`) |
| API Integration Layer | `src/lib/fortniteApi.js` | Key als `Authorization`-Header, 8 s Zeitlimit, 1 Wiederholung, Fehler übersetzen |
| Caching System | `src/lib/cache.js` | Cloudflare Cache API + Speicher: Treffer 10 Min., „nicht gefunden/privat“ 2 Min. |
| Rate Limit | `src/lib/rateLimit.js` | max. 20 Suchen pro Minute und IP (nur echte Abrufe, Cache-Treffer zählen nicht) |
| Fehler/CORS | `src/lib/http.js` | Fehlercodes, nur erlaubte Seiten (`ALLOWED_ORIGINS`) dürfen abfragen |
| Cosmetic Data Service | `../scripts/tracker/build-cosmetics.js` | läuft täglich in der GitHub Action, schreibt `data/tracker/cosmetics.json` (kein Key nötig) |
| Account Value Calculation Service | `../scripts/tracker/value.js` | Bewertung, Einstellungen in `data/tracker/value-config.json` |

## Endpunkte

- `GET /api/health` → `{ ok, statsConfigured }`
- `GET /api/account?name=Ninja&platform=epic|psn|xbl&window=lifetime|season`

Fehlercodes: `INVALID_USERNAME`, `ACCOUNT_NOT_FOUND`, `STATS_PRIVATE`, `NO_STATS`, `RATE_LIMITED`, `SOURCE_OFFLINE`, `NOT_CONFIGURED`.

## Datenquellen

- **fortnite-api.com** `/v2/stats/br/v2` (inoffizielle, öffentlich dokumentierte API; braucht einen kostenlosen Key von https://dash.fortnite-api.com): Account-ID, Anzeigename, Battle-Pass-Level, Statistiken gesamt/Solo/Duo/Trio/Squad, genutzte Eingabegeräte.
- **fortnite-api.com** `/v2/cosmetics/br?responseFlags=4`: alle Cosmetics mit Shop-Historie.
- **Nicht verfügbar** über offizielle oder autorisierte Quellen: Inventar fremder Accounts, Erstellungsdatum, Account-/Sperrstatus, Plattform des Accounts. Diese Felder zeigt die Seite als „Nicht verfügbar“. Den Spind stellt der Nutzer selbst zusammen (nur im eigenen Browser gespeichert).

## Einrichten (einmalig)

1. Kostenlosen API-Key auf https://dash.fortnite-api.com holen.
2. Kostenloses Cloudflare-Konto anlegen, einmal „Workers & Pages“ öffnen (legt die `workers.dev`-Adresse an).
3. API-Token erstellen: Cloudflare → My Profile → API Tokens → Vorlage „Edit Cloudflare Workers“. Account ID steht unter Workers & Pages rechts.
4. Im GitHub-Repo unter Settings → Secrets and variables → Actions drei Secrets anlegen:
   `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `FORTNITE_API_KEY`.
5. Actions → „Account-Tracker-Backend bereitstellen“ → Run workflow. Der Lauf trägt die Worker-Adresse in `data/tracker/backend.json` ein; danach zeigt die Seite Statistiken.

Lokal testen: `cd backend && node --test test/*.test.js` (ohne Netz, Quelle wird nachgebaut).

## Später erweiterbar

Account-Vergleich, Favoriten, Wert-Historie (wird schon pro Account/Tag im Browser gespeichert), Wishlist: neue Endpunkte in `src/index.js`, neue Dienste in `src/services/`. Für geräteübergreifende Speicherung kann Cloudflare KV/D1 ergänzt werden.
