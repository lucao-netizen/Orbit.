// api/guilds.js – eingeloggter User + verwaltbare Server (mit Info, ob Orbit dort ist)
const { getSession, botToken, botFetch } = require('./_utils');

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const session = getSession(req);
  if (!session) return res.status(401).json({ error: 'Nicht eingeloggt' });

  let guilds = (session.guilds || []).map((g) => ({ ...g, botPresent: null }));
  if (botToken()) {
    guilds = await Promise.all(guilds.slice(0, 50).map(async (g) => {
      try { return { ...g, botPresent: (await botFetch(`/guilds/${g.id}`)).ok }; }
      catch { return { ...g, botPresent: false }; }
    }));
  }
  return res.status(200).json({ user: session.user, guilds });
};
