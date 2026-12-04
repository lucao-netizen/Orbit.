// api/config.js
const DEFAULT_CONFIG = {
  honeypot_channel_id: "",
  auto_timeout_minutes: 5,
  honeypot_kick_dm: "",
  honeypot_show_count: true,
  anti_invite: false,
  anti_spam: false,
  anti_link: false,
  anti_caps: false,
  badword_filter: false,

  tickets_enabled: false,
  ticket_category_id: "",
  ticket_support_role_id: "",
  ticket_log_channel_id: "",
  ticket_max_open: 1,
  ticket_welcome_message: "",

  verification_enabled: false,
  verify_channel_id: "",
  verify_role_id: "",
  verify_log_channel_id: "",
  verify_success_message: "",

  reviews_enabled: false,
  review_channel_id: "",
  review_log_channel_id: "",
  review_min_length: 15,
  review_confirm_message: "",

  mod_log_channel_id: "",
  message_log_channel_id: "",
  member_log_channel_id: "",
  default_timeout_minutes: 10
};

export default async function handler(req, res) {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseKey) {
    return res.status(500).json({ error: "Supabase-Umgebungsvariablen fehlen in Vercel" });
  }

  const headers = {
    apikey: supabaseKey,
    Authorization: `Bearer ${supabaseKey}`,
    "Content-Type": "application/json",
    Prefer: "return=representation"
  };

  if (req.method === "GET") {
    const guildId = req.query.guildId;
    if (!guildId) {
      return res.status(400).json({ error: "guildId fehlt" });
    }

    const url = `${supabaseUrl}/rest/v1/guild_configs?guild_id=eq.${encodeURIComponent(guildId)}&select=*`;
    const dbRes = await fetch(url, { headers });
    if (!dbRes.ok) {
      return res.status(500).json({ error: "Fehler beim Laden aus Supabase" });
    }

    const rows = await dbRes.json();
    const row = rows[0] || {};
    const savedConfig = typeof row.config === "object" && row.config !== null ? row.config : {};

    return res.status(200).json({
      config: { ...DEFAULT_CONFIG, ...savedConfig }
    });
  }

  if (req.method === "POST") {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body || {};
    const { guildId, ...incoming } = body;

    if (!guildId) {
      return res.status(400).json({ error: "guildId fehlt" });
    }

    // Bestehende Config laden, damit nichts versehentlich gelöscht wird
    const existingRes = await fetch(
      `${supabaseUrl}/rest/v1/guild_configs?guild_id=eq.${encodeURIComponent(guildId)}&select=config`,
      { headers }
    );
    const existingRows = existingRes.ok ? await existingRes.json() : [];
    const existingConfig =
      existingRows[0] && typeof existingRows[0].config === "object"
        ? existingRows[0].config
        : {};

    const mergedConfig = {
      ...DEFAULT_CONFIG,
      ...existingConfig,
      ...incoming
    };

    const upsertUrl = `${supabaseUrl}/rest/v1/guild_configs?on_conflict=guild_id`;
    const saveRes = await fetch(upsertUrl, {
      method: "POST",
      headers: {
        ...headers,
        Prefer: "resolution=merge-duplicates,return=representation"
      },
      body: JSON.stringify([
        {
          guild_id: String(guildId),
          config: mergedConfig,
          updated_at: new Date().toISOString()
        }
      ])
    });

    if (!saveRes.ok) {
      const errText = await saveRes.text();
      console.error("Supabase save error:", errText);
      return res.status(500).json({ error: "Fehler beim Speichern in Supabase" });
    }

    return res.status(200).json({ ok: true, config: mergedConfig });
  }

  return res.status(405).json({ error: "Method not allowed" });
}
