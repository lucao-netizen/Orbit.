// api/guild-meta.js
export default async function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const { guildId } = req.query;
  if (!guildId || !/^\d{15,22}$/.test(String(guildId))) {
    return res.status(400).json({ error: "Ungültige guildId" });
  }

  const botToken = process.env.DISCORD_TOKEN || process.env.BOT_TOKEN;
  if (!botToken) {
    return res.status(500).json({ error: "DISCORD_TOKEN fehlt in Vercel" });
  }

  // Session-Cookie prüfen (falls dein Cookie anders heißt, Namen hier anpassen)
  const cookies = parseCookies(req.headers.cookie || "");
  const sessionRaw = cookies.orbit_session || cookies.session || cookies.token;
  if (!sessionRaw) {
    return res.status(401).json({ error: "Nicht eingeloggt" });
  }

  try {
    const headers = {
      Authorization: `Bot ${botToken}`,
      "Content-Type": "application/json"
    };

    const [channelsRes, rolesRes] = await Promise.all([
      fetch(`https://discord.com/api/v10/guilds/${guildId}/channels`, { headers }),
      fetch(`https://discord.com/api/v10/guilds/${guildId}/roles`, { headers })
    ]);

    if (!channelsRes.ok || !rolesRes.ok) {
      return res.status(channelsRes.status === 403 ? 403 : 502).json({
        error: "Konnte Server-Daten von Discord nicht laden. Ist Orbit auf dem Server?"
      });
    }

    const rawChannels = await channelsRes.json();
    const rawRoles = await rolesRes.json();

    // Text- & Announcement-Kanäle (Type 0 = GuildText, Type 5 = GuildAnnouncement)
    const channels = rawChannels
      .filter((c) => c.type === 0 || c.type === 5)
      .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
      .map((c) => ({ id: c.id, name: c.name }));

    // Kategorien (Type 4 = GuildCategory)
    const categories = rawChannels
      .filter((c) => c.type === 4)
      .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
      .map((c) => ({ id: c.id, name: c.name }));

    // Rollen (@everyone ausschließen, nach Position sortieren)
    const roles = rawRoles
      .filter((r) => r.name !== "@everyone" && !r.managed)
      .sort((a, b) => (b.position ?? 0) - (a.position ?? 0))
      .map((r) => ({ id: r.id, name: r.name }));

    return res.status(200).json({ channels, categories, roles });
  } catch (err) {
    console.error("guild-meta error:", err);
    return res.status(500).json({ error: "Fehler beim Abrufen der Server-Details" });
  }
}

function parseCookies(cookieHeader) {
  return cookieHeader.split(";").reduce((acc, part) => {
    const idx = part.indexOf("=");
    if (idx === -1) return acc;
    const key = part.slice(0, idx).trim();
    const val = decodeURIComponent(part.slice(idx + 1).trim());
    acc[key] = val;
    return acc;
  }, {});
}
