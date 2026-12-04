const { verifySession } = require('./_utils');

module.exports = async (req, res) => {
  const session = verifySession(req.headers.cookie);
  if (!session) return res.status(401).json({ error: 'Nicht eingeloggt' });

  const botToken = process.env.DISCORD_TOKEN;
  let botGuildIds = new Set();

  if (botToken) {
    try {
      const botGuildsRes = await fetch('https://discord.com/api/v10/users/@me/guilds', {
        headers: { Authorization: `Bot ${botToken}` },
      });
      if (botGuildsRes.ok) {
        const botGuilds = await botGuildsRes.json();
        botGuildIds = new Set(botGuilds.map(g => g.id));
      }
    } catch {}
  }

  const guilds = session.guilds.map(g => ({
    ...g,
    botInGuild: botGuildIds.has(g.id),
  }));

  res.status(200).json({ user: session.user, guilds });
};
