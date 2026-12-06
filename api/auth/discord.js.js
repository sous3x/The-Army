export default async function handler(req, res) {
  const { code } = req.query;

  const {
    DISCORD_CLIENT_ID,
    DISCORD_CLIENT_SECRET,
    DISCORD_REDIRECT_URI,
    DISCORD_BOT_TOKEN,
    DISCORD_GUILD_ID,
    DISCORD_PLANNING_ROLE_ID
  } = process.env;

  if (
    !DISCORD_CLIENT_ID ||
    !DISCORD_CLIENT_SECRET ||
    !DISCORD_REDIRECT_URI ||
    !DISCORD_BOT_TOKEN ||
    !DISCORD_GUILD_ID
  ) {
    return res.status(500).json({
      error: "Variables d'environnement Discord manquantes sur le serveur."
    });
  }

  if (!code) {
    return res.status(400).json({ error: "Code OAuth2 manquant." });
  }

  try {
    const tokenRes = await fetch("https://discord.com/api/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: DISCORD_CLIENT_ID,
        client_secret: DISCORD_CLIENT_SECRET,
        grant_type: "authorization_code",
        code: String(code),
        redirect_uri: DISCORD_REDIRECT_URI
      })
    });

    const tokenData = await tokenRes.json();
    if (!tokenRes.ok || !tokenData.access_token) {
      return res.status(401).json({ error: "Échec de l'authentification Discord." });
    }

    const userRes = await fetch("https://discord.com/api/users/@me", {
      headers: { Authorization: `Bearer ${tokenData.access_token}` }
    });
    const user = await userRes.json();

    if (!userRes.ok || !user?.id) {
      return res.status(401).json({ error: "Impossible de récupérer le profil Discord." });
    }

    const memberRes = await fetch(
      `https://discord.com/api/guilds/${DISCORD_GUILD_ID}/members/${user.id}`,
      {
        headers: { Authorization: `Bot ${DISCORD_BOT_TOKEN}` }
      }
    );

    if (memberRes.status === 404) {
      return res.status(200).json({
        authenticated: true,
        inGuild: false,
        hasPlanningRole: false,
        user: {
          id: user.id,
          username: user.username,
          globalName: user.global_name || user.username
        }
      });
    }

    if (!memberRes.ok) {
      return res.status(500).json({ error: "Impossible de vérifier les rôles sur le serveur." });
    }

    const member = await memberRes.json();
    const roles = Array.isArray(member.roles) ? member.roles : [];
    const hasPlanningRole = Boolean(DISCORD_PLANNING_ROLE_ID) && roles.includes(DISCORD_PLANNING_ROLE_ID);

    return res.status(200).json({
      authenticated: true,
      inGuild: true,
      hasPlanningRole,
      user: {
        id: user.id,
        username: user.username,
        globalName: user.global_name || user.username
      }
    });
  } catch (err) {
    console.error("Erreur /api/auth/discord :", err);
    return res.status(500).json({ error: "Erreur serveur lors de la vérification Discord." });
  }
}