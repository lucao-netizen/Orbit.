// api/config.js – Einstellungen lesen/speichern (nur für eingeloggte Server-Manager)
const { requireGuildAccess } = require('./_utils');

const DEFAULT_CONFIG = {
  honeypot_channel_id: '', auto_timeout_minutes: 5, honeypot_kick_dm: '', honeypot_show_count: true,
  anti_invite: false, anti_spam: false, anti_link: false, anti_caps: false, badword_filter: false,
  tickets_enabled: false, ticket_category_id: '', ticket_support_role_id: '', ticket_log_channel_id: '',
  ticket_max_open: 1, ticket_welcome_message: '',
  verification_enabled: false, verify_channel_id: '', verify_role_id: '', verify_log_channel_id: '', verify_success_message: '',
  reviews_enabled: false, review_channel_id: '', review_log_channel_id: '', review_min_length: 15, review_confirm_message: '',
  mod_log_channel_id: '', message_log_channel_id: '', member_log_channel_id: '', default_timeout_minutes: 10,
};

function sanitizeIncoming(incoming = {}) {
  const clean = {};
  for (const [key, def] of Object.entries(DEFAULT_CONFIG)) {
    if (!(key in incoming)) continue;
    const val = incoming[key];
    if (typeof def === 'boolean') clean[key] = Boolean(val);
    else if (typeof def === 'number') {
      const n = Number(val);
      clean[key] = Number.isFinite(n) ? Math.max(0, n) : def;
    } else {
      clean[key] = (typeof val === 'string' ? val.trim() : String(val ?? '')).slice(0, 2000);
    }
  }
  return clean;
}

function normalizeSupabaseUrl(rawUrl) {
  return String(rawUrl || '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/rest\/v1$/i, '');
}

module.exports = async (req, res) => {
  const url = normalizeSupabaseUrl(process.env.SUPABASE_URL);
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY;

  if (!url || !key) {
    return res.status(500).json({ error: 'Supabase-Umgebungsvariablen fehlen in Vercel' });
  }

  const headers = {
    apikey: key,
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
  };
  res.setHeader('Cache-Control', 'no-store');

  try {
    if (req.method === 'GET') {
      const guildId = String(req.query.guildId || '').trim();
      if (!guildId) {
        return res.status(400).json({ error: 'guildId fehlt' });
      }

      const allowed = await requireGuildAccess(req, res, guildId);
      if (allowed === false || res.writableEnded) return;

      const r = await fetch(
        `${url}/rest/v1/guild_configs?guild_id=eq.${encodeURIComponent(guildId)}&select=config`,
        { headers }
      );
      if (!r.ok) {
        const errText = await r.text();
        console.error('Supabase GET error:', errText);
        return res.status(500).json({ error: 'Fehler beim Laden aus Supabase', details: errText });
      }

      const rows = await r.json();
      const saved = Array.isArray(rows) ? rows[0]?.config : null;
      return res.status(200).json({
        config: { ...DEFAULT_CONFIG, ...sanitizeIncoming(saved && typeof saved === 'object' ? saved : {}) },
      });
    }

    if (req.method === 'POST') {
      let body = {};
      try {
        body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
      } catch {
        return res.status(400).json({ error: 'Ungültiger JSON-Body' });
      }

      const guildId = String(body.guildId || '').trim();
      if (!guildId) {
        return res.status(400).json({ error: 'guildId fehlt' });
      }

      const allowed = await requireGuildAccess(req, res, guildId);
      if (allowed === false || res.writableEnded) return;

      const ex = await fetch(
        `${url}/rest/v1/guild_configs?guild_id=eq.${encodeURIComponent(guildId)}&select=config`,
        { headers }
      );
      const exRows = ex.ok ? await ex.json() : [];
      const exRow = Array.isArray(exRows) ? exRows[0] : null;
      const existing = exRow && typeof exRow.config === 'object' && exRow.config
        ? sanitizeIncoming(exRow.config)
        : {};
      const merged = { ...DEFAULT_CONFIG, ...existing, ...sanitizeIncoming(body) };

      const save = await fetch(`${url}/rest/v1/guild_configs?on_conflict=guild_id`, {
        method: 'POST',
        headers: { ...headers, Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify([{ guild_id: guildId, config: merged }]),
      });

      if (!save.ok) {
        const errText = await save.text();
        console.error('Supabase POST error:', errText);
        return res.status(500).json({ error: 'Fehler beim Speichern in Supabase', details: errText });
      }

      return res.status(200).json({ ok: true, config: merged });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    console.error('api/config:', err);
    return res.status(500).json({ error: 'Interner Serverfehler', message: err?.message || String(err) });
  }
};
