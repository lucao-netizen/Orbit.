// Zentrale Umgebungsvariablen mit Rückwärtskompatibilität.
// Kanonische Namen stehen in .env.example und README.md. Alte Namen werden
// weiter akzeptiert, damit bestehende Vercel-/FadeHost-Setups nicht brechen.

const DEFAULT_CLIENT_ID = '1578127045404135556';

function firstEnv(names) {
  for (const name of names) {
    const value = process.env[name];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function discordToken() {
  // FadeHost/Vercel: DISCORD_TOKEN. BOT_TOKEN und TOKEN sind Alt-Namen.
  return firstEnv(['DISCORD_TOKEN', 'BOT_TOKEN', 'TOKEN']);
}

function discordClientId() {
  return firstEnv(['DISCORD_CLIENT_ID', 'CLIENT_ID']) || DEFAULT_CLIENT_ID;
}

function discordClientSecret() {
  return firstEnv(['DISCORD_CLIENT_SECRET', 'CLIENT_SECRET']);
}

function sessionSecret() {
  // Eigenes SESSION_SECRET (>= 32 Zeichen) ist der Standard. Ein zu kurzes
  // Secret wird abgelehnt. CLIENT_SECRET bleibt nur als Alt-Fallback, damit
  // bestehende Setups nicht sofort brechen.
  const own = firstEnv(['SESSION_SECRET']);
  if (own) return own.length >= 32 ? own : '';
  return firstEnv(['DISCORD_CLIENT_SECRET', 'CLIENT_SECRET']);
}

function isPublicSupabaseKey(key) {
  if (!key) return false;
  if (key.startsWith('sb_publishable_')) return true;
  const parts = key.split('.');
  if (parts.length !== 3) return false;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return payload.role === 'anon' || payload.role === 'authenticated';
  } catch {
    return false;
  }
}

function normalizeSupabaseUrl(rawUrl) {
  return String(rawUrl || '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/rest\/v1$/i, '');
}

function supabaseConfig() {
  const url = normalizeSupabaseUrl(process.env.SUPABASE_URL);
  // Nur serverseitig verwenden. SUPABASE_KEY ist ein Alt-Name und muss
  // ebenfalls ein Service-Role-/Secret-Key sein, niemals ein Anon-Key.
  const key = firstEnv([
    'SUPABASE_SERVICE_ROLE_KEY',
    'SUPABASE_SECRET_KEY',
    'SUPABASE_KEY',
  ]);
  const legacyKeyName = !process.env.SUPABASE_SERVICE_ROLE_KEY
    && !process.env.SUPABASE_SECRET_KEY
    && Boolean(process.env.SUPABASE_KEY);
  const publicKey = isPublicSupabaseKey(key);
  if (publicKey) {
    console.error('[env] Supabase-Key ist ein Anon-/Publishable-Key. '
      + 'Bitte SUPABASE_SERVICE_ROLE_KEY (Secret-Key) setzen.');
  }
  return {
    url,
    key,
    configured: Boolean(url && key && !publicKey),
    legacyKeyName,
    publicKey,
  };
}

module.exports = {
  DEFAULT_CLIENT_ID,
  firstEnv,
  discordToken,
  discordClientId,
  discordClientSecret,
  sessionSecret,
  normalizeSupabaseUrl,
  isPublicSupabaseKey,
  supabaseConfig,
};
