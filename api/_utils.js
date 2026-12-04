// api/_utils.js – gemeinsame Helfer (Unterstrich = wird von Vercel nicht als Route veröffentlicht)
const crypto = require('crypto');

function secret() {
  const s = process.env.SESSION_SECRET || process.env.CLIENT_SECRET;
  if (!s) throw new Error('SESSION_SECRET (oder CLIENT_SECRET) fehlt in Vercel');
  return s;
}

const sign = (data) => crypto.createHmac('sha256', secret()).update(data).digest('base64url');

function signSession(payload) {
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${data}.${sign(data)}`;
}

function verifySession(token) {
  if (typeof token !== 'string') return null;
  const [data, sig] = token.split('.');
  if (!data || !sig) return null;

  let expected;
  try {
    expected = sign(data);
  } catch {
    return null;
  }

  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  try {
    const p = JSON.parse(Buffer.from(data, 'base64url').toString());
    if (!p || !p.exp || Number(p.exp) < Date.now()) return null;
    return p;
  } catch {
    return null;
  }
}

function parseCookies(req) {
  const out = {};
  (req?.headers?.cookie || '').split(';').forEach((part) => {
    const i = part.indexOf('=');
    if (i < 0) return;
    try {
      out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {}
  });
  return out;
}

const getSession = (req) => verifySession(parseCookies(req).orbit_session);

// Discord-Rechte: ADMINISTRATOR (0x8) oder MANAGE_GUILD (0x20)
function canManageGuild(permissions) {
  if (permissions === undefined || permissions === null) return false;
  try {
    const p = BigInt(permissions);
    return (p & 0x8n) !== 0n || (p & 0x20n) !== 0n;
  } catch {
    return false;
  }
}

function getBaseUrl(req) {
  if (process.env.BASE_URL) return String(process.env.BASE_URL).trim().replace(/\/+$/, '');
  const proto = String(req?.headers?.['x-forwarded-proto'] || 'https').split(',')[0].trim() || 'https';
  const host = String(req?.headers?.['x-forwarded-host'] || req?.headers?.host || '').split(',')[0].trim();
  return host ? `${proto}://${host}` : '';
}

function normalizeSupabaseUrl(rawUrl) {
  return String(rawUrl || '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/rest\/v1$/i, '');
}

// Prüft: eingeloggt + gültige Snowflake-guildId + Serverberechtigung. Sendet bei Fehler selbst die Antwort.
function requireGuildAccess(req, res, guildId) {
  const session = getSession(req);
  if (!session) {
    res.status(401).json({ error: 'Nicht eingeloggt' });
    return null;
  }

  const id = String(guildId || '').trim();
  if (!/^\d{15,22}$/.test(id)) {
    res.status(400).json({ error: 'Ungültige oder fehlende guildId' });
    return null;
  }

  const guild = Array.isArray(session.guilds)
    ? session.guilds.find((g) => g && String(g.id) === id)
    : null;

  if (!guild) {
    res.status(403).json({ error: 'Keine Berechtigung für diesen Server' });
    return null;
  }

  // Falls permissions in session.guilds hinterlegt sind, zusätzlich Manage-/Admin-Rechte prüfen
  if (guild.permissions !== undefined && !canManageGuild(guild.permissions)) {
    res.status(403).json({ error: 'Fehlende Manage-Guild-Berechtigung' });
    return null;
  }

  return session;
}

const botToken = () => process.env.DISCORD_TOKEN || process.env.BOT_TOKEN || '';
const botFetch = (path, options = {}) =>
  fetch(`https://discord.com/api/v10${path}`, {
    ...options,
    headers: {
      Authorization: `Bot ${botToken()}`,
      ...(options.headers || {}),
    },
  });

module.exports = {
  signSession,
  verifySession,
  parseCookies,
  getSession,
  canManageGuild,
  getBaseUrl,
  normalizeSupabaseUrl,
  requireGuildAccess,
  botToken,
  botFetch,
};
