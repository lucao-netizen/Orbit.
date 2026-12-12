// api/invite.js – Bot-Einladungslink (Least-Privilege, optional mit
// vorausgewähltem Server). Der Link selbst ist öffentlich, Discord prüft
// beim Hinzufügen die Rechte des Nutzers auf dem Zielserver.
const { requireMethod, buildInviteUrl, isSnowflake, sendError } = require('./_utils');

module.exports = (req, res) => {
  if (!requireMethod(req, res, ['GET'])) return;
  const guildId = String(req.query?.guildId || '').trim();
  if (guildId && !isSnowflake(guildId)) {
    return sendError(res, 400, 'Ungültige guildId');
  }
  res.writeHead(302, { Location: buildInviteUrl(guildId || null) });
  return res.end();
};
