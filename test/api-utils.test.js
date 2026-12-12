process.env.SESSION_SECRET = 'test-secret-mit-mindestens-32-zeichen';
process.env.DISCORD_TOKEN = 'test-bot-token';
process.env.BASE_URL = 'https://orbit.example.test';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  signSession,
  verifySession,
  createOAuthState,
  verifyOAuthState,
  requireCsrf,
  canManageGuild,
  buildInviteUrl,
  checkFreshGuildAccess,
  BOT_INVITE_PERMISSIONS,
} = require('../api/_utils');

const GUILD = '123456789012345678';
const USER = '223456789012345678';
const ROLE = '323456789012345678';

function mockRes() {
  return {
    statusCode: null,
    body: null,
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test('Session wird signiert und Manipulation erkannt', () => {
  const token = signSession({
    user: { id: USER },
    guilds: [{ id: GUILD }],
    exp: Date.now() + 60000,
  });
  assert.equal(verifySession(token).user.id, USER);
  const [data] = token.split('.');
  assert.equal(verifySession(`${data}.falsche-signatur`), null);
  assert.equal(verifySession('kein-token'), null);
});

test('OAuth-State muss zum Cookie passen', () => {
  const { state, cookie } = createOAuthState();
  const req = { headers: { cookie: cookie.split(';')[0] } };
  assert.equal(verifyOAuthState(req, state), true);
  assert.equal(verifyOAuthState(req, 'anderer-state'), false);
  assert.equal(verifyOAuthState({ headers: {} }, state), false);
});

test('CSRF braucht Custom-Header und passende Origin', () => {
  let res = mockRes();
  assert.equal(requireCsrf({ headers: {} }, res), false);
  assert.equal(res.statusCode, 403);

  res = mockRes();
  assert.equal(requireCsrf({
    headers: { 'x-orbit-csrf': '1', origin: 'https://evil.example.test' },
  }, res), false);

  res = mockRes();
  assert.equal(requireCsrf({
    headers: { 'x-orbit-csrf': '1', origin: 'https://orbit.example.test' },
  }, res), true);
});

test('canManageGuild erkennt Administrator und ManageGuild', () => {
  assert.equal(canManageGuild('8'), true);
  assert.equal(canManageGuild('32'), true);
  assert.equal(canManageGuild('0'), false);
  assert.equal(canManageGuild('kaputt'), false);
});

test('Invite-URL nutzt Least-Privilege und Guild-Vorauswahl', () => {
  const url = new URL(buildInviteUrl(GUILD));
  assert.equal(url.searchParams.get('scope'), 'bot applications.commands');
  assert.equal(url.searchParams.get('permissions'), BOT_INVITE_PERMISSIONS);
  assert.notEqual(url.searchParams.get('permissions'), '8');
  assert.equal(url.searchParams.get('guild_id'), GUILD);
  assert.equal(url.searchParams.get('disable_guild_select'), 'true');
});

function discordFetch({ ownerId = '999999999999999999', memberRoles = [ROLE], rolePermissions = '32' } = {}) {
  return async (url) => {
    const json = (body, status = 200) => ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    });
    if (url.endsWith(`/guilds/${GUILD}`)) return json({ id: GUILD, owner_id: ownerId });
    if (url.includes(`/guilds/${GUILD}/members/`)) return json({ roles: memberRoles });
    if (url.endsWith(`/guilds/${GUILD}/roles`)) {
      return json([
        { id: GUILD, permissions: '0' },
        { id: ROLE, permissions: rolePermissions },
      ]);
    }
    return json({}, 404);
  };
}

test('Frische Rechteprüfung: ManageGuild-Rolle reicht', async () => {
  const session = { user: { id: USER }, guilds: [{ id: GUILD }] };
  const result = await checkFreshGuildAccess(session, GUILD, discordFetch());
  assert.equal(result.ok, true);
});

test('Frische Rechteprüfung: entzogene Rolle wird erkannt', async () => {
  const session = { user: { id: USER }, guilds: [{ id: GUILD }] };
  const result = await checkFreshGuildAccess(
    session,
    GUILD,
    discordFetch({ memberRoles: [] }),
  );
  assert.equal(result.ok, false);
  assert.equal(result.status, 403);
});

test('Frische Rechteprüfung: Guild-Owner darf immer', async () => {
  const session = { user: { id: USER }, guilds: [{ id: GUILD }] };
  const result = await checkFreshGuildAccess(
    session,
    GUILD,
    discordFetch({ ownerId: USER, memberRoles: [] }),
  );
  assert.equal(result.ok, true);
});

test('Frische Rechteprüfung: Server ohne Bot liefert Invite-URL', async () => {
  const session = { user: { id: USER }, guilds: [{ id: GUILD }] };
  const notFound = async () => ({ ok: false, status: 404, json: async () => ({}) });
  const result = await checkFreshGuildAccess(session, GUILD, notFound);
  assert.equal(result.ok, false);
  assert.equal(result.status, 409);
  assert.equal(result.code, 'bot_not_present');
  assert.match(result.inviteUrl, /discord\.com\/oauth2\/authorize/);
});
