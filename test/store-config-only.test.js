const fs = require('fs');
const os = require('os');
const path = require('path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-store-config-only-'));
const dataFile = path.join(tmpDir, 'data.json');
const GUILD = '123456789012345678';
fs.writeFileSync(dataFile, JSON.stringify({ [GUILD]: {} }));

process.env.DATA_FILE = dataFile;
process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';

const test = require('node:test');
const assert = require('node:assert/strict');

let configRow = {
  guild_id: GUILD,
  config: { panel: { title: 'Dashboard' } },
  version: 1,
  updated_at: new Date().toISOString(),
};

global.fetch = async (url, options = {}) => {
  const method = options.method || 'GET';
  const json = (body, status = 200) => ({
    ok: status < 300,
    status,
    text: async () => JSON.stringify(body),
  });
  if (url.includes('/guild_runtime')) {
    return json({ code: '42P01', message: 'relation does not exist' }, 404);
  }
  if (method === 'GET' && url.includes('/guild_configs')) return json([configRow]);
  if (method === 'PATCH' && url.includes('/guild_configs')) {
    configRow = { ...configRow, ...JSON.parse(options.body) };
    return json([configRow]);
  }
  return json([]);
};

const store = require('../utils/db');

test('Config-only-Modus schreibt Runtime-Änderungen in data.json', async () => {
  const { mode } = await store.initStore();
  assert.equal(mode, 'supabase-config-only');
  const cfg = store.cfg(GUILD);
  cfg.tickets['223456789012345678'] = { userId: '323456789012345678' };
  store.save();
  await store.flushStore();
  const saved = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
  assert.equal(saved[GUILD].tickets['223456789012345678'].userId, '323456789012345678');
});

test('threeWayMerge erhält beidseitige Änderungen, remote gewinnt bei Konflikt', () => {
  const merged = store.threeWayMerge(
    { a: 1, b: 1, c: 1 },
    { a: 2, b: 1, c: 2 },
    { a: 1, b: 3, c: 3 },
  );
  assert.deepEqual(merged, { a: 2, b: 3, c: 3 });
});
