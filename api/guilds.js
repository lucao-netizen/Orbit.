// api/guilds.js
export default async function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const cookies = parseCookies(req.headers.cookie || "");

  // Alle Cookie-Werte durchsuchen, falls der Name anders lautet
  const candidates = [
    cookies.orbit_session,
    cookies.discord_session,
    cookies.session,
    cookies.auth,
    cookies.token,
    ...Object.values(cookies)
  ].filter(Boolean);

  if (candidates.length === 0) {
    return res.status(401).json({ error: "Kein Session-Cookie gefunden" });
  }

  try {
    let accessToken = null;
    let user = null;
    let guilds = null;

    for (const raw of candidates) {
      let parsed = null;
      try {
        parsed = JSON.parse(raw);
      } catch {
        try {
          parsed = JSON.parse(Buffer.from(raw, "base64").toString("utf8"));
        } catch {
          parsed = null;
        }
      }

      if (parsed && typeof parsed === "object") {
        accessToken =
          accessToken ||
          parsed.access_token ||
          parsed.discord_access_token ||
          parsed.token ||
          null;
        user = user || parsed.user || null;
        guilds = guilds || (Array.isArray(parsed.guilds) ? parsed.guilds : null);
      } else if (!accessToken && typeof raw === "string" && raw.length > 20) {
        accessToken = raw;
      }

      if (accessToken || user || guilds) break;
    }

    if (accessToken) {
      if (!user) {
        const userRes = await fetch("https://discord.com/api/v10/users/@me", {
          headers: { Authorization: `Bearer ${accessToken}` }
        });
        if (userRes.ok) {
          user = await userRes.json();
        }
      }

      if (!guilds) {
        const guildsRes = await fetch("https://discord.com/api/v10/users/@me/guilds", {
          headers: { Authorization: `Bearer ${accessToken}` }
        });
        if (guildsRes.ok) {
          const allGuilds = await guildsRes.json();
          guilds = allGuilds.filter((g) => {
            const perms = BigInt(g.permissions || "0");
            return Boolean(g.owner) || (perms & 0x8n) === 0x8n || (perms & 0x20n) === 0x20n;
          });
        }
      }
    }

    if (!user && !guilds && !accessToken) {
      return res.status(401).json({ error: "Session ungültig" });
    }

    return res.status(200).json({
      user,
      guilds: guilds || []
    });
  } catch (err) {
    console.error("api/guilds error:", err);
    return res.status(500).json({ error: "Fehler beim Laden der Server" });
  }
}

function parseCookies(cookieHeader) {
  return cookieHeader.split(";").reduce((acc, part) => {
    const idx = part.indexOf("=");
    if (idx === -1) return acc;
    const key = part.slice(0, idx).trim();
    const val = decodeURIComponent(part.slice(idx + 1).trim());
    if (key) acc[key] = val;
    return acc;
  }, {});
}
