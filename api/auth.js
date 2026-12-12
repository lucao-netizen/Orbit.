const { getBaseUrl, createOAuthState, requireMethod } = require('./_utils');
const { discordClientId } = require('../utils/env');

module.exports = (req, res) => {
  if (!requireMethod(req, res, ['GET'])) return;
  const baseUrl = getBaseUrl(req);
  if (!baseUrl) return res.status(500).send('Server ist nicht vollständig konfiguriert.');

  const { state, cookie } = createOAuthState();
  const params = new URLSearchParams({
    client_id: discordClientId(),
    response_type: 'code',
    scope: 'identify guilds',
    redirect_uri: `${baseUrl}/api/callback`,
    state,
  });

  res.setHeader('Set-Cookie', cookie);
  res.writeHead(302, { Location: `https://discord.com/oauth2/authorize?${params.toString()}` });
  res.end();
};
