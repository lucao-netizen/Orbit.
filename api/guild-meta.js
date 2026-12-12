// api/guild-meta.js – Kanäle, Kategorien und Rollen für die Dropdowns.
// Rechte werden frisch über Discord geprüft (siehe _utils).
const { requireGuildAccess, botFetch, requireMethod, sendError } = require('./_utils');

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!requireMethod(req, res, ['GET'])) return;
  const guildId = String(req.query?.guildId || '').trim();
  try {
    if (!(await requireGuildAccess(req, res, guildId))) return;

    const [chRes, roleRes] = await Promise.all([
      botFetch(`/guilds/${guildId}/channels`),
      botFetch(`/guilds/${guildId}/roles`),
    ]);
    if (!chRes.ok || !roleRes.ok) {
      console.error(`[api/guild-meta] Discord HTTP channels=${chRes.status} roles=${roleRes.status}`);
      return sendError(res, 502, 'Discord ist gerade nicht erreichbar');
    }
    const channels = await chRes.json();
    const roles = await roleRes.json();
    return res.status(200).json({
      channels: channels
        .filter((c) => c.type === 0 || c.type === 5)
        .sort((a, b) => a.position - b.position)
        .map((c) => ({ id: c.id, name: c.name, parentId: c.parent_id })),
      categories: channels
        .filter((c) => c.type === 4)
        .sort((a, b) => a.position - b.position)
        .map((c) => ({ id: c.id, name: c.name })),
      roles: roles
        .filter((r) => r.id !== guildId && !r.managed)
        .sort((a, b) => b.position - a.position)
        .map((r) => ({ id: r.id, name: r.name })),
    });
  } catch (err) {
    console.error('[api/guild-meta]', err?.message || err);
    return sendError(res, 500, 'Interner Serverfehler');
  }
};
