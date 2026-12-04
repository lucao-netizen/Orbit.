// api/guilds.js
export default async function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const cookies = parseCookies(req.headers.cookie || "");
  // Falls dein Cookie beim Login anders heißt, Namen hier ergänzen:
  const rawSession =
    cookies.orbit_session ||
    cookies.discord_session ||
    cookies.session ||
    cookies.token;

  if (!rawSession) {
    return res.status(401).json({ error: "Nicht eingeloggt" });
  }

  try {
    let session = null;
    try {
      session = JSON.parse(rawSession);
    } catch {
      session = null;
    }

    const accessToken =
      session?.access_token ||
      session?.discord_access_token ||
      (typeof rawSession === "string" && rawSession.length > 20 ? rawSession : null);

    let user = session?.user || null;
    let guilds = Array.isArray(session?.guilds) ? session.guilds : null;

    // Falls im Cookie ein Discord OAuth Access-Token liegt, User & Server frisch holen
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
          // Nur Server anzeigen, auf denen der Nutzer Administrator (0x8) oder Server verwalten (0x20) hat
          guilds = allGuilds.filter((g) => {
            const perms = BigInt(g.permissions || "0");
            const isOwner = Boolean(g.owner);
            const isAdmin = (perms & 0x8n) === 0x8n;
            const canManage = (perms & 0x20n) === 0x20n;
            return isOwner || isAdmin || canManage;
          });
        }
      }
    }

    if (!user && !guilds) {
      return res.status(401).json({ error: "Session ungültig oder abgelaufen" });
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
    acc[key] = val;
    return acc;
  }, {});
}
