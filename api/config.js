const { verifySession } = require('./_utils');

module.exports = async (req, res) => {
  const session = verifySession(req.headers.cookie);
  if (!session) return res.status(401).json({ error: 'Nicht eingeloggt' });

  const guildId = req.query?.guildId;
  if (!guildId || !session.guilds.some(g => g.id === guildId)) {
    return res.status(403).json({ error: 'Keine Berechtigung für diesen Server' });
  }

  const supabaseUrl = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const supabaseKey = process.env.SUPABASE_KEY;
  if (!supabaseUrl || !supabaseKey) {
    return res.status(500).json({ error: 'Supabase Variablen fehlen' });
  }

  const headers = {
    apikey: supabaseKey,
    Authorization: `Bearer ${supabaseKey}`,
    'Content-Type': 'application/json',
  };

  if (req.method === 'GET') {
    const dbRes = await fetch(
      `${supabaseUrl}/rest/v1/guild_configs?guild_id=eq.${encodeURIComponent(guildId)}&select=config`,
      { headers }
    );
    const rows = await dbRes.json();
    const config = rows?.[0]?.config || {};
    return res.status(200).json({ config });
  }

  if (req.method === 'POST') {
    // Vorhandene Config laden, damit andere Module (Tickets, Bewerbungen etc.) nicht überschrieben werden
    const existingRes = await fetch(
      `${supabaseUrl}/rest/v1/guild_configs?guild_id=eq.${encodeURIComponent(guildId)}&select=config`,
      { headers }
    );
    const existingRows = await existingRes.json();
    const current = existingRows?.[0]?.config || {};

    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};

    const updated = {
      ...current,
      honeypot: {
        ...(current.honeypot || {}),
        channelId: body.honeypot?.channelId || null,
        showKickCount: Boolean(body.honeypot?.showKickCount),
        kickDm: typeof body.honeypot?.kickDm === 'string' ? body.honeypot.kickDm.slice(0, 500) : '',
      },
      security: {
        ...(current.security || {}),
        timeoutMinutes: Math.max(0, Math.min(1440, Number(body.security?.timeoutMinutes || 0))),
        antiInvite: Boolean(body.security?.antiInvite),
        antiSpam: Boolean(body.security?.antiSpam),
        antiLink: Boolean(body.security?.antiLink),
        antiCaps: Boolean(body.security?.antiCaps),
      },
    };

    const saveRes = await fetch(`${supabaseUrl}/rest/v1/guild_configs`, {
      method: 'POST',
      headers: { ...headers, Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify({
        guild_id: guildId,
        config: updated,
        updated_at: new Date().toISOString(),
      }),
    });

    if (!saveRes.ok) {
      return res.status(500).json({ error: 'Speichern in Supabase fehlgeschlagen' });
    }
    return res.status(200).json({ ok: true, config: updated });
  }

  res.status(405).json({ error: 'Method not allowed' });
};
