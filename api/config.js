// api/config.js – Guild-Konfiguration lesen/speichern.
//
// Gespeichert wird in Supabase guild_configs.config exakt die Bot-Struktur
// (utils/config-schema.js). Das Frontend bekommt zusätzlich eine flache
// Ansicht (config) und darf flach oder verschachtelt (guildConfig) senden.
// Alte flache Datensätze werden beim Lesen migriert.
const {
  requireGuildAccess,
  requireMethod,
  requireCsrf,
  parseJsonBody,
  sendError,
  botFetch,
  rateLimit,
} = require('./_utils');
const { supabaseConfig } = require('../utils/env');
const { selectRows, upsertRows, updateRows, insertRows, supabaseFetch } = require('../utils/supabase');
const {
  normalizeGuildConfig,
  guildConfigToDashboard,
  dashboardToGuildConfig,
  validateDashboardConfig,
  deepMergeConfig,
  collectConfigIds,
  isPlainObject,
} = require('../utils/config-schema');

// Liest die Config-Zeile. Fällt auf das alte Schema (nur guild_id/config)
// zurück, solange die Phase-1-Migration in Supabase noch nicht gelaufen ist.
async function readConfigRow(guildId) {
  try {
    const rows = await selectRows(
      'guild_configs',
      `guild_id=eq.${encodeURIComponent(guildId)}&select=guild_id,config,version,updated_at,updated_by`,
    );
    return { row: rows[0] || null, migratedSchema: true };
  } catch (err) {
    if (err.status !== 400) throw err;
    const rows = await selectRows(
      'guild_configs',
      `guild_id=eq.${encodeURIComponent(guildId)}&select=guild_id,config`,
    );
    return { row: rows[0] || null, migratedSchema: false };
  }
}

// Compare-and-Swap: nur schreiben, wenn die Version noch die gelesene ist.
// Rückgabe: gespeicherte Zeile oder null bei Konflikt.
async function writeConfigRow(guildId, config, userId, migratedSchema, currentVersion) {
  if (!migratedSchema) {
    const rows = await upsertRows('guild_configs', [{ guild_id: guildId, config }], 'guild_id');
    return Array.isArray(rows) ? rows[0] : null;
  }
  const payload = {
    config,
    updated_at: new Date().toISOString(),
    updated_by: userId,
  };
  if (Number.isInteger(currentVersion)) {
    const rows = await updateRows(
      'guild_configs',
      `guild_id=eq.${encodeURIComponent(guildId)}&version=eq.${currentVersion}`,
      { ...payload, version: currentVersion + 1 },
    );
    return rows[0] || null;
  }
  try {
    const rows = await supabaseFetch('/guild_configs', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify([{ guild_id: guildId, ...payload, version: 1 }]),
    });
    return Array.isArray(rows) ? rows[0] : null;
  } catch (err) {
    if (err.status === 409) return null;
    throw err;
  }
}

// Prüft geänderte Kanal-/Rollen-IDs auf Guild-Zugehörigkeit und Typ.
// Unveränderte (evtl. veraltete) IDs blockieren das Speichern nicht.
async function validateConfigIdsBelongToGuild(guildId, config, existing) {
  const next = collectConfigIds(config);
  const before = existing ? collectConfigIds(existing) : { textChannelIds: [], categoryIds: [], roleIds: [] };
  const changedText = next.textChannelIds.filter((id) => !before.textChannelIds.includes(id));
  const changedCategories = next.categoryIds.filter((id) => !before.categoryIds.includes(id));
  const changedRoles = next.roleIds.filter((id) => !before.roleIds.includes(id));
  if (!changedText.length && !changedCategories.length && !changedRoles.length) return null;

  const [chRes, roleRes] = await Promise.all([
    botFetch(`/guilds/${guildId}/channels`),
    botFetch(`/guilds/${guildId}/roles`),
  ]);
  if (!chRes.ok || !roleRes.ok) {
    console.error(`[api/config] ID-Prüfung HTTP channels=${chRes.status} roles=${roleRes.status}`);
    return 'Discord ist gerade nicht erreichbar';
  }
  const channels = await chRes.json();
  const roles = await roleRes.json();
  const channelById = new Map(channels.map((c) => [String(c.id), c]));
  const roleById = new Map(roles.map((r) => [String(r.id), r]));

  for (const id of changedText) {
    const channel = channelById.get(id);
    if (!channel) return 'Ein gewählter Kanal gehört nicht zu diesem Server';
    if (![0, 5].includes(channel.type)) return 'Ein gewählter Kanal ist kein Textkanal';
  }
  for (const id of changedCategories) {
    const channel = channelById.get(id);
    if (!channel) return 'Eine gewählte Kategorie gehört nicht zu diesem Server';
    if (channel.type !== 4) return 'Eine gewählte Kategorie ist keine Kategorie';
  }
  for (const id of changedRoles) {
    if (id === String(guildId)) return 'Die @everyone-Rolle kann hier nicht gewählt werden';
    const role = roleById.get(id);
    if (!role) return 'Eine gewählte Rolle gehört nicht zu diesem Server';
    if (role.managed) return 'Eine gewählte Rolle wird von einer Integration verwaltet';
  }
  return null;
}

async function writeAuditLog(guildId, actorId, action, details) {
  try {
    await insertRows('audit_log', [{
      guild_id: guildId,
      actor_id: actorId,
      action,
      details: details || {},
    }]);
  } catch (err) {
    // Audit ist wichtig, darf das Speichern aber nicht rückwirkend als
    // fehlgeschlagen darstellen. Fehler bleibt im Server-Log sichtbar.
    console.error('[api/config] Audit-Log fehlgeschlagen:', err?.message || err);
  }
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!requireMethod(req, res, ['GET', 'POST'])) return;

  if (!supabaseConfig().configured) {
    console.error('[api/config] SUPABASE_URL oder serverseitiger Supabase-Key fehlt');
    return sendError(res, 500, 'Server ist nicht vollständig konfiguriert');
  }

  try {
    if (req.method === 'GET') {
      const guildId = String(req.query?.guildId || '').trim();
      if (!(await requireGuildAccess(req, res, guildId))) return;

      const { row } = await readConfigRow(guildId);
      const guildConfig = normalizeGuildConfig(row?.config);
      return res.status(200).json({
        config: guildConfigToDashboard(guildConfig),
        guildConfig,
        version: row?.version ?? null,
        updatedAt: row?.updated_at ?? null,
      });
    }

    // POST
    if (!requireCsrf(req, res)) return;
    let body;
    try {
      body = parseJsonBody(req);
    } catch {
      return sendError(res, 400, 'Ungültiger JSON-Body');
    }

    const guildId = String(body.guildId || body.guild_id || '').trim();
    const session = await requireGuildAccess(req, res, guildId);
    if (!session) return;
    if (!rateLimit(`config:${session.user.id}:${guildId}`, 30, 60000)) {
      return sendError(res, 429, 'Zu viele Anfragen, bitte kurz warten');
    }

    const { row, migratedSchema } = await readConfigRow(guildId);
    const existing = normalizeGuildConfig(row?.config);
    const currentVersion = Number.isInteger(row?.version) ? row.version : null;

    if (migratedSchema && currentVersion !== null
      && Number(body.version) !== currentVersion) {
      return res.status(409).json({
        error: 'Die Konfiguration wurde inzwischen geändert. Bitte neu laden.',
        code: 'version_conflict',
        version: currentVersion,
      });
    }

    let nextConfig;
    if (isPlainObject(body.guildConfig)) {
      nextConfig = normalizeGuildConfig(deepMergeConfig(existing, body.guildConfig));
    } else {
      const flat = isPlainObject(body.config) ? body.config : body;
      const errors = validateDashboardConfig(flat);
      if (errors.length) return sendError(res, 400, errors[0]);
      nextConfig = dashboardToGuildConfig(flat, existing);
    }

    const idError = await validateConfigIdsBelongToGuild(guildId, nextConfig, existing);
    if (idError) {
      const status = idError.includes('nicht erreichbar') ? 502 : 400;
      return sendError(res, status, idError);
    }

    const saved = await writeConfigRow(
      guildId,
      nextConfig,
      session.user.id,
      migratedSchema,
      currentVersion,
    );
    if (!saved) {
      return res.status(409).json({
        error: 'Die Konfiguration wurde inzwischen geändert. Bitte neu laden.',
        code: 'version_conflict',
      });
    }
    const nextVersion = saved.version ?? (currentVersion ?? 0) + 1;
    await writeAuditLog(guildId, session.user.id, 'config.update', {
      version: migratedSchema ? nextVersion : null,
    });

    return res.status(200).json({
      ok: true,
      config: guildConfigToDashboard(nextConfig),
      guildConfig: nextConfig,
      version: saved?.version ?? (migratedSchema ? nextVersion : null),
      updatedAt: saved?.updated_at ?? null,
    });
  } catch (err) {
    console.error('[api/config]', err?.message || err);
    return sendError(res, 502, 'Konfiguration konnte nicht geladen oder gespeichert werden');
  }
};

module.exports.readConfigRow = readConfigRow;
module.exports.writeAuditLog = writeAuditLog;
