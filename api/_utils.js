const crypto = require('crypto');

const SESSION_SECRET = process.env.SESSION_SECRET || 'orbit-fallback-secret-bitte-aendern';

function signSession(payload) {
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(data).digest('base64url');
  return `${data}.${sig}`;
}

function verifySession(cookieHeader = '') {
  const match = cookieHeader.match(/(?:^|;\s*)orbit_session=([^;]+)/);
  if (!match) return null;
  const raw = decodeURIComponent(match[1]);
  const [data, sig] = raw.split('.');
  if (!data || !sig) return null;

  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(data).digest('base64url');
  if (sig.length !== expected.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;

  try {
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (!parsed.exp || parsed.exp < Date.now()) return null;
    return parsed;
  } catch {
    return null;
  }
}

function canManageGuild(permissionsStr) {
  const perms = BigInt(permissionsStr || '0');
  const ADMINISTRATOR = 0x8n;
  const MANAGE_GUILD = 0x20n;
  return (perms & ADMINISTRATOR) === ADMINISTRATOR || (perms & MANAGE_GUILD) === MANAGE_GUILD;
}

function getBaseUrl(req) {
  const proto = req.headers['x-forwarded-proto'] || 'https';
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  return `${proto}://${host}`;
}

module.exports = { signSession, verifySession, canManageGuild, getBaseUrl };
