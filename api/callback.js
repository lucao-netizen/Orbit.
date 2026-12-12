const {
  signSession,
  createServerSession,
  canManageGuild,
  getBaseUrl,
  verifyOAuthState,
  clearOAuthStateCookie,
  sessionCookie,
  SESSION_MAX_AGE_SECONDS,
  requireMethod,
} = require('./_utils');
const { discordClientId, discordClientSecret } = require('../utils/env');

module.exports = async (req, res) => {
  if (!requireMethod(req, res, ['GET'])) return;
  const baseUrl = getBaseUrl(req);
  const fail = (status, message) => {
    res.setHeader('Set-Cookie', clearOAuthStateCookie());
    return res.status(status).send(message);
  };

  try {
    if (req.query?.error) {
      return fail(400, 'Discord-Login wurde abgebrochen.');
    }
    const code = req.query?.code;
    if (!code || typeof code !== 'string') {
      return fail(400, 'Fehlender OAuth2-Code.');
    }
    if (!verifyOAuthState(req, req.query?.state)) {
      return fail(400, 'Ungültiger Login-Status. Bitte erneut einloggen.');
    }

    const clientSecret = discordClientSecret();
    if (!clientSecret || !baseUrl) {
      console.error('[api/callback] DISCORD_CLIENT_SECRET oder BASE_URL fehlt');
      return fail(500, 'Server ist nicht vollständig konfiguriert.');
    }

    const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
      method: 'POST',
      signal: AbortSignal.timeout(10000),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: discordClientId(),
        client_secret: clientSecret,
        grant_type: 'authorization_code',
        code,
        redirect_uri: `${baseUrl}/api/callback`,
      }),
    });
    const tokenData = await tokenRes.json().catch(() => null);
    if (!tokenRes.ok || !tokenData?.access_token) {
      console.error(`[api/callback] Token-Austausch HTTP ${tokenRes.status}`);
      return fail(401, 'Discord-Login fehlgeschlagen.');
    }

    const authHeaders = { Authorization: `Bearer ${tokenData.access_token}` };
    const [userRes, guildsRes] = await Promise.all([
      fetch('https://discord.com/api/users/@me', { headers: authHeaders, signal: AbortSignal.timeout(10000) }),
      fetch('https://discord.com/api/users/@me/guilds', { headers: authHeaders, signal: AbortSignal.timeout(10000) }),
    ]);
    if (!userRes.ok || !guildsRes.ok) {
      console.error(`[api/callback] User/Guilds HTTP user=${userRes.status} guilds=${guildsRes.status}`);
      return fail(502, 'Discord ist gerade nicht erreichbar.');
    }

    const user = await userRes.json();
    const rawGuilds = await guildsRes.json();
    if (!user?.id || !Array.isArray(rawGuilds)) {
      return fail(502, 'Discord ist gerade nicht erreichbar.');
    }

    const guilds = rawGuilds
      .filter((g) => canManageGuild(g.permissions))
      .slice(0, 100)
      .map((g) => ({
        id: g.id,
        name: g.name,
        icon: g.icon ? `https://cdn.discordapp.com/icons/${g.id}/${g.icon}.png?size=128` : null,
      }));

    const payload = {
      user: {
        id: user.id,
        username: user.username,
        globalName: user.global_name || user.username,
      },
      guilds,
      exp: Date.now() + SESSION_MAX_AGE_SECONDS * 1000,
    };
    // Serverseitige Session bevorzugen (Cookie-Limit), sonst kompakt:
    // nur Guild-IDs, Namen lädt das Dashboard über die Bot-API nach.
    let sessionToken = null;
    try {
      sessionToken = await createServerSession(payload);
    } catch (err) {
      console.error('[api/callback] Server-Session fehlgeschlagen:', err?.message || err);
    }
    if (!sessionToken) {
      sessionToken = signSession({
        user: payload.user,
        guilds: guilds.map((g) => ({ id: g.id })),
        exp: payload.exp,
      });
    }

    res.setHeader('Set-Cookie', [sessionCookie(sessionToken), clearOAuthStateCookie()]);
    res.writeHead(302, { Location: `${baseUrl}/#dashboard` });
    return res.end();
  } catch (err) {
    console.error('[api/callback]', err?.message || err);
    return fail(500, 'Fehler beim Discord-Login.');
  }
};
