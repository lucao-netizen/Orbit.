// Einfache JSON-Speicherung (data.json)
const fs = require('fs');
const FILE = './data.json';
const db = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : {};
const save = () => fs.writeFileSync(FILE, JSON.stringify(db, null, 2));

const cfg = (gid) => (db[gid] ??= {
  panel: { title: 'Support', description: 'Wähle unten eine Kategorie, um ein Ticket zu öffnen.', color: '#5865F2' },
  categories: {}, tickets: {}, ratings: [],
  logChannel: null, ratingChannel: null, ratingEnabled: true, maxTickets: 1,
});
const pending = () => (db._pending ??= {});

module.exports = { db, save, cfg, pending };
