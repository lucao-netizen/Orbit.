const test = require('node:test');
const assert = require('node:assert/strict');
const { buildPanelPayload } = require('../api/send-panel');
const { normalizeGuildConfig } = require('../utils/config-schema');
const { parseArgs, buildRows } = require('../scripts/migrate-data-to-supabase');

test('Ticket-Panel enthält das ticket_select-Menü', () => {
  const cfg = normalizeGuildConfig({
    categories: { support: { name: 'Support', description: 'Hilfe' } },
  });
  const payload = buildPanelPayload('tickets', cfg, {});
  assert.equal(payload.components[0].components[0].custom_id, 'ticket_select');
  assert.equal(payload.components[0].components[0].options[0].value, 'support');
});

test('Ticket-Panel ohne Kategorien wird abgelehnt', () => {
  const payload = buildPanelPayload('tickets', normalizeGuildConfig(null), {});
  assert.match(payload.error, /Ticket-Kategorien/);
});

test('Bewerbungs-Panel enthält das app_select-Menü', () => {
  const cfg = normalizeGuildConfig({
    applications: {
      categories: { team: { name: 'Team', status: 'open', questions: ['Warum?'] } },
    },
  });
  const payload = buildPanelPayload('bewerbung', cfg, {});
  assert.equal(payload.components[0].components[0].custom_id, 'app_select');
});

test('Verify-Panel enthält den v_start-Button', () => {
  const payload = buildPanelPayload('verification', normalizeGuildConfig(null), {});
  assert.equal(payload.components[0].components[0].custom_id, 'v_start');
});

test('Migration ist standardmäßig Dry-Run', () => {
  assert.equal(parseArgs([]).apply, false);
  assert.equal(parseArgs(['--apply']).apply, true);
  assert.equal(parseArgs(['--file', 'backup.json']).file, 'backup.json');
});

test('Migration baut Config- und Runtime-Zeilen', () => {
  const { configRows, runtimeRows } = buildRows({
    '123456789012345678': {
      panel: { title: 'Support' },
      tickets: { '223456789012345678': { userId: '323456789012345678' } },
    },
    _pending: { abc: { guildId: '123456789012345678' } },
    keinGuildEintrag: {},
  });
  assert.equal(configRows.length, 1);
  assert.equal(configRows[0].guild_id, '123456789012345678');
  assert.equal(runtimeRows.length, 2);
  assert.equal(runtimeRows[1].guild_id, '__global__');
});
