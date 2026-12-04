const { getBaseUrl } = require('./_utils');

module.exports = (req, res) => {
  const clientId = process.env.CLIENT_ID || '1578127045404135556';
  const redirectUri = `${getBaseUrl(req)}/api/callback`;
  const url =
    `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(clientId)}` +
    `&response_type=code&scope=${encodeURIComponent('identify guilds')}` +
    `&redirect_uri=${encodeURIComponent(redirectUri)}`;

  res.writeHead(302, { Location: url });
  res.end();
};
