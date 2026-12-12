// api/me.js – Session-User und verwaltbare Server (Cookie wird korrekt geparst).
const { resolveSession, buildInviteUrl, requireMethod, sendError } = require('./_utils');
const { guildsWithBotStatus } = require('./guilds');

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!requireMethod(req, res, ['GET'])) return;
  const session = await resolveSession(req);
  if (!session) return sendError(res, 401, 'Nicht eingeloggt');
  const guilds = await guildsWithBotStatus(session);
  return res.status(200).json({
    user: session.user,
    guilds,
    inviteUrl: buildInviteUrl(null),
  });
};
