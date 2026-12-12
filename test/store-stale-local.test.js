const fs = require('fs');
const os = require('os');
const path = require('path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-store-stale-'));
const dataFile = path.join(tmpDir, 'data.json');
const GUILD = '123456789012345678';

// Veraltete lokale data.json mit neuerem _meta-Zeitstempel (z. B. durch
// einen Runtime-Flush gestempelt), während im Dashboard danach bzw.
// unabhängig davon ein neuer Titel gespeichert wurde. Der alte lokale
// Stand darf die Dashboard-Änderung beim Bot-Start nicht überschreiben.
fs.writeFileSync(dataFile, JSON.stringify({
  [GUILD]: {
    panel: { title: 'Alter Titel' },
    categories: {
      support: { name: 'Support', staffRoles: ['323456789012345678'] },
    },
  },
  _meta: {
    guilds: {
      [GUILD]: { configSavedAt: new Date(Date.now() + 60000).toISOString() },
    },
  },
}));

process.env.DATA_FILE = dataFile;
process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';

const test = require('node:test');
const assert = require('node:assert/strict');

let configRow = {
  guild_id: GUILD,
  config: { panel: { title: 'Neuer Dashboard-Titel' } },
  version: 4,
  updated_at: new Date().toISOString(),
  updated_by: '623456789012345678',
};

global.fetch = async (url, options = {}) => {
  const method = options.method || 'GET';
  const json = (body, status = 200) => ({
    ok: status < 300,
    status,
    text: async () => JSON.stringify(body),
  });
  if (method === 'GET' && url.includes('/guild_configs')) return json([configRow]);
  if (method === 'GET' && url.includes('/guild_runtime')) return json([]);
  if (method === 'PATCH' && url.includes('/guild_configs')) {
    const wanted = Number(new URL(url).searchParams.get('version')?.replace('eq.', ''));
    if (wanted !== configRow.version) return json([]);
    configRow = { ...configRow, ...JSON.parse(options.body) };
    return json([configRow]);
  }
  if (method === 'POST') return json(JSON.parse(options.body || '[]'));
  return json({}, 404);
};

const store = require('../utils/db');

test('Veraltete data.json überschreibt Dashboard-Änderung beim Start nicht', async () => {
  await store.initStore();
  assert.equal(store.cfg(GUILD).panel.title, 'Neuer Dashboard-Titel');
  assert.equal(configRow.config.panel.title, 'Neuer Dashboard-Titel');
  // Lokale Kategorien, die im Dashboard noch fehlen, werden ergänzt statt
  // verworfen.
  assert.equal(store.cfg(GUILD).categories.support.name, 'Support');
  assert.equal(configRow.config.categories.support.name, 'Support');
});
