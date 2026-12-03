# Orbit

Modularer All-in-One Discord-Bot. Jedes Feature ist eine Datei in `/modules`.

## Start
1. `npm install`
2. `.env.example` nach `.env` kopieren, `TOKEN` eintragen
3. `npm start`

## Neues Feature hinzufügen
Neue Datei `modules/meinfeature.js` mit `module.exports = { commands, handle }` – wird automatisch geladen.

## Tickets
Admin: `/panel-config` `/panel-senden` `/kategorie-setzen` `/kategorie-entfernen` `/kategorie-liste` `/ticket-config` `/bewertungen`
Im Ticket: `/claim` `/prioritaet` `/staff-rufen` `/ersteller-benachrichtigen` `/user-hinzufuegen` `/schliessen`
