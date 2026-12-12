// api/guilds.js – eingeloggter User + verwaltbare Server.
// botPresent: true = Orbit ist Mitglied, false = sicher nicht (404),
// null = unbekannt (Discord-Fehler/Rate-Limit). Nur false blockiert das
// Dashboard und zeigt den Invite-Button.
const {
  resolveSession,
  botToken,
  botFetch,
  buildInviteUrl,
  requireMethod,
  sendError,
  rateLimit,
} = require('./_utils');

// Kurz-Cache, damit nicht jeder Aufruf pro Guild die Discord-API trifft.
const statusCache = new Map(); // guildId -> { botPresent, name, icon, at }
const CACHE_MS = 30000;

async function fetchGuildStatus(g) {
  const cached = statusCache.get(g.id);
  if (cached && Date.now() - cached.at < CACHE_MS) {
    return {
      ...g,
      name: g.name || cached.name || g.id,
      icon: g.icon || cached.icon,
      botPresent: cached.botPresent,
    };
  }
  try {
    const res = await botFetch(`/guilds/${g.id}`);
    if (res.status === 404) {
      statusCache.set(g.id, { botPresent: false, name: g.name, icon: g.icon, at: Date.now() });
      return { ...g, name: g.name || g.id, botPresent: false };
    }
    if (!res.ok) {
      console.error(`[api/guilds] Discord HTTP ${res.status} für Guild ${g.id}`);
      return { ...g, name: g.name || g.id, botPresent: null };
    }
    const guild = await res.json().catch(() => ({}));
    const icon = guild.icon
      ? `https://cdn.discordapp.com/icons/${g.id}/${guild.icon}.png?size=128`
      : null;
    statusCache.set(g.id, { botPresent: true, name: guild.name, icon, at: Date.now() });
    return {
      ...g,
      name: g.name || guild.name || g.id,
      icon: g.icon || icon,
      botPresent: true,
    };
  } catch (err) {
    console.error('[api/guilds] Discord nicht erreichbar:', err?.message || err);
    return { ...g, name: g.name || g.id, botPresent: null };
  }
}

async function guildsWithBotStatus(session) {
  const base = (session.guilds || []).slice(0, 100).map((g) => ({
    id: g.id,
    name: g.name || null,
    icon: g.icon || null,
    botPresent: null,
    inviteUrl: buildInviteUrl(g.id),
  }));
  if (!botToken()) {
    return base.map((g) => ({ ...g, name: g.name || g.id }));
  }
  // Parallelität begrenzen (Bot-Token-Rate-Limit schonen).
  const out = new Array(base.length);
  let index = 0;
  async function worker() {
    while (index < base.length) {
      const i = index++;
      out[i] = await fetchGuildStatus(base[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(8, base.length) }, worker));
  return out;
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!requireMethod(req, res, ['GET'])) return;
  const session = await resolveSession(req);
  if (!session) return sendError(res, 401, 'Nicht eingeloggt');
  if (!rateLimit(`guilds:${session.user.id}`, 30, 60000)) {
    return sendError(res, 429, 'Zu viele Anfragen, bitte kurz warten');
  }
  const guilds = await guildsWithBotStatus(session);
  return res.status(200).json({
    user: session.user,
    guilds,
    inviteUrl: buildInviteUrl(null),
  });
};

module.exports.guildsWithBotStatus = guildsWithBotStatus;
