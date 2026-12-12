// Gemeinsames Konfigurationsschema für Bot und Dashboard.
//
// guild_configs.config enthält exakt die Bot-Struktur (ohne Laufzeitdaten).
// Das Dashboard-Formular nutzt eine flache Ansicht; dashboardToGuildConfig()
// und guildConfigToDashboard() bilden beide Richtungen ab. Alte flache
// Dashboard-Felder werden beim Lesen migriert, erfundene Felder ohne
// Bot-Funktion werden verworfen.

const SNOWFLAKE_RE = /^\d{15,22}$/;

const HONEYPOT_DEFAULT_TITLE = '🚨 HONEYPOT-FALLE — NICHT SCHREIBEN! 🚨';
const HONEYPOT_DEFAULT_DESCRIPTION =
  '⛔ **STOPP! Dieser Kanal ist eine automatische Sicherheitsfalle.**\n\n' +
  '• Echte Mitglieder dürfen hier **auf keinen Fall** schreiben.\n' +
  '• Jede Nachricht löst sofort einen **automatischen Kick** aus.\n' +
  '• Dient zum Abfangen von Spam-, Raid- und Bot-Accounts.';
const HONEYPOT_DEFAULT_DM =
  'Du wurdest auf **{server}** automatisch gekickt, weil du im Honeypot-Kanal (**#{kanal}**) eine Nachricht gesendet hast.';

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function defaultGuildConfig() {
  return {
    panel: {
      title: 'Support',
      description: 'Wähle unten eine Kategorie, um ein Ticket zu öffnen.',
      color: '#5865F2',
    },
    categories: {},
    logChannel: null,
    ratingChannel: null,
    ratingEnabled: true,
    maxTickets: 1,
    panelMessage: null,
    applications: {
      categories: {},
      statusChannelId: null,
      panelMessage: null,
      panel: {
        title: '📋 Bewerbungen',
        description: 'Wähle unten den Bereich aus, für den du dich bewerben möchtest.',
      },
    },
    verify: {
      channelId: null,
      giveRoleId: null,
      removeRoleId: null,
      logChannelId: null,
      panelMessage: null,
      title: '🛡️ Server-Verifizierung',
      description: 'Klicke auf **Jetzt verifizieren**, gib den angezeigten Code ein und schalte den Server frei.',
    },
    honeypot: {
      channelId: null,
      panelMessageId: null,
      showKickCount: true,
      enabled: false,
      title: HONEYPOT_DEFAULT_TITLE,
      description: HONEYPOT_DEFAULT_DESCRIPTION,
      kickDm: HONEYPOT_DEFAULT_DM,
    },
    security: {
      antiInvite: true,
      antiLink: false,
      antiSpam: true,
      antiCaps: false,
      antiMassMention: true,
      antiBadword: false,
      badwords: [],
      timeoutMinutes: 5,
      ignoredChannels: [],
      logChannelId: null,
    },
  };
}

function defaultGuildRuntime() {
  return {
    tickets: {},
    ratings: [],
    panelMessage: null,
    appDrafts: {},
    appSubmissions: {},
    applicationsPanelMessage: null,
    verifyCodes: {},
    honeypotKickCount: 0,
    honeypotPanelMessageId: null,
  };
}

function cleanString(value, maxLength, fallback = '') {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLength) : fallback;
}

function cleanSnowflake(value) {
  if (value === null || value === undefined || value === '') return null;
  const id = String(value).trim();
  return SNOWFLAKE_RE.test(id) ? id : null;
}

function cleanBoolean(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

function cleanInt(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function cleanSnowflakeList(value, maxItems = 100) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(cleanSnowflake).filter(Boolean))].slice(0, maxItems);
}

function cleanStringList(value, maxItems, maxLength) {
  const raw = Array.isArray(value)
    ? value
    : (typeof value === 'string' ? value.split(/[|,\n]/g) : []);
  return [...new Set(raw.map((item) => cleanString(String(item || ''), maxLength)).filter(Boolean))]
    .slice(0, maxItems);
}

function cleanColor(value, fallback) {
  const color = cleanString(value, 7, '');
  return /^#[0-9a-f]{6}$/i.test(color) ? color : fallback;
}

function sanitizeTicketCategories(value) {
  if (!isPlainObject(value)) return {};
  const out = {};
  for (const [rawKey, raw] of Object.entries(value).slice(0, 25)) {
    if (!isPlainObject(raw)) continue;
    const key = cleanString(rawKey, 30).toLowerCase().replace(/[^a-z0-9äöüß-]+/g, '-');
    const name = cleanString(raw.name, 100);
    if (!key || !name) continue;
    out[key] = {
      name,
      emoji: cleanString(raw.emoji, 64) || null,
      description: cleanString(raw.description, 100) || null,
      staffRoles: cleanSnowflakeList(raw.staffRoles || (raw.staffRole ? [raw.staffRole] : []), 5),
      capacity: raw.capacity === null || raw.capacity === undefined
        ? null
        : cleanInt(raw.capacity, null, 1, 500),
      parent: cleanSnowflake(raw.parent),
      welcome: cleanString(raw.welcome, 2000) || null,
    };
  }
  return out;
}

function sanitizeApplicationCategories(value) {
  if (!isPlainObject(value)) return {};
  const out = {};
  for (const [rawKey, raw] of Object.entries(value).slice(0, 25)) {
    if (!isPlainObject(raw)) continue;
    const key = cleanString(rawKey, 30).toLowerCase().replace(/[^a-z0-9äöüß-]+/g, '-');
    const name = cleanString(raw.name, 100);
    if (!key || !name) continue;
    out[key] = {
      name,
      emoji: cleanString(raw.emoji, 64) || '📋',
      description: cleanString(raw.description, 100) || `Bewerbung für ${name}`,
      channelId: cleanSnowflake(raw.channelId),
      acceptedChannelId: cleanSnowflake(raw.acceptedChannelId),
      rejectedChannelId: cleanSnowflake(raw.rejectedChannelId),
      status: raw.status === 'closed' ? 'closed' : 'open',
      closedMessage: cleanString(
        raw.closedMessage,
        2000,
        `Leider sind Bewerbungen für **${name}** aktuell geschlossen.`,
      ),
      questions: cleanStringList(raw.questions, 15, 500),
    };
  }
  return out;
}

// Erkennt das alte flache Dashboard-Schema und bildet es auf Bot-Felder ab.
// Felder ohne Bot-Funktion (tickets_enabled, ticket_category_id,
// ticket_support_role_id, ticket_welcome_message, verification_enabled,
// verify_success_message, review_*, message/member/mod-Logs,
// default_timeout_minutes) werden bewusst nicht übernommen.
function legacyDashboardToGuildConfig(flat) {
  const cfg = defaultGuildConfig();
  if (!isPlainObject(flat)) return cfg;

  cfg.honeypot.channelId = cleanSnowflake(flat.honeypot_channel_id);
  cfg.honeypot.kickDm = cleanString(flat.honeypot_kick_dm, 2000, cfg.honeypot.kickDm);
  cfg.honeypot.showKickCount = cleanBoolean(flat.honeypot_show_count, cfg.honeypot.showKickCount);

  cfg.security.antiInvite = cleanBoolean(flat.anti_invite, cfg.security.antiInvite);
  cfg.security.antiSpam = cleanBoolean(flat.anti_spam, cfg.security.antiSpam);
  cfg.security.antiLink = cleanBoolean(flat.anti_link, cfg.security.antiLink);
  cfg.security.antiCaps = cleanBoolean(flat.anti_caps, cfg.security.antiCaps);
  cfg.security.antiBadword = cleanBoolean(flat.badword_filter, cfg.security.antiBadword);
  cfg.security.timeoutMinutes = cleanInt(
    flat.auto_timeout_minutes,
    cfg.security.timeoutMinutes,
    0,
    1440,
  );

  cfg.logChannel = cleanSnowflake(flat.ticket_log_channel_id);
  cfg.maxTickets = cleanInt(flat.ticket_max_open, cfg.maxTickets, 1, 10);
  cfg.ratingEnabled = cleanBoolean(flat.reviews_enabled, cfg.ratingEnabled);
  cfg.ratingChannel = cleanSnowflake(flat.review_channel_id);

  cfg.verify.channelId = cleanSnowflake(flat.verify_channel_id);
  cfg.verify.giveRoleId = cleanSnowflake(flat.verify_role_id);
  cfg.verify.logChannelId = cleanSnowflake(flat.verify_log_channel_id);

  return cfg;
}

function looksLikeLegacyDashboardConfig(value) {
  if (!isPlainObject(value)) return false;
  return [
    'honeypot_channel_id',
    'anti_invite',
    'ticket_log_channel_id',
    'verify_channel_id',
    'reviews_enabled',
    'mod_log_channel_id',
  ].some((key) => Object.prototype.hasOwnProperty.call(value, key));
}

// Normalisiert eine Bot-Konfiguration. Unbekannte Felder und Laufzeitdaten
// werden entfernt, Defaults entsprechen den Bot-Modulen.
function normalizeGuildConfig(input) {
  if (looksLikeLegacyDashboardConfig(input)) return legacyDashboardToGuildConfig(input);

  const defaults = defaultGuildConfig();
  const src = isPlainObject(input) ? input : {};
  const panel = isPlainObject(src.panel) ? src.panel : {};
  const applications = isPlainObject(src.applications) ? src.applications : {};
  const applicationPanel = isPlainObject(applications.panel) ? applications.panel : {};
  const verify = isPlainObject(src.verify) ? src.verify : {};
  const honeypot = isPlainObject(src.honeypot) ? src.honeypot : {};
  const security = isPlainObject(src.security) ? src.security : {};

  return {
    panel: {
      title: cleanString(panel.title, 256, defaults.panel.title),
      description: cleanString(panel.description, 4096, defaults.panel.description),
      color: cleanColor(panel.color, defaults.panel.color),
    },
    categories: sanitizeTicketCategories(src.categories),
    logChannel: cleanSnowflake(src.logChannel),
    ratingChannel: cleanSnowflake(src.ratingChannel),
    ratingEnabled: cleanBoolean(src.ratingEnabled, defaults.ratingEnabled),
    maxTickets: cleanInt(src.maxTickets, defaults.maxTickets, 1, 10),
    panelMessage: isPlainObject(src.panelMessage)
      && cleanSnowflake(src.panelMessage.channelId)
      && cleanSnowflake(src.panelMessage.messageId)
      ? {
        channelId: cleanSnowflake(src.panelMessage.channelId),
        messageId: cleanSnowflake(src.panelMessage.messageId),
      }
      : null,
    applications: {
      categories: sanitizeApplicationCategories(applications.categories),
      statusChannelId: cleanSnowflake(applications.statusChannelId),
      panelMessage: isPlainObject(applications.panelMessage)
        && cleanSnowflake(applications.panelMessage.channelId)
        && cleanSnowflake(applications.panelMessage.messageId)
        ? {
          channelId: cleanSnowflake(applications.panelMessage.channelId),
          messageId: cleanSnowflake(applications.panelMessage.messageId),
        }
        : null,
      panel: {
        title: cleanString(applicationPanel.title, 256, defaults.applications.panel.title),
        description: cleanString(
          applicationPanel.description,
          4096,
          defaults.applications.panel.description,
        ),
      },
    },
    verify: {
      channelId: cleanSnowflake(verify.channelId),
      giveRoleId: cleanSnowflake(verify.giveRoleId),
      removeRoleId: cleanSnowflake(verify.removeRoleId),
      logChannelId: cleanSnowflake(verify.logChannelId),
      panelMessage: isPlainObject(verify.panelMessage)
        && cleanSnowflake(verify.panelMessage.channelId)
        && cleanSnowflake(verify.panelMessage.messageId)
        ? {
          channelId: cleanSnowflake(verify.panelMessage.channelId),
          messageId: cleanSnowflake(verify.panelMessage.messageId),
        }
        : null,
      title: cleanString(verify.title, 256, defaults.verify.title),
      description: cleanString(verify.description, 4096, defaults.verify.description),
    },
    honeypot: {
      channelId: cleanSnowflake(honeypot.channelId),
      panelMessageId: cleanSnowflake(honeypot.panelMessageId),
      showKickCount: cleanBoolean(honeypot.showKickCount, defaults.honeypot.showKickCount),
      enabled: cleanBoolean(honeypot.enabled, defaults.honeypot.enabled),
      title: cleanString(honeypot.title, 256, defaults.honeypot.title),
      description: cleanString(honeypot.description, 4096, defaults.honeypot.description),
      kickDm: cleanString(honeypot.kickDm, 2000, defaults.honeypot.kickDm),
    },
    security: {
      antiInvite: cleanBoolean(security.antiInvite, defaults.security.antiInvite),
      antiLink: cleanBoolean(security.antiLink, defaults.security.antiLink),
      antiSpam: cleanBoolean(security.antiSpam, defaults.security.antiSpam),
      antiCaps: cleanBoolean(security.antiCaps, defaults.security.antiCaps),
      antiMassMention: cleanBoolean(
        security.antiMassMention,
        defaults.security.antiMassMention,
      ),
      antiBadword: cleanBoolean(security.antiBadword, defaults.security.antiBadword),
      badwords: cleanStringList(security.badwords, 100, 100)
        .map((word) => word.toLowerCase()),
      timeoutMinutes: cleanInt(
        security.timeoutMinutes,
        defaults.security.timeoutMinutes,
        0,
        1440,
      ),
      ignoredChannels: cleanSnowflakeList(security.ignoredChannels, 100),
      logChannelId: cleanSnowflake(security.logChannelId),
    },
  };
}

function deepMergeConfig(base, patch) {
  const out = clone(base);
  if (!isPlainObject(patch)) return out;
  for (const [key, value] of Object.entries(patch)) {
    if (isPlainObject(value) && isPlainObject(out[key])) {
      out[key] = deepMergeConfig(out[key], value);
    } else if (value !== undefined) {
      out[key] = clone(value);
    }
  }
  return out;
}

// Flache Dashboard-Ansicht. Nur Felder mit echter Bot-Funktion.
function guildConfigToDashboard(input) {
  const cfg = normalizeGuildConfig(input);
  return {
    honeypot_channel_id: cfg.honeypot.channelId || '',
    honeypot_enabled: cfg.honeypot.enabled,
    honeypot_title: cfg.honeypot.title,
    honeypot_description: cfg.honeypot.description,
    honeypot_kick_dm: cfg.honeypot.kickDm,
    honeypot_show_count: cfg.honeypot.showKickCount,
    anti_invite: cfg.security.antiInvite,
    anti_spam: cfg.security.antiSpam,
    anti_link: cfg.security.antiLink,
    anti_caps: cfg.security.antiCaps,
    anti_mass_mention: cfg.security.antiMassMention,
    badword_filter: cfg.security.antiBadword,
    badwords: cfg.security.badwords.join(', '),
    security_ignored_channel_ids: cfg.security.ignoredChannels.join(', '),
    security_log_channel_id: cfg.security.logChannelId || '',
    auto_timeout_minutes: cfg.security.timeoutMinutes,
    ticket_panel_title: cfg.panel.title,
    ticket_panel_description: cfg.panel.description,
    ticket_panel_color: cfg.panel.color,
    ticket_log_channel_id: cfg.logChannel || '',
    ticket_max_open: cfg.maxTickets,
    rating_enabled: cfg.ratingEnabled,
    rating_channel_id: cfg.ratingChannel || '',
    verify_channel_id: cfg.verify.channelId || '',
    verify_role_id: cfg.verify.giveRoleId || '',
    verify_remove_role_id: cfg.verify.removeRoleId || '',
    verify_log_channel_id: cfg.verify.logChannelId || '',
    verify_title: cfg.verify.title,
    verify_description: cfg.verify.description,
    application_status_channel_id: cfg.applications.statusChannelId || '',
    application_panel_title: cfg.applications.panel.title,
    application_panel_description: cfg.applications.panel.description,
  };
}

const DASHBOARD_ID_FIELDS = [
  'honeypot_channel_id',
  'security_log_channel_id',
  'ticket_log_channel_id',
  'rating_channel_id',
  'verify_channel_id',
  'verify_role_id',
  'verify_remove_role_id',
  'verify_log_channel_id',
  'application_status_channel_id',
];

function validateDashboardConfig(flat) {
  const errors = [];
  if (!isPlainObject(flat)) return ['Konfiguration fehlt'];
  for (const field of DASHBOARD_ID_FIELDS) {
    const value = flat[field];
    if (value !== undefined && value !== null && String(value).trim() !== ''
      && !SNOWFLAKE_RE.test(String(value).trim())) {
      errors.push(`${field} muss eine gültige Discord-ID sein`);
    }
  }
  if (flat.security_ignored_channel_ids !== undefined) {
    const ids = cleanStringList(flat.security_ignored_channel_ids, 100, 32);
    if (ids.some((id) => !SNOWFLAKE_RE.test(id))) {
      errors.push('security_ignored_channel_ids enthält eine ungültige Discord-ID');
    }
  }
  if (flat.ticket_panel_color !== undefined && String(flat.ticket_panel_color).trim()
    && !/^#[0-9a-f]{6}$/i.test(String(flat.ticket_panel_color).trim())) {
    errors.push('ticket_panel_color muss eine Hex-Farbe wie #5865F2 sein');
  }
  return errors;
}

// Bildet die flache Dashboard-Ansicht auf die Bot-Struktur ab und erhält
// nicht im Formular abgebildete Teile (z. B. Kategorien) aus existing.
function dashboardToGuildConfig(flat, existing) {
  const cfg = normalizeGuildConfig(existing);
  if (!isPlainObject(flat)) return cfg;
  const has = (key) => Object.prototype.hasOwnProperty.call(flat, key);

  if (has('honeypot_channel_id')) cfg.honeypot.channelId = cleanSnowflake(flat.honeypot_channel_id);
  if (has('honeypot_enabled')) cfg.honeypot.enabled = cleanBoolean(flat.honeypot_enabled, cfg.honeypot.enabled);
  if (has('honeypot_title')) cfg.honeypot.title = cleanString(flat.honeypot_title, 256, cfg.honeypot.title);
  if (has('honeypot_description')) cfg.honeypot.description = cleanString(flat.honeypot_description, 4096, cfg.honeypot.description);
  if (has('honeypot_kick_dm')) cfg.honeypot.kickDm = cleanString(flat.honeypot_kick_dm, 2000, cfg.honeypot.kickDm);
  if (has('honeypot_show_count')) cfg.honeypot.showKickCount = cleanBoolean(flat.honeypot_show_count, cfg.honeypot.showKickCount);

  if (has('anti_invite')) cfg.security.antiInvite = cleanBoolean(flat.anti_invite, cfg.security.antiInvite);
  if (has('anti_spam')) cfg.security.antiSpam = cleanBoolean(flat.anti_spam, cfg.security.antiSpam);
  if (has('anti_link')) cfg.security.antiLink = cleanBoolean(flat.anti_link, cfg.security.antiLink);
  if (has('anti_caps')) cfg.security.antiCaps = cleanBoolean(flat.anti_caps, cfg.security.antiCaps);
  if (has('anti_mass_mention')) cfg.security.antiMassMention = cleanBoolean(flat.anti_mass_mention, cfg.security.antiMassMention);
  if (has('badword_filter')) cfg.security.antiBadword = cleanBoolean(flat.badword_filter, cfg.security.antiBadword);
  if (has('badwords')) {
    cfg.security.badwords = cleanStringList(flat.badwords, 100, 100)
      .map((word) => word.toLowerCase());
  }
  if (has('security_ignored_channel_ids')) {
    cfg.security.ignoredChannels = cleanSnowflakeList(
      cleanStringList(flat.security_ignored_channel_ids, 100, 32),
      100,
    );
  }
  if (has('security_log_channel_id')) cfg.security.logChannelId = cleanSnowflake(flat.security_log_channel_id);
  if (has('auto_timeout_minutes')) {
    cfg.security.timeoutMinutes = cleanInt(flat.auto_timeout_minutes, cfg.security.timeoutMinutes, 0, 1440);
  }

  if (has('ticket_panel_title')) cfg.panel.title = cleanString(flat.ticket_panel_title, 256, cfg.panel.title);
  if (has('ticket_panel_description')) cfg.panel.description = cleanString(flat.ticket_panel_description, 4096, cfg.panel.description);
  if (has('ticket_panel_color')) cfg.panel.color = cleanColor(flat.ticket_panel_color, cfg.panel.color);
  if (has('ticket_log_channel_id')) cfg.logChannel = cleanSnowflake(flat.ticket_log_channel_id);
  if (has('ticket_max_open')) cfg.maxTickets = cleanInt(flat.ticket_max_open, cfg.maxTickets, 1, 10);
  if (has('rating_enabled')) cfg.ratingEnabled = cleanBoolean(flat.rating_enabled, cfg.ratingEnabled);
  if (has('rating_channel_id')) cfg.ratingChannel = cleanSnowflake(flat.rating_channel_id);

  if (has('verify_channel_id')) cfg.verify.channelId = cleanSnowflake(flat.verify_channel_id);
  if (has('verify_role_id')) cfg.verify.giveRoleId = cleanSnowflake(flat.verify_role_id);
  if (has('verify_remove_role_id')) cfg.verify.removeRoleId = cleanSnowflake(flat.verify_remove_role_id);
  if (has('verify_log_channel_id')) cfg.verify.logChannelId = cleanSnowflake(flat.verify_log_channel_id);
  if (has('verify_title')) cfg.verify.title = cleanString(flat.verify_title, 256, cfg.verify.title);
  if (has('verify_description')) cfg.verify.description = cleanString(flat.verify_description, 4096, cfg.verify.description);

  if (has('application_status_channel_id')) {
    cfg.applications.statusChannelId = cleanSnowflake(flat.application_status_channel_id);
  }
  if (has('application_panel_title')) {
    cfg.applications.panel.title = cleanString(flat.application_panel_title, 256, cfg.applications.panel.title);
  }
  if (has('application_panel_description')) {
    cfg.applications.panel.description = cleanString(
      flat.application_panel_description,
      4096,
      cfg.applications.panel.description,
    );
  }

  // Alte Dashboard-Felder als Eingabe weiter akzeptieren (Mapping oben in
  // legacyDashboardToGuildConfig), aber nur wenn neue Felder fehlen.
  if (!has('rating_enabled') && has('reviews_enabled')) {
    cfg.ratingEnabled = cleanBoolean(flat.reviews_enabled, cfg.ratingEnabled);
  }
  if (!has('rating_channel_id') && has('review_channel_id')) {
    cfg.ratingChannel = cleanSnowflake(flat.review_channel_id);
  }

  return normalizeGuildConfig(cfg);
}

// Alle Kanal-/Rollen-IDs einer Konfiguration für die Guild-Zugehörigkeits-
// und Typprüfung (Textkanal vs. Kategorie vs. Rolle).
function collectConfigIds(cfg) {
  const normalized = normalizeGuildConfig(cfg);
  const textChannelIds = new Set();
  const categoryIds = new Set();
  const roleIds = new Set();
  const addText = (id) => { if (id) textChannelIds.add(id); };
  const addCategory = (id) => { if (id) categoryIds.add(id); };
  const addRole = (id) => { if (id) roleIds.add(id); };

  addText(normalized.logChannel);
  addText(normalized.ratingChannel);
  addText(normalized.applications.statusChannelId);
  addText(normalized.verify.channelId);
  addText(normalized.verify.logChannelId);
  addText(normalized.honeypot.channelId);
  addText(normalized.security.logChannelId);
  normalized.security.ignoredChannels.forEach(addText);
  addText(normalized.panelMessage?.channelId);
  addText(normalized.applications.panelMessage?.channelId);
  addText(normalized.verify.panelMessage?.channelId);
  Object.values(normalized.categories).forEach((cat) => {
    addCategory(cat.parent);
    cat.staffRoles.forEach(addRole);
  });
  Object.values(normalized.applications.categories).forEach((cat) => {
    addText(cat.channelId);
    addText(cat.acceptedChannelId);
    addText(cat.rejectedChannelId);
  });
  addRole(normalized.verify.giveRoleId);
  addRole(normalized.verify.removeRoleId);

  return {
    channelIds: [...new Set([...textChannelIds, ...categoryIds])],
    textChannelIds: [...textChannelIds],
    categoryIds: [...categoryIds],
    roleIds: [...roleIds],
  };
}

// Trennt ein komplettes Guild-Objekt aus data.json in Konfiguration und
// Laufzeitdaten, wie sie in Supabase gespeichert werden.
function splitGuildData(guildData) {
  const src = isPlainObject(guildData) ? guildData : {};
  const config = normalizeGuildConfig(src);
  const runtime = {
    tickets: isPlainObject(src.tickets) ? clone(src.tickets) : {},
    ratings: Array.isArray(src.ratings) ? clone(src.ratings) : [],
    panelMessage: isPlainObject(src.panelMessage) ? clone(src.panelMessage) : null,
    appDrafts: isPlainObject(src.appDrafts) ? clone(src.appDrafts) : {},
    appSubmissions: isPlainObject(src.appSubmissions) ? clone(src.appSubmissions) : {},
    applicationsPanelMessage: isPlainObject(src.applications?.panelMessage)
      ? clone(src.applications.panelMessage)
      : null,
    verifyCodes: isPlainObject(src.verifyCodes) ? clone(src.verifyCodes) : {},
    honeypotKickCount: cleanInt(src.honeypot?.kickCount, 0, 0, Number.MAX_SAFE_INTEGER),
    honeypotPanelMessageId: cleanSnowflake(src.honeypot?.panelMessageId),
  };
  return { config, runtime };
}

function normalizeGuildRuntime(input) {
  const defaults = defaultGuildRuntime();
  const src = isPlainObject(input) ? input : {};
  return {
    tickets: isPlainObject(src.tickets) ? clone(src.tickets) : defaults.tickets,
    ratings: Array.isArray(src.ratings) ? clone(src.ratings) : defaults.ratings,
    panelMessage: isPlainObject(src.panelMessage) ? clone(src.panelMessage) : null,
    appDrafts: isPlainObject(src.appDrafts) ? clone(src.appDrafts) : {},
    appSubmissions: isPlainObject(src.appSubmissions) ? clone(src.appSubmissions) : {},
    applicationsPanelMessage: isPlainObject(src.applicationsPanelMessage)
      ? clone(src.applicationsPanelMessage)
      : null,
    verifyCodes: isPlainObject(src.verifyCodes) ? clone(src.verifyCodes) : {},
    honeypotKickCount: cleanInt(src.honeypotKickCount, 0, 0, Number.MAX_SAFE_INTEGER),
    honeypotPanelMessageId: cleanSnowflake(src.honeypotPanelMessageId),
  };
}

// Baut aus Konfiguration + Laufzeitdaten wieder das Objekt, das die
// Bot-Module über cfg(guildId) erwarten.
function mergeGuildData(configInput, runtimeInput) {
  const config = normalizeGuildConfig(configInput);
  const runtime = normalizeGuildRuntime(runtimeInput);
  return {
    ...config,
    tickets: runtime.tickets,
    ratings: runtime.ratings,
    panelMessage: config.panelMessage || runtime.panelMessage,
    appDrafts: runtime.appDrafts,
    appSubmissions: runtime.appSubmissions,
    applications: {
      ...config.applications,
      panelMessage: config.applications.panelMessage || runtime.applicationsPanelMessage,
    },
    verifyCodes: runtime.verifyCodes,
    honeypot: {
      ...config.honeypot,
      kickCount: runtime.honeypotKickCount,
      panelMessageId: config.honeypot.panelMessageId || runtime.honeypotPanelMessageId,
    },
  };
}

module.exports = {
  SNOWFLAKE_RE,
  isPlainObject,
  clone,
  defaultGuildConfig,
  defaultGuildRuntime,
  cleanSnowflake,
  looksLikeLegacyDashboardConfig,
  legacyDashboardToGuildConfig,
  normalizeGuildConfig,
  normalizeGuildRuntime,
  deepMergeConfig,
  guildConfigToDashboard,
  dashboardToGuildConfig,
  validateDashboardConfig,
  collectConfigIds,
  splitGuildData,
  mergeGuildData,
};
