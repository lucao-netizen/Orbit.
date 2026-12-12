const fs = require('fs');
const os = require('os');
const path = require('path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-store-legacy-'));
const dataFile = path.join(tmpDir, 'data.json');
const GUILD = '123456789012345678';
fs.writeFileSync(dataFile, JSON.stringify({
  [GUILD]: {
    panel: { title: 'Echtes Panel' },
    security: { antiInvite: true, antiSpam: true },
    categories: {
      support: { name: 'Support', staffRoles: ['323456789012345678'] },
    },
    tickets: { '223456789012345678': { userId: '323456789012345678' } },
  },
  _pending: { '423456789012345678': { channelId: '523456789012345678' } },
}));

process.env.DATA_FILE = dataFile;
process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';

const test = require('node:test');
const assert = require('node:assert/strict');

// Alte flache Dashboard-Zeile mit Defaults, keine Runtime-Zeile.
let configRow = {
  guild_id: GUILD,
  config: { anti_invite: false, anti_spam: false, reviews_enabled: false },
  version: 2,
  updated_at: new Date().toISOString(),
};
const writes = [];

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
    configRow = { ...configRow, ...JSON.parse(options.body) };
    writes.push({ url, body: JSON.parse(options.body) });
    return json([configRow]);
  }
  if (method === 'POST') {
    writes.push({ url, body: JSON.parse(options.body) });
    return json(JSON.parse(options.body));
  }
  return json({}, 404);
};

const store = require('../utils/db');

test('Legacy-Zeile verdrängt lokale Bot-Config nicht und wird überschrieben', async () => {
  await store.initStore();
  const cfg = store.cfg(GUILD);
  assert.equal(cfg.panel.title, 'Echtes Panel');
  assert.equal(cfg.security.antiInvite, true);
  assert.equal(cfg.categories.support.name, 'Support');
  // Init-Flush hat die Legacy-Zeile per CAS durch die Bot-Config ersetzt.
  assert.equal(configRow.config.panel.title, 'Echtes Panel');
  assert.equal(configRow.version, 3);
});

test('Fehlende Runtime-Zeile wird beim Start hochgeladen', async () => {
  const runtimeWrite = writes.find((w) => w.url.includes('/guild_runtime')
    && JSON.stringify(w.body).includes('223456789012345678'));
  assert.ok(runtimeWrite, 'Ticket-Runtime wurde hochgeladen');
  const pendingWrite = writes.find((w) => w.url.includes('/guild_runtime')
    && JSON.stringify(w.body).includes('423456789012345678'));
  assert.ok(pendingWrite, '_pending wurde hochgeladen');
});
