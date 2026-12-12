# Orbit

Modularer All-in-One Discord-Bot mit Web-Dashboard. Jedes Bot-Feature ist
eine Datei in `/modules`. Website und Dashboard-API laufen auf Vercel, der
Bot als dauerhafter Node-Prozess auf FadeHost.

## Architektur

```text
Browser (index.html)
  -> Vercel API (api/*.js)
       -> Discord OAuth (Login)
       -> Discord REST API (Bot-Token nur serverseitig)
       -> Supabase (Service-Role-Key nur serverseitig)

Bot auf FadeHost (discord.js, Gateway)
  -> Supabase (Konfiguration lesen, Laufzeitdaten schreiben)
  -> Discord Gateway/REST
```

Bot und Dashboard nutzen dieselbe Datenbasis und dasselbe
Konfigurationsschema (`utils/config-schema.js`):

- `guild_configs.config`: Konfiguration exakt in Bot-Struktur
- `guild_runtime.runtime`: Laufzeitdaten (Tickets, Bewertungen, Drafts,
  Panel-Message-IDs, Honeypot-Zähler, ...)
- `dashboard_jobs`: Dashboard-Aktionen mit Bot-Logik (Worker folgt)
- `audit_log`: Änderungen und Aktionen aus dem Dashboard
- `bot_status`: Heartbeat des Bots
- `dashboard_sessions`: serverseitige Dashboard-Sessions

Ohne Supabase-Umgebungsvariablen läuft der Bot wie bisher mit der lokalen
`data.json` und geht nicht kaputt. Dashboard-Änderungen wirken dann aber
nicht auf den Bot.

## Umgebungsvariablen

Kanonische Namen stehen in `.env.example`. Alt-Namen (`TOKEN`, `BOT_TOKEN`,
`CLIENT_ID`, `CLIENT_SECRET`, `SUPABASE_KEY`) funktionieren weiter, sollten
aber nicht neu verwendet werden.

### FadeHost (Bot)

Im FadeHost-Panel unter Environment-Variablen setzen:

| Variable | Zweck |
|---|---|
| `DISCORD_TOKEN` | Bot-Token |
| `SUPABASE_URL` | Supabase-Projekt-URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Serverseitiger Supabase-Key |
| `SUPABASE_POLL_MS` | Optional, Polling-Intervall (Standard 10000) |
| `PORT` | Wird vom Hosting gesetzt |

FadeHost deployed Bots aus einem GitHub-Repo bei Push auf die getrackte
Branch automatisch neu. Nach dem Ändern von Environment-Variablen startet
der Bot neu.

**Wichtig:** Die produktive `data.json` liegt auf FadeHost. Vor Migration
oder Deploy unbedingt sichern. Nicht davon ausgehen, dass sie bei
Redeploys erhalten bleibt.

### Vercel (Website + Dashboard-API)

| Variable | Zweck |
|---|---|
| `DISCORD_TOKEN` | Bot-Token für REST-Aktionen und Rechteprüfung |
| `DISCORD_CLIENT_ID` | Discord-App-Client-ID |
| `DISCORD_CLIENT_SECRET` | Discord-OAuth-Secret |
| `SESSION_SECRET` | Langes, zufälliges Secret für Session-Cookies |
| `BASE_URL` | Öffentliche URL, z. B. `https://orbit-bot-rho.vercel.app` |
| `SUPABASE_URL` | Supabase-Projekt-URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Serverseitiger Supabase-Key |

Im Discord Developer Portal muss als Redirect-URI
`<BASE_URL>/api/callback` eingetragen sein. Privilegierte Intents
(Server Members, Message Content) müssen aktiviert sein.

Secrets gehören nur in die Environment-Variablen von FadeHost und Vercel.
Niemals ins Repo, ins Frontend oder in den Chat.

## Supabase einrichten

1. Migration ausführen:
   `supabase/migrations/20261212_dashboard_phase1.sql`
   im Supabase SQL-Editor oder per Supabase CLI.
2. Prüfen: Tabellen `guild_configs`, `guild_runtime`, `dashboard_jobs`,
   `audit_log`, `bot_status` existieren, RLS ist aktiv, es gibt keine
   Policies für `anon`/`authenticated`.
3. `SUPABASE_URL` und `SUPABASE_SERVICE_ROLE_KEY` in Vercel **und**
   FadeHost setzen.

Die Migration löscht keine Daten. Alte flache Dashboard-Konfigurationen in
`guild_configs.config` werden von API und Bot beim Lesen auf das
Bot-Schema migriert.

## data.json migrieren

Zuerst die produktive `data.json` von FadeHost herunterladen und sichern.
Dann lokal:

```bash
# Dry-Run (Standard, schreibt nichts)
npm run migrate:dry-run -- --file ./data.json

# Wirklich schreiben (SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY gesetzt)
npm run migrate:apply -- --file ./data.json
```

Alternativ lädt der Bot beim Start lokale Guilds, die in Supabase fehlen,
einmalig selbst hoch und ersetzt alte flache Dashboard-Zeilen durch die
lokale Bot-Konfiguration. Das ersetzt kein Backup und nicht die
Migrations-Reihenfolge unten.

## Deploy-Reihenfolge (Phase 1)

Wichtig: Reihenfolge einhalten, damit alte Dashboard-Daten die echte
Bot-Konfiguration nicht verdrängen und der alte Bot-Code nicht mit
neuen Env-Namen startet.

1. Bot auf FadeHost stoppen (oder Maintenance-Fenster wählen).
2. Produktive `data.json` auf FadeHost herunterladen und sichern.
   Nicht davon ausgehen, dass sie bei Redeploys erhalten bleibt.
3. Supabase-SQL-Migration ausführen und RLS prüfen (keine Policies für
   `anon`/`authenticated`/`public`).
4. `data.json` migrieren: erst Dry-Run, dann `--apply`. Existieren
   bereits Zeilen (z. B. alte flache Dashboard-Configs), bricht das
   Skript ab; nur mit `--force` bewusst überschreiben.
5. Env-Variablen in Vercel und FadeHost setzen/prüfen (Namen oben).
   Alt-Namen (`TOKEN`, `CLIENT_ID`, ...) erst entfernen, wenn der neue
   Code deployt ist, weil eine Env-Änderung den alten Bot neu startet.
   `SESSION_SECRET` muss mindestens 32 Zeichen lang sein.
6. Branch mergen/pushen. Achtung: Push auf die von FadeHost getrackte
   Branch deployed den Bot automatisch neu.
7. Vercel-Deployment prüfen, Bot auf FadeHost starten.
8. Auf einem Test-Server prüfen: Login, Server ohne Bot einladen,
   Einstellungen speichern, Bot übernimmt sie (Polling ~10 s),
   Panels senden, Bot-Neustart überlebt Einstellungen und Tickets.

Hinweise:

- Dashboard und Bot schreiben per Compare-and-Swap (`version`).
  Bei gleichzeitigem Speichern meldet das Dashboard einen Konflikt
  statt still zu überschreiben; dann neu laden.
- Die lokale `data.json` bleibt als Journal/Backup aktuell und hält
  unter `_meta` den zuletzt synchronisierten Stand fest. Bei
  Supabase-Ausfall läuft der Bot lokal weiter; beim nächsten
  erfolgreichen Start führt ein Drei-Wege-Merge Command- und
  Dashboard-Änderungen zusammen, statt eine Seite zu überschreiben.
  Alte `data.json` ohne Sync-Stand (Konfiguration von vor der
  Web-Konfiguration) wird beim Start erkannt: Nicht-Default-Werte
  werden nach Supabase übernommen und erscheinen im Dashboard.
  Dafür den Bot nach einem Deploy einmal neu starten.
- Geänderte Panel-Titel/-Texte wirken erst nach erneutem Senden des
  Panels über Dashboard oder Slash-Command.

## Dashboard

- Login mit Discord (OAuth, Scope `identify guilds`, mit State-Prüfung).
- Zugriff nur mit Administrator- oder ManageGuild-Recht. Schreibende
  Endpunkte prüfen die Rechte frisch über die Discord-API und sind
  CSRF-geschützt.
- Server ohne Orbit werden gekennzeichnet und bieten einen
  „Orbit einladen“-Button statt Dashboard-Funktionen.
- Bot-Invite mit Least-Privilege-Permissions (kein Administrator):
  Kick Members, Manage Channels, View Channel, Send Messages,
  Manage Messages, Embed Links, Attach Files, Read Message History,
  Mention Everyone, Manage Roles, Moderate Members.
- Formulare bilden nur echte Bot-Einstellungen ab. Ticket- und
  Bewerbungskategorien werden aktuell noch per Slash-Command verwaltet.
- Panel-Sender sendet echte Panels mit Komponenten
  (`ticket_select`, `app_select`, `v_start`) oder eine eigene Nachricht.

## Bot lokal starten

```bash
npm install
DISCORD_TOKEN=... npm start
```

Optional zusätzlich `SUPABASE_URL` und `SUPABASE_SERVICE_ROLE_KEY` setzen,
um die gemeinsame Datenbasis zu nutzen. Eine lokale `.env` wird nicht
automatisch geladen; Variablen müssen echte Umgebungsvariablen sein.

## Tests

```bash
npm test
```

Die Tests prüfen Schema-Mapping, Session/OAuth-State/CSRF, frische
Rechteprüfung mit Mock-Discord, Panel-Payloads, Migration-Dry-Run und die
Syntax aller JS-Dateien inkl. Inline-Skript in `index.html`.
Live-Discord, Live-Supabase und Vercel werden nicht getestet.

## Commands

- Tickets: `/panel-config` `/panel-senden` `/kategorie-setzen`
  `/kategorie-entfernen` `/kategorie-liste` `/ticket-config` `/bewertungen`
  `/claim` `/prioritaet` `/staff-rufen` `/ersteller-benachrichtigen`
  `/user-hinzufuegen` `/schliessen`
- Bewerbungen: `/bewerbung-kategorie` `/bewerbung-entfernen`
  `/bewerbung-config` `/bewerbung-status` `/bewerbung-liste`
  `/bewerbung-panel`
- Verifizierung: `/verify-setup` `/verify-senden`
- Honeypot: `/honeypot-setup` `/honeypot-status`
- Sicherheit: `/sicherheit-setup` `/sicherheit-woerter`
  `/sicherheit-ausnahme` `/sicherheit-status`

## Neues Feature hinzufügen

Neue Datei `modules/meinfeature.js` mit
`module.exports = { commands, handle }` – wird automatisch geladen.
Einstellungen über `cfg(guildId)` aus `utils/db.js` lesen und nach
Änderungen `save()` aufrufen.
