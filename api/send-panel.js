// api/send-panel.js – echte Orbit-Panels über die Discord REST API senden.
//
// tickets:      Embed + Select-Menü ticket_select aus den Ticket-Kategorien
// bewerbung:    Embed + Select-Menü app_select aus den Bewerbungskategorien
// verification: Embed + Button v_start
// honeypot:     Warn-Embed im Honeypot-Kanal
// custom:       nur Embed/Nachricht, ausdrücklich kein bedienbares Panel
//
// Die Panel-Message-ID wird in Supabase (guild_configs) gespeichert, damit
// der Bot das Panel später aktualisieren kann.
const {
  requireGuildAccess,
  requireMethod,
  requireCsrf,
  parseJsonBody,
  sendError,
  isSnowflake,
  botFetch,
  rateLimit,
} = require('./_utils');
const { supabaseConfig } = require('../utils/env');
const { upsertRows, updateRows, supabaseFetch } = require('../utils/supabase');
const { normalizeGuildConfig } = require('../utils/config-schema');
const { readConfigRow, writeAuditLog } = require('./config');

function hexToInt(color, fallback) {
  if (typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color.trim())) {
    return parseInt(color.trim().slice(1), 16);
  }
  if (Number.isInteger(color) && color >= 0 && color <= 0xffffff) return color;
  return fallback;
}

function selectMenu(customId, placeholder, options) {
  return [{
    type: 1,
    components: [{
      type: 3,
      custom_id: customId,
      placeholder,
      min_values: 1,
      max_values: 1,
      options,
    }],
  }];
}

function buildPanelPayload(panelType, cfg, body) {
  const titleOverride = typeof body.title === 'string' && body.title.trim()
    ? body.title.trim().slice(0, 256)
    : null;
  const descriptionOverride = typeof body.description === 'string' && body.description.trim()
    ? body.description.trim().slice(0, 4096)
    : null;
  const color = hexToInt(body.color ?? body.embed?.color, hexToInt(cfg.panel.color, 0x5865f2));

  if (panelType === 'tickets') {
    const cats = Object.entries(cfg.categories || {});
    if (!cats.length) {
      return { error: 'Erstelle zuerst Ticket-Kategorien, bevor du ein Ticket-Panel sendest' };
    }
    return {
      embeds: [{
        title: titleOverride || cfg.panel.title,
        description: descriptionOverride || cfg.panel.description,
        color,
      }],
      components: selectMenu(
        'ticket_select',
        'Kategorie auswählen …',
        cats.slice(0, 25).map(([key, cat]) => ({
          label: String(cat.name).slice(0, 100),
          value: key,
          ...(cat.description ? { description: String(cat.description).slice(0, 100) } : {}),
        })),
      ),
    };
  }

  if (panelType === 'bewerbung' || panelType === 'applications') {
    const cats = Object.entries(cfg.applications?.categories || {});
    if (!cats.length) {
      return { error: 'Erstelle zuerst Bewerbungskategorien, bevor du ein Bewerbungs-Panel sendest' };
    }
    return {
      embeds: [{
        title: titleOverride || cfg.applications.panel.title,
        description: descriptionOverride || cfg.applications.panel.description,
        color,
      }],
      components: selectMenu(
        'app_select',
        'Bewerbungsbereich auswählen …',
        cats.slice(0, 25).map(([key, cat]) => ({
          label: `${cat.name} (${cat.status === 'closed' ? 'Geschlossen' : 'Offen'})`.slice(0, 100),
          value: key,
          ...(cat.description ? { description: String(cat.description).slice(0, 100) } : {}),
        })),
      ),
    };
  }

  if (panelType === 'verification') {
    return {
      embeds: [{
        title: titleOverride || cfg.verify.title,
        description: (descriptionOverride || cfg.verify.description).replace(/\\n/g, '\n'),
        color,
      }],
      components: [{
        type: 1,
        components: [{
          type: 2,
          style: 3,
          custom_id: 'v_start',
          label: 'Jetzt verifizieren',
          emoji: { name: '✅' },
        }],
      }],
    };
  }

  if (panelType === 'honeypot') {
    if (!cfg.honeypot.channelId) {
      return { error: 'Richte zuerst den Honeypot-Kanal ein' };
    }
    return {
      embeds: [{
        title: titleOverride || cfg.honeypot.title,
        description: (descriptionOverride || cfg.honeypot.description).replace(/\\n/g, '\n'),
        color: 0xed4245,
      }],
      components: [],
    };
  }

  if (panelType === 'custom') {
    return {
      embeds: [{
        title: titleOverride || 'Orbit',
        description: descriptionOverride || '',
        color,
      }],
      components: [],
    };
  }

  return { error: 'Unbekannter Panel-Typ' };
}

async function loadGuildConfig(guildId) {
  if (!supabaseConfig().configured) return normalizeGuildConfig(null);
  const { row } = await readConfigRow(guildId);
  return normalizeGuildConfig(row?.config);
}

// Panel-Message-ID per CAS in der Config speichern (2 Versuche bei
// gleichzeitigem Dashboard-/Bot-Save). Rückgabe: gespeichert ja/nein.
async function savePanelMessage(guildId, panelType, channelId, messageId) {
  if (!supabaseConfig().configured) return false;
  if (!['tickets', 'bewerbung', 'applications', 'verification', 'honeypot'].includes(panelType)) {
    return false;
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const { row, migratedSchema } = await readConfigRow(guildId);
      const cfg = normalizeGuildConfig(row?.config);
      if (panelType === 'tickets') cfg.panelMessage = { channelId, messageId };
      else if (panelType === 'verification') cfg.verify.panelMessage = { channelId, messageId };
      else if (panelType === 'honeypot') {
        cfg.honeypot.channelId = channelId;
        cfg.honeypot.panelMessageId = messageId;
      } else cfg.applications.panelMessage = { channelId, messageId };

      if (!migratedSchema) {
        await upsertRows('guild_configs', [{ guild_id: guildId, config: cfg }], 'guild_id');
        return true;
      }
      const payload = {
        config: cfg,
        updated_at: new Date().toISOString(),
        updated_by: 'dashboard-panel',
      };
      if (Number.isInteger(row?.version)) {
        const rows = await updateRows(
          'guild_configs',
          `guild_id=eq.${encodeURIComponent(guildId)}&version=eq.${row.version}`,
          { ...payload, version: row.version + 1 },
        );
        if (rows.length) return true;
        continue; // Konflikt: frisch laden und erneut versuchen
      }
      await supabaseFetch('/guild_configs', {
        method: 'POST',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify([{ guild_id: guildId, ...payload, version: 1 }]),
      });
      return true;
    } catch (err) {
      console.error('[api/send-panel] Panel-Message konnte nicht gespeichert werden:', err?.message || err);
      return false;
    }
  }
  return false;
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!requireMethod(req, res, ['POST'])) return;
  if (!requireCsrf(req, res)) return;

  try {
    let body;
    try {
      body = parseJsonBody(req);
    } catch {
      return sendError(res, 400, 'Ungültiger JSON-Body');
    }

    const guildId = String(body.guildId || body.guild_id || '').trim();
    const channelId = String(body.channelId || body.channel_id || '').trim();
    const panelType = String(body.panelType || body.type || 'tickets').trim().toLowerCase();

    const session = await requireGuildAccess(req, res, guildId);
    if (!session) return;
    if (!rateLimit(`panel:${session.user.id}:${guildId}`, 10, 60000)) {
      return sendError(res, 429, 'Zu viele Anfragen, bitte kurz warten');
    }
    if (!isSnowflake(channelId)) {
      return sendError(res, 400, 'Ungültige oder fehlende channelId');
    }

    const chRes = await botFetch(`/channels/${channelId}`);
    if (!chRes.ok) {
      console.error(`[api/send-panel] Kanalprüfung HTTP ${chRes.status}`);
      return sendError(res, 404, 'Kanal nicht gefunden');
    }
    const channel = await chRes.json();
    if (!channel.guild_id || String(channel.guild_id) !== guildId) {
      return sendError(res, 403, 'Der gewählte Kanal gehört nicht zu diesem Server');
    }
    if (![0, 5].includes(channel.type)) {
      return sendError(res, 400, 'Der gewählte Kanal ist kein Textkanal');
    }

    const cfg = await loadGuildConfig(guildId);
    const payload = buildPanelPayload(panelType, cfg, body);
    if (payload.error) return sendError(res, 400, payload.error);

    if (typeof body.content === 'string' && body.content.trim()) {
      payload.content = body.content.trim().slice(0, 2000);
    }
    payload.allowed_mentions = { parse: [] };

    const sendRes = await botFetch(`/channels/${channelId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!sendRes.ok) {
      console.error(`[api/send-panel] Discord HTTP ${sendRes.status}`);
      if (sendRes.status === 429) {
        const retryAfter = sendRes.headers.get('retry-after');
        if (retryAfter) res.setHeader('Retry-After', retryAfter);
        return sendError(res, 429, 'Discord-Rate-Limit erreicht. Bitte kurz warten.');
      }
      return sendError(res, 502, 'Panel konnte nicht an Discord gesendet werden');
    }

    const created = await sendRes.json();
    const panelMessageSaved = panelType === 'custom'
      ? null
      : await savePanelMessage(guildId, panelType, channelId, created.id);
    await writeAuditLog(guildId, session.user.id, 'panel.send', {
      panelType,
      channelId,
      messageId: created.id,
    });

    return res.status(200).json({
      ok: true,
      messageId: created.id,
      channelId: created.channel_id,
      panelMessageSaved,
      ...(panelMessageSaved === false
        ? { warning: 'Panel gesendet, aber die Panel-ID konnte nicht gespeichert werden. Der Bot kann es evtl. nicht aktualisieren.' }
        : {}),
    });
  } catch (err) {
    console.error('[api/send-panel]', err?.message || err);
    return sendError(res, 500, 'Interner Serverfehler');
  }
};

module.exports.buildPanelPayload = buildPanelPayload;
