// api/_utils.js – gemeinsame Helfer (Unterstrich = wird von Vercel nicht als Route veröffentlicht)
const crypto = require('crypto');
const {
  discordToken,
  discordClientId,
  sessionSecret,
  normalizeSupabaseUrl,
} = require('../utils/env');
const { SNOWFLAKE_RE } = require('../utils/config-schema');
const { supabaseConfig } = require('../utils/env');
const { selectRows, insertRows, deleteRows } = require('../utils/supabase');

const SESSION_COOKIE = 'orbit_session';
const OAUTH_STATE_COOKIE = 'orbit_oauth_state';
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24;
const OAUTH_STATE_MAX_AGE_SECONDS = 60 * 10;

// Least-Privilege-Permissions für den Bot-Invite (siehe README):
// KickMembers, ManageChannels, ViewChannel, SendMessages, ManageMessages,
// EmbedLinks, AttachFiles, ReadMessageHistory, MentionEveryone,
// ManageRoles, ModerateMembers. Bewusst kein Administrator.
const BOT_INVITE_PERMISSIONS = '1099780320274';

function secret() {
  const s = sessionSecret();
  if (!s) throw new Error('SESSION_SECRET fehlt in Vercel');
  return s;
}

const sign = (data) => crypto.createHmac('sha256', secret()).update(data).digest('base64url');

function signSession(payload) {
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${data}.${sign(data)}`;
}

function verifySignedToken(token) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [data, sig] = parts;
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
    const payload = JSON.parse(Buffer.from(data, 'base64url').toString());
    if (!payload || !payload.exp || Number(payload.exp) < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

function verifySession(token) {
  const payload = verifySignedToken(token);
  if (!payload || !payload.user || !payload.user.id) return null;
  return payload;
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

const getSession = (req) => verifySession(parseCookies(req)[SESSION_COOKIE]);

// Serverseitige Session: Cookie enthält nur eine signierte Session-ID,
// User/Guilds liegen in Supabase (dashboard_sessions). So sprengt die
// Guild-Liste nicht das 4-KB-Cookie-Limit. Fällt die Tabelle aus, bleibt
// die kompakte Cookie-Session aus dem Callback als Fallback.
async function createServerSession(payload) {
  if (!supabaseConfig().configured) return null;
  const sid = crypto.randomBytes(32).toString('base64url');
  await insertRows('dashboard_sessions', [{
    id: sid,
    data: payload,
    expires_at: new Date(payload.exp).toISOString(),
  }]);
  return signSession({ sid, exp: payload.exp });
}

async function resolveSession(req) {
  const payload = verifySignedToken(parseCookies(req)[SESSION_COOKIE]);
  if (!payload) return null;
  if (payload.user?.id) return payload; // kompakte Cookie-Session
  if (!payload.sid || !supabaseConfig().configured) return null;
  try {
    const rows = await selectRows(
      'dashboard_sessions',
      `select=data,expires_at&id=eq.${encodeURIComponent(payload.sid)}`,
    );
    const row = rows[0];
    if (!row || new Date(row.expires_at).getTime() < Date.now()) return null;
    return row.data;
  } catch (err) {
    console.error('[api] Session konnte nicht geladen werden:', err?.message || err);
    return null;
  }
}

async function destroyServerSession(req) {
  const payload = verifySignedToken(parseCookies(req)[SESSION_COOKIE]);
  if (!payload?.sid || !supabaseConfig().configured) return;
  try {
    await deleteRows('dashboard_sessions', `id=eq.${encodeURIComponent(payload.sid)}`);
  } catch (err) {
    console.error('[api] Session konnte nicht gelöscht werden:', err?.message || err);
  }
}

// Einfaches In-Memory-Rate-Limit pro Schlüssel (User/Guild/Endpunkt).
const rateLimitBuckets = new Map();
function rateLimit(key, limit, windowMs) {
  const now = Date.now();
  const bucket = (rateLimitBuckets.get(key) || []).filter((t) => now - t < windowMs);
  if (bucket.length >= limit) {
    rateLimitBuckets.set(key, bucket);
    return false;
  }
  bucket.push(now);
  rateLimitBuckets.set(key, bucket);
  return true;
}

function cookieHeader(name, value, maxAgeSeconds) {
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSeconds}`;
}

function sessionCookie(token) {
  return cookieHeader(SESSION_COOKIE, token, SESSION_MAX_AGE_SECONDS);
}

function clearSessionCookie() {
  return cookieHeader(SESSION_COOKIE, '', 0);
}

// OAuth-State gegen Login-CSRF: Zufallswert signiert im Cookie, im Callback
// mit dem state-Parameter von Discord verglichen.
function createOAuthState() {
  const state = crypto.randomBytes(32).toString('base64url');
  const token = signSession({
    state,
    exp: Date.now() + OAUTH_STATE_MAX_AGE_SECONDS * 1000,
  });
  return { state, cookie: cookieHeader(OAUTH_STATE_COOKIE, token, OAUTH_STATE_MAX_AGE_SECONDS) };
}

function verifyOAuthState(req, stateFromQuery) {
  if (!stateFromQuery || typeof stateFromQuery !== 'string') return false;
  const payload = verifySignedToken(parseCookies(req)[OAUTH_STATE_COOKIE]);
  if (!payload || typeof payload.state !== 'string') return false;
  const a = Buffer.from(payload.state);
  const b = Buffer.from(stateFromQuery);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function clearOAuthStateCookie() {
  return cookieHeader(OAUTH_STATE_COOKIE, '', 0);
}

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

function sendError(res, status, error) {
  return res.status(status).json({ error });
}

function requireMethod(req, res, methods) {
  if (methods.includes(req.method)) return true;
  res.setHeader('Allow', methods);
  sendError(res, 405, 'Method not allowed');
  return false;
}

function parseJsonBody(req) {
  if (!req.body) return {};
  if (typeof req.body === 'string') return JSON.parse(req.body);
  if (typeof req.body === 'object') return req.body;
  return {};
}

// CSRF-Schutz für schreibende Endpunkte: Custom-Header ist Pflicht (kann ein
// fremdes Formular nicht setzen) und Origin/Referer müssen, wenn vorhanden,
// zur eigenen Origin gehören.
function requireCsrf(req, res) {
  if (req.headers?.['x-orbit-csrf'] !== '1') {
    sendError(res, 403, 'CSRF-Prüfung fehlgeschlagen');
    return false;
  }
  const baseUrl = getBaseUrl(req);
  let expectedOrigin = '';
  try { expectedOrigin = baseUrl ? new URL(baseUrl).origin : ''; } catch {}
  const requestHost = String(req.headers?.['x-forwarded-host'] || req.headers?.host || '')
    .split(',')[0].trim();
  const check = (value) => {
    if (!value) return true;
    try {
      const url = new URL(value);
      return url.origin === expectedOrigin || url.host === requestHost;
    } catch { return false; }
  };
  if (!check(req.headers?.origin) || !check(req.headers?.referer || req.headers?.referrer)) {
    sendError(res, 403, 'CSRF-Prüfung fehlgeschlagen');
    return false;
  }
  return true;
}

const botToken = () => discordToken();

const botFetch = (path, options = {}, fetchImpl = fetch) =>
  fetchImpl(`https://discord.com/api/v10${path}`, {
    ...options,
    signal: options.signal || AbortSignal.timeout(10000),
    headers: {
      Authorization: `Bot ${botToken()}`,
      ...(options.headers || {}),
    },
  });

function buildInviteUrl(guildId) {
  const params = new URLSearchParams({
    client_id: discordClientId(),
    scope: 'bot applications.commands',
    permissions: BOT_INVITE_PERMISSIONS,
  });
  if (guildId && SNOWFLAKE_RE.test(String(guildId))) {
    params.set('guild_id', String(guildId));
    params.set('disable_guild_select', 'true');
  }
  return `https://discord.com/oauth2/authorize?${params.toString()}`;
}

function isSnowflake(value) {
  return SNOWFLAKE_RE.test(String(value || '').trim());
}

// Frische Rechteprüfung über die Bot-REST-API: Guild, Member und Rollen
// laden und Administrator/ManageGuild aus den aktuellen Rollen berechnen.
async function checkFreshGuildAccess(session, guildId, fetchImpl = fetch) {
  if (!session?.user?.id) return { ok: false, status: 401, error: 'Nicht eingeloggt' };
  if (!isSnowflake(guildId)) return { ok: false, status: 400, error: 'Ungültige oder fehlende guildId' };
  const inSession = Array.isArray(session.guilds)
    && session.guilds.some((g) => g && String(g.id) === String(guildId));
  if (!inSession) {
    return { ok: false, status: 403, error: 'Keine Berechtigung für diesen Server' };
  }
  if (!botToken()) {
    return { ok: false, status: 500, error: 'Server ist nicht vollständig konfiguriert' };
  }

  let guildRes;
  let memberRes;
  let rolesRes;
  try {
    [guildRes, memberRes, rolesRes] = await Promise.all([
      botFetch(`/guilds/${guildId}`, {}, fetchImpl),
      botFetch(`/guilds/${guildId}/members/${session.user.id}`, {}, fetchImpl),
      botFetch(`/guilds/${guildId}/roles`, {}, fetchImpl),
    ]);
  } catch (err) {
    console.error('[api] Discord-Rechteprüfung fehlgeschlagen:', err?.message || err);
    return { ok: false, status: 502, error: 'Discord ist gerade nicht erreichbar' };
  }

  if (memberRes.status === 404 && guildRes.ok) {
    return { ok: false, status: 403, error: 'Keine Berechtigung für diesen Server' };
  }
  if (guildRes.status === 404) {
    return {
      ok: false,
      status: 409,
      error: 'Orbit ist nicht auf diesem Server',
      code: 'bot_not_present',
      inviteUrl: buildInviteUrl(guildId),
    };
  }
  if (!guildRes.ok || !memberRes.ok || !rolesRes.ok) {
    console.error(
      `[api] Discord-Rechteprüfung HTTP guild=${guildRes.status} member=${memberRes.status} roles=${rolesRes.status}`,
    );
    if ([guildRes, memberRes, rolesRes].some((r) => r.status === 429)) {
      return { ok: false, status: 429, error: 'Zu viele Anfragen, bitte kurz warten' };
    }
    return { ok: false, status: 502, error: 'Discord ist gerade nicht erreichbar' };
  }

  const [guild, member, roles] = await Promise.all([
    guildRes.json(),
    memberRes.json(),
    rolesRes.json(),
  ]);

  if (String(guild.owner_id) === String(session.user.id)) {
    return { ok: true, guild, member, permissions: '8' };
  }

  const roleById = new Map((Array.isArray(roles) ? roles : []).map((r) => [String(r.id), r]));
  let permissions = 0n;
  const everyone = roleById.get(String(guildId));
  if (everyone?.permissions) {
    try { permissions |= BigInt(everyone.permissions); } catch {}
  }
  for (const roleId of member.roles || []) {
    const role = roleById.get(String(roleId));
    if (role?.permissions) {
      try { permissions |= BigInt(role.permissions); } catch {}
    }
  }

  if (!canManageGuild(permissions.toString())) {
    return { ok: false, status: 403, error: 'Fehlende Manage-Guild-Berechtigung' };
  }
  return { ok: true, guild, member, permissions: permissions.toString() };
}

// Prüft Login + Guild-Zugehörigkeit in der Session und frisch über Discord.
// Sendet bei Fehler selbst die Antwort. Rückgabe: Session oder null.
async function requireGuildAccess(req, res, guildId) {
  const session = await resolveSession(req);
  if (!session) {
    sendError(res, 401, 'Nicht eingeloggt');
    return null;
  }
  const result = await checkFreshGuildAccess(session, guildId);
  if (!result.ok) {
    const body = { error: result.error };
    if (result.code) body.code = result.code;
    if (result.inviteUrl) body.inviteUrl = result.inviteUrl;
    res.status(result.status).json(body);
    return null;
  }
  return session;
}

module.exports = {
  SESSION_COOKIE,
  OAUTH_STATE_COOKIE,
  SESSION_MAX_AGE_SECONDS,
  BOT_INVITE_PERMISSIONS,
  signSession,
  verifySession,
  parseCookies,
  getSession,
  createServerSession,
  resolveSession,
  destroyServerSession,
  rateLimit,
  sessionCookie,
  clearSessionCookie,
  createOAuthState,
  verifyOAuthState,
  clearOAuthStateCookie,
  canManageGuild,
  getBaseUrl,
  normalizeSupabaseUrl,
  sendError,
  requireMethod,
  parseJsonBody,
  requireCsrf,
  botToken,
  botFetch,
  buildInviteUrl,
  isSnowflake,
  checkFreshGuildAccess,
  requireGuildAccess,
};
