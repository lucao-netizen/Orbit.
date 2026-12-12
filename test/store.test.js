const fs = require('fs');
const os = require('os');
const path = require('path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-store-'));
const dataFile = path.join(tmpDir, 'data.json');
const GUILD = '123456789012345678';
fs.writeFileSync(dataFile, JSON.stringify({
  [GUILD]: {
    panel: { title: 'Lokal' },
    tickets: { '223456789012345678': { userId: '323456789012345678' } },
  },
}));

process.env.DATA_FILE = dataFile;
process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';

const test = require('node:test');
const assert = require('node:assert/strict');

// Mock-Supabase: Dashboard-Config liegt bereits in guild_configs.
let configRow = {
  guild_id: GUILD,
  config: {
    panel: { title: 'Aus Dashboard' },
    security: { antiLink: true },
  },
  version: 3,
  updated_at: new Date().toISOString(),
};
const upserts = [];

global.fetch = async (url, options = {}) => {
  const json = (body, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  });
  const method = options.method || 'GET';
  if (method === 'GET' && url.includes('/guild_configs')) return json([configRow]);
  if (method === 'GET' && url.includes('/guild_runtime')) return json([]);
  if (method === 'PATCH' && url.includes('/guild_configs')) {
    const wanted = Number(new URL(url).searchParams.get('version')?.replace('eq.', ''));
    if (wanted !== configRow.version) return json([]);
    configRow = { ...configRow, ...JSON.parse(options.body) };
    upserts.push({ url, rows: [configRow] });
    return json([configRow]);
  }
  if (method === 'POST') {
    const rows = JSON.parse(options.body);
    upserts.push({ url, rows });
    if (url.includes('/guild_configs') && url.includes('on_conflict')) {
      configRow = { ...configRow, ...rows[0] };
      return json([configRow]);
    }
    return json(rows);
  }
  return json({}, 404);
};

const store = require('../utils/db');

test('Bot lädt Dashboard-Config aus Supabase und behält lokale Tickets', async () => {
  const { mode } = await store.initStore();
  assert.equal(mode, 'supabase');
  const cfg = store.cfg(GUILD);
  assert.equal(cfg.panel.title, 'Aus Dashboard');
  assert.equal(cfg.security.antiLink, true);
  assert.equal(cfg.tickets['223456789012345678'].userId, '323456789012345678');
});

test('Bot schreibt Änderungen nach Supabase und übernimmt Dashboard-Änderungen per Polling', async () => {
  const cfg = store.cfg(GUILD);
  cfg.maxTickets = 4;
  store.save();
  await new Promise((resolve) => setTimeout(resolve, 600));
  await store.flushStore();
  const configUpsert = upserts.find((u) => u.url.includes('/guild_configs'));
  assert.ok(configUpsert);
  assert.equal(configRow.config.maxTickets, 4);

  // Dashboard ändert die Config direkt in Supabase.
  configRow = {
    ...configRow,
    config: { ...configRow.config, maxTickets: 7 },
    version: configRow.version + 1,
  };
  await store.pollSupabase();
  assert.equal(store.cfg(GUILD).maxTickets, 7);
});
