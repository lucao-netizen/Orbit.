// api/guild-meta.js – Kanäle, Kategorien und Rollen für die Dropdowns
const { requireGuildAccess, botToken, botFetch } = require('./_utils');

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const guildId = String(req.query.guildId || '').trim();
  if (!requireGuildAccess(req, res, guildId)) return;
  if (!botToken()) return res.status(500).json({ error: 'DISCORD_TOKEN fehlt in Vercel' });

  try {
    const [chRes, roleRes] = await Promise.all([botFetch(`/guilds/${guildId}/channels`), botFetch(`/guilds/${guildId}/roles`)]);
    if (!chRes.ok || !roleRes.ok) {
      return res.status(404).json({ error: 'Orbit ist nicht auf diesem Server oder hat keine Rechte.' });
    }
    const channels = await chRes.json();
    const roles = await roleRes.json();
    return res.status(200).json({
      channels: channels.filter((c) => c.type === 0 || c.type === 5).sort((a, b) => a.position - b.position)
        .map((c) => ({ id: c.id, name: c.name, parentId: c.parent_id })),
      categories: channels.filter((c) => c.type === 4).sort((a, b) => a.position - b.position)
        .map((c) => ({ id: c.id, name: c.name })),
      roles: roles.filter((r) => r.id !== guildId && !r.managed).sort((a, b) => b.position - a.position)
        .map((r) => ({ id: r.id, name: r.name })),
    });
  } catch (err) {
    console.error('api/guild-meta:', err);
    return res.status(500).json({ error: 'Interner Serverfehler' });
  }
};
