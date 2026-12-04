// api/config.js – Einstellungen lesen/speichern (nur für eingeloggte Server-Manager)
const { requireGuildAccess, normalizeSupabaseUrl } = require('./_utils');

const DEFAULT_CONFIG = {
  honeypot_channel_id: '', auto_timeout_minutes: 5, honeypot_kick_dm: '', honeypot_show_count: true,
  anti_invite: false, anti_spam: false, anti_link: false, anti_caps: false, badword_filter: false,
  tickets_enabled: false, ticket_category_id: '', ticket_support_role_id: '', ticket_log_channel_id: '',
  ticket_max_open: 1, ticket_welcome_message: '',
  verification_enabled: false, verify_channel_id: '', verify_role_id: '', verify_log_channel_id: '', verify_success_message: '',
  reviews_enabled: false, review_channel_id: '', review_log_channel_id: '', review_min_length: 15, review_confirm_message: '',
  mod_log_channel_id: '', message_log_channel_id: '', member_log_channel_id: '', default_timeout_minutes: 10,
};

const NUMBER_LIMITS = {
  auto_timeout_minutes: { min: 0, max: 40320 },
  default_timeout_minutes: { min: 0, max: 40320 },
  ticket_max_open: { min: 1, max: 100 },
  review_min_length: { min: 0, max: 2000 },
};

function sanitizeIncoming(incoming) {
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) return {};
  const clean = {};

  for (const [key, def] of Object.entries(DEFAULT_CONFIG)) {
    if (!Object.prototype.hasOwnProperty.call(incoming, key)) continue;
    const val = incoming[key];

    if (typeof def === 'boolean') {
      clean[key] = Boolean(val);
    } else if (typeof def === 'number') {
      const n = Number(val);
      const bounds = NUMBER_LIMITS[key] || { min: 0, max: 100000 };
      clean[key] = Number.isFinite(n) ? Math.min(bounds.max, Math.max(bounds.min, Math.round(n))) : def;
    } else {
      clean[key] = (typeof val === 'string' ? val.trim() : String(val ?? '')).slice(0, 2000);
    }
  }

  return clean;
}

module.exports = async (req, res) => {
  const url = normalizeSupabaseUrl(process.env.SUPABASE_URL);
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY;

  if (!url || !key) {
    return res.status(500).json({ error: 'Supabase-Umgebungsvariablen fehlen in Vercel' });
  }

  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
    console.warn('[api/config] SUPABASE_SERVICE_ROLE_KEY fehlt – Fallback auf SUPABASE_KEY aktiv.');
  }

  const headers = {
    apikey: key,
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
  };
  res.setHeader('Cache-Control', 'no-store');

  try {
    if (req.method === 'GET') {
      const rawGuildId = Array.isArray(req.query?.guildId) ? req.query.guildId[0] : req.query?.guildId;
      const guildId = String(rawGuildId || '').trim();

      const allowed = await requireGuildAccess(req, res, guildId);
      if (!allowed || res.writableEnded) return;

      const r = await fetch(
        `${url}/rest/v1/guild_configs?guild_id=eq.${encodeURIComponent(guildId)}&select=config`,
        { headers }
      );
      if (!r.ok) {
        const errText = await r.text();
        console.error('Supabase GET error:', errText);
        return res.status(502).json({ error: 'Fehler beim Laden aus Supabase', details: errText });
      }

      const rows = await r.json();
      const saved = Array.isArray(rows) ? rows[0]?.config : null;
      return res.status(200).json({
        config: { ...DEFAULT_CONFIG, ...sanitizeIncoming(saved) },
      });
    }

    if (req.method === 'POST') {
      let body = {};
      try {
        body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
      } catch {
        return res.status(400).json({ error: 'Ungültiger JSON-Body' });
      }

      const guildId = String(body.guildId || body.guild_id || '').trim();
      const allowed = await requireGuildAccess(req, res, guildId);
      if (!allowed || res.writableEnded) return;

      const ex = await fetch(
        `${url}/rest/v1/guild_configs?guild_id=eq.${encodeURIComponent(guildId)}&select=config`,
        { headers }
      );

      let existing = {};
      if (!ex.ok) {
        const errText = await ex.text();
        const isNoRow = ex.status === 404 || /PGRST116/.test(errText);
        if (!isNoRow) {
          console.error('Supabase existing-config fetch error:', errText);
          return res.status(502).json({
            error: 'Existierende Konfiguration konnte nicht gelesen werden – Speichern abgebrochen.',
            details: errText,
          });
        }
      } else {
        const exRows = await ex.json();
        const exRow = Array.isArray(exRows) ? exRows[0] : null;
        if (exRow && typeof exRow.config === 'object' && exRow.config) {
          existing = sanitizeIncoming(exRow.config);
        }
      }

      const sourcePayload = body.config && typeof body.config === 'object' && !Array.isArray(body.config)
        ? body.config
        : body;

      const merged = {
        ...DEFAULT_CONFIG,
        ...existing,
        ...sanitizeIncoming(sourcePayload),
      };

      const save = await fetch(`${url}/rest/v1/guild_configs?on_conflict=guild_id`, {
        method: 'POST',
        headers: { ...headers, Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify([{ guild_id: guildId, config: merged }]),
      });

      if (!save.ok) {
        const errText = await save.text();
        console.error('Supabase POST error:', errText);
        return res.status(502).json({ error: 'Fehler beim Speichern in Supabase', details: errText });
      }

      return res.status(200).json({ ok: true, config: merged });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    console.error('api/config:', err);
    return res.status(500).json({ error: 'Interner Serverfehler', message: err?.message || String(err) });
  }
};
