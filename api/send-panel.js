// api/send-panel.js – Panel/Embed über Discord REST API in einen Kanal senden
const { requireGuildAccess, botToken, botFetch } = require('./_utils');

const PANEL_PRESETS = {
  tickets: {
    title: '🎫 Support-Ticketsystem',
    description: 'Klicke unten oder nutze den Befehl, um ein Support-Ticket zu eröffnen.',
    color: 0x5865f2,
  },
  verification: {
    title: '✅ Server-Verifizierung',
    description: 'Schließe die Verifizierung ab, um vollen Zugriff auf den Server zu erhalten.',
    color: 0x57f287,
  },
  reviews: {
    title: '⭐ Community-Bewertungen',
    description: 'Teile dein Feedback oder deine Bewertung zu unserem Server.',
    color: 0xfee75c,
  },
};

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    res.setHeader('Allow', ['POST']);
    return res.status(405).json({ error: 'Method not allowed' });
  }

  res.setHeader('Cache-Control', 'no-store');

  try {
    let body = {};
    try {
      body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    } catch {
      return res.status(400).json({ error: 'Ungültiger JSON-Body' });
    }

    const guildId = String(body.guildId || body.guild_id || '').trim();
    const channelId = String(body.channelId || body.channel_id || '').trim();
    const panelType = String(body.panelType || body.type || 'tickets').trim().toLowerCase();

    const session = await requireGuildAccess(req, res, guildId);
    if (!session || res.writableEnded) return;

    if (!/^\d{15,22}$/.test(channelId)) {
      return res.status(400).json({ error: 'Ungültige oder fehlende channelId' });
    }

    if (!botToken()) {
      return res.status(500).json({ error: 'DISCORD_TOKEN (oder BOT_TOKEN) fehlt in Vercel' });
    }

    // Kanal prüfen und sicherstellen, dass es ein Server-Kanal dieser Guild ist (kein DM-Channel)
    const chRes = await botFetch(`/channels/${encodeURIComponent(channelId)}`);
    if (!chRes.ok) {
      const chErr = await chRes.text();
      return res.status(chRes.status).json({ error: 'Kanal konnte nicht abgerufen werden', details: chErr });
    }

    const chData = await chRes.json();
    if (!chData.guild_id || String(chData.guild_id) !== guildId) {
      return res.status(403).json({ error: 'Der gewählte Kanal gehört nicht zu diesem Server' });
    }

    const preset = PANEL_PRESETS[panelType] || PANEL_PRESETS.tickets;
    const customEmbed = body.embed && typeof body.embed === 'object' && !Array.isArray(body.embed)
      ? body.embed
      : null;

    const color =
      Number.isInteger(customEmbed?.color) && customEmbed.color >= 0 && customEmbed.color <= 0xffffff
        ? customEmbed.color
        : preset.color;

    const embed = {
      title: String(customEmbed?.title ?? body.title ?? preset.title).slice(0, 256),
      description: String(customEmbed?.description ?? body.description ?? preset.description).slice(0, 4096),
      color,
      timestamp: new Date().toISOString(),
    };

    const payload = {
      embeds: [embed],
      allowed_mentions: { parse: [] },
    };

    if (typeof body.content === 'string' && body.content.trim()) {
      payload.content = body.content.trim().slice(0, 2000);
    }

    const sendRes = await botFetch(`/channels/${encodeURIComponent(channelId)}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    if (!sendRes.ok) {
      const errText = await sendRes.text();
      const retryAfter = sendRes.headers.get('retry-after');
      if (retryAfter) res.setHeader('Retry-After', retryAfter);
      console.error('Discord send-panel error:', errText);
      return res.status(sendRes.status).json({ error: 'Fehler beim Senden des Panels an Discord', details: errText });
    }

    const created = await sendRes.json();
    return res.status(200).json({
      ok: true,
      messageId: created.id,
      channelId: created.channel_id,
    });
  } catch (err) {
    console.error('api/send-panel:', err);
    return res.status(500).json({ error: 'Interner Serverfehler', message: err?.message || String(err) });
  }
};
