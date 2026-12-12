const fs = require('fs');
const os = require('os');
const path = require('path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-store-sync-fix-'));
const dataFile = path.join(tmpDir, 'data.json');
const GUILD = '123456789012345678';

// Alte Slash-Command-Konfiguration in data.json, noch ohne _meta/Sync-Stand
// (so sah die Datei vor der Web-Konfiguration aus).
fs.writeFileSync(dataFile, JSON.stringify({
  [GUILD]: {
    panel: { title: 'Mein Support', description: 'Per Command gesetzt', color: '#123456' },
    categories: {
      support: { name: 'Support', staffRoles: ['323456789012345678'] },
    },
    logChannel: '223456789012345678',
    security: { antiInvite: false, antiSpam: true, badwords: ['boese'] },
    tickets: { '423456789012345678': { userId: '523456789012345678' } },
  },
}));

process.env.DATA_FILE = dataFile;
process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';

const test = require('node:test');
const assert = require('node:assert/strict');

// In Supabase existiert schon eine verschachtelte Dashboard-Zeile, die
// (fast) nur Defaults enthält, weil das Dashboard gespeichert wurde, bevor
// der Bot seine lokale Konfiguration hochladen konnte. Ein Wert wurde im
// Dashboard bewusst geändert (Verify-Titel).
let configRow = {
  guild_id: GUILD,
  config: {
    panel: { title: 'Support', description: 'Wähle unten eine Kategorie, um ein Ticket zu öffnen.', color: '#5865F2' },
    verify: { title: 'Dashboard-Verify' },
  },
  version: 2,
  updated_at: new Date().toISOString(),
  updated_by: '623456789012345678',
};
const runtimeRows = new Map();

global.fetch = async (url, options = {}) => {
  const method = options.method || 'GET';
  const json = (body, status = 200) => ({
    ok: status < 300,
    status,
    text: async () => JSON.stringify(body),
  });
  if (method === 'GET' && url.includes('/guild_configs')) return json([configRow]);
  if (method === 'GET' && url.includes('/guild_runtime')) return json([...runtimeRows.values()]);
  if (method === 'PATCH' && url.includes('/guild_configs')) {
    const wanted = Number(new URL(url).searchParams.get('version')?.replace('eq.', ''));
    if (wanted !== configRow.version) return json([]);
    configRow = { ...configRow, ...JSON.parse(options.body) };
    return json([configRow]);
  }
  if (method === 'PATCH' && url.includes('/guild_runtime')) {
    const gid = new URL(url).searchParams.get('guild_id')?.replace('eq.', '');
    const wanted = Number(new URL(url).searchParams.get('version')?.replace('eq.', ''));
    const row = runtimeRows.get(gid);
    if (!row || wanted !== row.version) return json([]);
    const updated = { ...row, ...JSON.parse(options.body) };
    runtimeRows.set(gid, updated);
    return json([updated]);
  }
  if (method === 'POST' && url.includes('/guild_runtime')) {
    const rows = JSON.parse(options.body);
    if (runtimeRows.has(rows[0].guild_id) && !url.includes('on_conflict')) {
      return json({ code: '23505' }, 409);
    }
    runtimeRows.set(rows[0].guild_id, { ...rows[0] });
    return json([runtimeRows.get(rows[0].guild_id)]);
  }
  if (method === 'POST') return json(JSON.parse(options.body || '[]'));
  return json({}, 404);
};

const store = require('../utils/db');

test('Vorhandene Slash-Command-Config wird erkannt und nach Supabase übernommen', async () => {
  await store.initStore();
  const cfg = store.cfg(GUILD);
  // Lokale, per Command gesetzte Werte dürfen nicht von Dashboard-Defaults
  // verdrängt werden.
  assert.equal(cfg.panel.title, 'Mein Support');
  assert.equal(cfg.panel.color, '#123456');
  assert.equal(cfg.categories.support.name, 'Support');
  assert.equal(cfg.logChannel, '223456789012345678');
  assert.equal(cfg.security.antiInvite, false);
  assert.deepEqual(cfg.security.badwords, ['boese']);
  // Bewusste Dashboard-Änderung bleibt erhalten.
  assert.equal(cfg.verify.title, 'Dashboard-Verify');
  // Und der zusammengeführte Stand steht in Supabase, damit das Dashboard
  // ihn beim Laden anzeigt.
  assert.equal(configRow.config.panel.title, 'Mein Support');
  assert.equal(configRow.config.verify.title, 'Dashboard-Verify');
  assert.equal(configRow.config.categories.support.name, 'Support');
});

test('Dashboard-Speichern bleibt nach Polling und Command-Änderung erhalten', async () => {
  // Dashboard speichert einen neuen Panel-Titel direkt in Supabase.
  configRow = {
    ...configRow,
    config: { ...configRow.config, panel: { ...configRow.config.panel, title: 'Dashboard-Titel' } },
    version: configRow.version + 1,
    updated_at: new Date().toISOString(),
  };
  await store.pollSupabase();
  assert.equal(store.cfg(GUILD).panel.title, 'Dashboard-Titel');

  // Danach ändert ein Slash-Command etwas anderes; der Dashboard-Titel
  // darf beim Zurückschreiben nicht verloren gehen.
  store.cfg(GUILD).maxTickets = 5;
  store.save();
  await store.flushStore();
  assert.equal(configRow.config.maxTickets, 5);
  assert.equal(configRow.config.panel.title, 'Dashboard-Titel');
});
