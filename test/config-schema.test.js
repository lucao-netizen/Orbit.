const test = require('node:test');
const assert = require('node:assert/strict');
const {
  defaultGuildConfig,
  normalizeGuildConfig,
  legacyDashboardToGuildConfig,
  guildConfigToDashboard,
  dashboardToGuildConfig,
  validateDashboardConfig,
  splitGuildData,
  mergeGuildData,
  collectConfigIds,
} = require('../utils/config-schema');

const CHANNEL = '123456789012345678';
const ROLE = '223456789012345678';

test('Defaults entsprechen den Bot-Modulen', () => {
  const cfg = defaultGuildConfig();
  assert.equal(cfg.security.antiInvite, true);
  assert.equal(cfg.security.antiSpam, true);
  assert.equal(cfg.security.antiMassMention, true);
  assert.equal(cfg.security.timeoutMinutes, 5);
  assert.equal(cfg.ratingEnabled, true);
  assert.equal(cfg.maxTickets, 1);
  assert.equal(cfg.honeypot.enabled, false);
});

test('Legacy-Dashboard-Config wird auf Bot-Schema migriert', () => {
  const cfg = legacyDashboardToGuildConfig({
    honeypot_channel_id: CHANNEL,
    auto_timeout_minutes: 99999,
    anti_invite: false,
    ticket_max_open: 100,
    reviews_enabled: false,
    review_channel_id: CHANNEL,
    verify_role_id: ROLE,
    // Erfundene Felder ohne Bot-Funktion:
    tickets_enabled: true,
    review_min_length: 50,
    mod_log_channel_id: CHANNEL,
  });
  assert.equal(cfg.honeypot.channelId, CHANNEL);
  assert.equal(cfg.security.timeoutMinutes, 1440);
  assert.equal(cfg.security.antiInvite, false);
  assert.equal(cfg.maxTickets, 10);
  assert.equal(cfg.ratingEnabled, false);
  assert.equal(cfg.ratingChannel, CHANNEL);
  assert.equal(cfg.verify.giveRoleId, ROLE);
  assert.equal('tickets_enabled' in cfg, false);
  assert.equal('review_min_length' in cfg, false);
});

test('Dashboard-Ansicht und Rück-Mapping erhalten Kategorien', () => {
  const existing = normalizeGuildConfig({
    categories: {
      support: { name: 'Support', staffRoles: [ROLE], parent: CHANNEL },
    },
    applications: {
      categories: {
        team: { name: 'Team', status: 'closed', questions: ['Warum?'] },
      },
    },
  });
  const flat = guildConfigToDashboard(existing);
  flat.anti_link = true;
  flat.badwords = 'Foo, bar, foo';
  flat.security_ignored_channel_ids = CHANNEL;
  const next = dashboardToGuildConfig(flat, existing);
  assert.equal(next.security.antiLink, true);
  assert.deepEqual(next.security.badwords, ['foo', 'bar']);
  assert.deepEqual(next.security.ignoredChannels, [CHANNEL]);
  assert.equal(next.categories.support.name, 'Support');
  assert.deepEqual(next.categories.support.staffRoles, [ROLE]);
  assert.equal(next.applications.categories.team.status, 'closed');
});

test('Ungültige IDs werden in der Validierung erkannt', () => {
  assert.deepEqual(validateDashboardConfig({ verify_channel_id: CHANNEL }), []);
  assert.equal(validateDashboardConfig({ verify_channel_id: 'general' }).length, 1);
  assert.equal(
    validateDashboardConfig({ security_ignored_channel_ids: 'keine-id' }).length,
    1,
  );
  assert.equal(validateDashboardConfig({ ticket_panel_color: 'rot' }).length, 1);
});

test('Split/Merge trennt Konfiguration und Laufzeitdaten', () => {
  const guild = {
    ...defaultGuildConfig(),
    tickets: { [CHANNEL]: { userId: ROLE, category: 'support' } },
    ratings: [{ staff: ROLE, stars: 5 }],
    panelMessage: { channelId: CHANNEL, messageId: ROLE },
    honeypot: {
      ...defaultGuildConfig().honeypot,
      kickCount: 7,
      panelMessageId: ROLE,
    },
    applications: {
      ...defaultGuildConfig().applications,
      panelMessage: { channelId: CHANNEL, messageId: ROLE },
    },
  };
  const { config, runtime } = splitGuildData(guild);
  assert.equal('tickets' in config, false);
  assert.equal('kickCount' in config.honeypot, false);
  assert.equal(runtime.honeypotKickCount, 7);
  const merged = mergeGuildData(config, runtime);
  assert.equal(merged.tickets[CHANNEL].userId, ROLE);
  assert.equal(merged.honeypot.kickCount, 7);
  assert.equal(merged.honeypot.panelMessageId, ROLE);
  assert.equal(merged.applications.panelMessage.messageId, ROLE);
});

test('collectConfigIds sammelt Kanal- und Rollen-IDs', () => {
  const cfg = normalizeGuildConfig({
    logChannel: CHANNEL,
    verify: { giveRoleId: ROLE },
    categories: { support: { name: 'Support', staffRoles: [ROLE], parent: CHANNEL } },
  });
  const { channelIds, roleIds } = collectConfigIds(cfg);
  assert.deepEqual(channelIds, [CHANNEL]);
  assert.deepEqual(roleIds, [ROLE]);
});

test('Dashboard-Speichern lädt nach Neuladen exakt dieselben Werte', () => {
  const flat = {
    honeypot_channel_id: CHANNEL,
    honeypot_enabled: true,
    honeypot_title: 'Falle',
    honeypot_description: 'Nicht schreiben',
    honeypot_kick_dm: 'Kick DM',
    honeypot_show_count: false,
    anti_invite: false,
    anti_spam: false,
    anti_link: true,
    anti_caps: true,
    anti_mass_mention: false,
    badword_filter: true,
    badwords: 'eins, zwei',
    security_ignored_channel_ids: CHANNEL,
    security_log_channel_id: CHANNEL,
    auto_timeout_minutes: 0,
    ticket_panel_title: 'Hilfe',
    ticket_panel_description: 'Beschreibung',
    ticket_panel_color: '#123456',
    ticket_log_channel_id: CHANNEL,
    ticket_max_open: 3,
    rating_enabled: false,
    rating_channel_id: CHANNEL,
    verify_channel_id: CHANNEL,
    verify_role_id: ROLE,
    verify_remove_role_id: ROLE,
    verify_log_channel_id: CHANNEL,
    verify_title: 'Verify',
    verify_description: 'Code eingeben',
    application_status_channel_id: CHANNEL,
    application_panel_title: 'Bewerbungen neu',
    application_panel_description: 'Bereich wählen',
  };
  // POST speichert dashboardToGuildConfig(...), GET liefert
  // guildConfigToDashboard(...) – beides muss verlustfrei sein.
  const saved = dashboardToGuildConfig(flat, defaultGuildConfig());
  assert.deepEqual(guildConfigToDashboard(saved), flat);
  // Und ein zweites Speichern des geladenen Stands ändert nichts.
  const savedAgain = dashboardToGuildConfig(guildConfigToDashboard(saved), saved);
  assert.deepEqual(savedAgain, saved);
});
