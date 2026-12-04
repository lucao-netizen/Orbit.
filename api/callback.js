const { signSession, canManageGuild, getBaseUrl } = require('./_utils');

module.exports = async (req, res) => {
  try {
    const code = req.query?.code;
    if (!code) return res.status(400).send('Fehlender OAuth2-Code.');

    const clientId = process.env.CLIENT_ID || '1578127045404135556';
    const clientSecret = process.env.CLIENT_SECRET;
    if (!clientSecret) return res.status(500).send('CLIENT_SECRET fehlt in Vercel.');

    const baseUrl = getBaseUrl(req);
    const redirectUri = `${baseUrl}/api/callback`;

    const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
      }),
    });

    const tokenData = await tokenRes.json();
    if (!tokenRes.ok || !tokenData.access_token) {
      return res.status(401).send('Discord Token-Austausch fehlgeschlagen.');
    }

    const authHeaders = { Authorization: `Bearer ${tokenData.access_token}` };
    const [userRes, guildsRes] = await Promise.all([
      fetch('https://discord.com/api/users/@me', { headers: authHeaders }),
      fetch('https://discord.com/api/users/@me/guilds', { headers: authHeaders }),
    ]);

    const user = await userRes.json();
    const rawGuilds = await guildsRes.json();

    const guilds = Array.isArray(rawGuilds)
      ? rawGuilds
          .filter(g => canManageGuild(g.permissions))
          .map(g => ({
            id: g.id,
            name: g.name,
            icon: g.icon ? `https://cdn.discordapp.com/icons/${g.id}/${g.icon}.png?size=128` : null,
          }))
      : [];

    const sessionToken = signSession({
      user: {
        id: user.id,
        username: user.username,
        globalName: user.global_name || user.username,
      },
      guilds,
      exp: Date.now() + 1000 * 60 * 60 * 24,
    });

    res.setHeader(
      'Set-Cookie',
      `orbit_session=${encodeURIComponent(sessionToken)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=86400`
    );
    res.writeHead(302, { Location: `${baseUrl}/#dashboard` });
    res.end();
  } catch (err) {
    console.error(err);
    res.status(500).send('Fehler beim Discord-Login.');
  }
};
