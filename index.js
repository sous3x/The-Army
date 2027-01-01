require("dotenv").config();
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const express = require("express");
const cron = require("node-cron");
const {
  Client,
  GatewayIntentBits,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle
} = require("discord.js");

const app = express();
const PORT = process.env.PORT || 3000;

// Dossier persistant (ex. DATA_DIR=/data sur volume monté) avec repli sur __dirname
const DATA_DIR = process.env.DATA_DIR || __dirname;
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
const DATA_FILE = path.join(DATA_DIR, "army-data.json");
const BACKUP_FILE = path.join(DATA_DIR, "army-data.bak.json");

if (!process.env.DATA_DIR) {
  console.warn("⚠️ DATA_DIR non défini : stockage dans __dirname (risque de perte au redéploiement sur Render/Railway !)");
}

// IDs et noms de rôles Discord — The Army
const GUILD_ID = process.env.DISCORD_GUILD_ID || "1531629081999708160";
const LOGS_CHANNEL_ID = process.env.DISCORD_LOGS_CHANNEL_ID || "1567265471911297175";

const FOUNDER_ROLE_NAME = process.env.DISCORD_FOUNDER_ROLE_NAME || ".";
const FOUNDER_ROLE_ID = process.env.DISCORD_FOUNDER_ROLE_ID || "";

const TRY_ROLE_NAME = process.env.DISCORD_TRY_ROLE_NAME || "Try";
const TRY_ROLE_ID = process.env.DISCORD_TRY_ROLE_ID || "";

const TRY_GC_ROLE_NAME = process.env.DISCORD_TRY_GC_ROLE_NAME || "Try GC";
const TRY_GC_ROLE_ID = process.env.DISCORD_TRY_GC_ROLE_ID || "";

const REMINDER_ROLE_NAME = process.env.DISCORD_REMINDER_ROLE_NAME || "Planning";
const REMINDER_ROLE_ID = process.env.DISCORD_REMINDER_ROLE_ID || "";

// Variables Discord & Session
const BOT_TOKEN = process.env.TOKEN || process.env.DISCORD_TOKEN;
const CLIENT_ID = process.env.DISCORD_CLIENT_ID || "";
const CLIENT_SECRET = process.env.DISCORD_CLIENT_SECRET || "";
const REDIRECT_URI = process.env.DISCORD_REDIRECT_URI || "";

if (!process.env.SESSION_SECRET) {
  console.warn("⚠️ SESSION_SECRET non défini : les sessions seront déconnectées à chaque redémarrage.");
}
const SESSION_SECRET =
  process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex");

app.use(express.json());

// --- DONNÉES RÈGLEMENT, ACTUALITÉS & PLANNINGS COMMUNS ---
let rulesContent = "Bienvenue sur The Army. Respect, entraide et bonne ambiance.";
let teamRulesContent =
  "Règlement Team :\n1. Ponctualité et communication sur les disponibilités.\n2. Écoute des calls et respect de l'équipe en try.";
let newsItems = [];
const rostersStore = {
  try: [],
  "try-gc": []
};

function normalizeMember(m) {
  return {
    ...m,
    frozen: Boolean(m?.frozen),
    slots: m?.slots && typeof m.slots === "object" ? m.slots : {}
  };
}

function applyParsedData(raw) {
  if (!raw || typeof raw !== "object") return;
  if (typeof raw.rulesContent === "string" && raw.rulesContent.trim()) {
    rulesContent = raw.rulesContent;
  }
  if (typeof raw.teamRulesContent === "string" && raw.teamRulesContent.trim()) {
    teamRulesContent = raw.teamRulesContent;
  }
  if (Array.isArray(raw.newsItems)) {
    newsItems = raw.newsItems.map((n) => ({
      ...n,
      seenBy: Array.isArray(n.seenBy) ? n.seenBy : [],
      seenUsers: Array.isArray(n.seenUsers) ? n.seenUsers : []
    }));
  }
  if (raw.rostersStore && typeof raw.rostersStore === "object") {
    rostersStore.try = Array.isArray(raw.rostersStore.try)
      ? raw.rostersStore.try.map(normalizeMember)
      : [];
    rostersStore["try-gc"] = Array.isArray(raw.rostersStore["try-gc"])
      ? raw.rostersStore["try-gc"].map(normalizeMember)
      : [];
  }
}

function loadPersistedData() {
  for (const candidate of [DATA_FILE, BACKUP_FILE]) {
    try {
      if (!fs.existsSync(candidate)) continue;
      const content = fs.readFileSync(candidate, "utf8");
      if (!content || !content.trim()) continue;
      const raw = JSON.parse(content);
      applyParsedData(raw);
      console.log(
        `📂 Données chargées depuis ${candidate} (actus: ${newsItems.length}, try: ${rostersStore.try.length}, try-gc: ${rostersStore["try-gc"].length})`
      );
      return;
    } catch (err) {
      console.error(`Erreur lecture ${candidate} :`, err.message);
    }
  }
  console.log(`ℹ️ Aucun fichier de données trouvé dans ${DATA_DIR}, valeurs par défaut utilisées.`);
}

function savePersistedData() {
  const payload = JSON.stringify(
    {
      rulesContent,
      teamRulesContent,
      newsItems,
      rostersStore
    },
    null,
    2
  );
  const tmpFile = `${DATA_FILE}.tmp`;

  try {
    fs.writeFileSync(tmpFile, payload, "utf8");
    // Sauvegarde l'ancien fichier sain avant de le remplacer
    if (fs.existsSync(DATA_FILE)) {
      const existing = fs.readFileSync(DATA_FILE, "utf8");
      if (existing && existing.trim()) {
        try {
          fs.copyFileSync(DATA_FILE, BACKUP_FILE);
        } catch {}
      }
    }
    fs.renameSync(tmpFile, DATA_FILE);
  } catch (err) {
    console.error("Erreur sauvegarde army-data.json :", err.message);
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch {}
  }
}

function resetRosterSlots(targetKey = null, forceAll = false) {
  const keys = targetKey ? [targetKey] : Object.keys(rostersStore);
  for (const key of keys) {
    if (!rostersStore[key]) continue;
    rostersStore[key] = (rostersStore[key] || []).map((member) => {
      const normalized = normalizeMember(member);
      if (normalized.frozen && !forceAll) {
        return normalized;
      }
      return {
        ...normalized,
        slots: {}
      };
    });
  }
  savePersistedData();
}

loadPersistedData();

// --- BOT DISCORD ---
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.DirectMessages
  ]
});

function findRoleByNameOrId(guild, roleId, roleName) {
  if (!guild || (!roleName && !roleId)) return null;
  if (roleId) {
    const byId = guild.roles.cache.get(roleId);
    if (byId) return byId;
  }
  return (
    guild.roles.cache.find(
      (r) => r.name.toLowerCase() === String(roleName).toLowerCase()
    ) || null
  );
}

async function getLogsChannel() {
  try {
    const ch = await client.channels.fetch(LOGS_CHANNEL_ID);
    return ch && ch.isTextBased() ? ch : null;
  } catch (err) {
    console.error("Erreur salon de logs :", err.message);
    return null;
  }
}

async function sendReminderDm(member, isTest = false) {
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("army_done_btn")
      .setLabel("✅ C'est fait !")
      .setStyle(ButtonStyle.Success)
  );

  const text = isTest
    ? `🧪 **Test rappel — The Army**\nSalut ${member.user.username}, voici un test de rappel. Clique sur **✅ C'est fait !** pour tester :`
    : `📋 **Rappel — The Army**\nSalut ${member.user.username}, pense à mettre à jour ce qui est prévu cette semaine puis clique sur **✅ C'est fait !** :`;

  await member.send({ content: text, components: [row] });
}

async function runReminders({ targetMember = null, source = "Cron" } = {}) {
  const guild = await client.guilds.fetch(GUILD_ID);
  await guild.members.fetch();
  const logs = await getLogsChannel();

  if (targetMember) {
    try {
      await sendReminderDm(targetMember, true);
      if (logs) {
        await logs.send(`🧪 Test MP envoyé à **${targetMember.user.tag}** (${source}).`);
      }
      return { sent: [targetMember.user.tag], failed: [] };
    } catch {
      return { sent: [], failed: [targetMember.user.tag] };
    }
  }

  const role = findRoleByNameOrId(guild, REMINDER_ROLE_ID, REMINDER_ROLE_NAME);
  if (!role) {
    if (logs) {
      await logs.send(`⚠️ Rôle **${REMINDER_ROLE_NAME}** introuvable sur **${guild.name}**.`);
    }
    return { sent: [], failed: [] };
  }

  const targets = guild.members.cache.filter(
    (m) => !m.user.bot && m.roles.cache.has(role.id)
  );

  const sent = [];
  const failed = [];

  for (const [, member] of targets) {
    try {
      await sendReminderDm(member, false);
      sent.push(member.user.tag);
    } catch {
      failed.push(member.user.tag);
    }
  }

  if (logs) {
    await logs.send(
      `📣 **Rappel The Army** (${source})\n• MP envoyés (${sent.length}) : ${sent.length ? sent.join(", ") : "aucun"}\n• Échecs (${failed.length}) : ${failed.length ? failed.join(", ") : "aucun"}`
    );
  }

  return { sent, failed };
}

client.once("ready", async () => {
  console.log(`✅ Bot connecté : ${client.user.tag}`);

  cron.schedule(
    "0 0 * * 1",
    async () => {
      resetRosterSlots(null, false);
      const logs = await getLogsChannel();
      if (logs) {
        logs
          .send("🔄 **The Army** — Les cases des plannings non figés (Try & Try GC) ont été réinitialisées (00:00).")
          .catch(() => {});
      }
    },
    { timezone: "Europe/Paris" }
  );

  cron.schedule(
    "0 8 * * 1",
    async () => {
      await runReminders({ source: "Lundi 08:00" });
    },
    { timezone: "Europe/Paris" }
  );

  const logs = await getLogsChannel();
  if (logs) {
    logs.send("🟢 **The Army** — Serveur et bot en ligne.").catch(() => {});
  }
});

client.on("messageCreate", async (message) => {
  if (message.author.bot) return;
  const cmd = message.content.trim();

  if (cmd === "!ping") {
    await message.reply("🏓 Pong ! **The Army** est en ligne.");
    return;
  }

  if (cmd === "!test-rappel") {
    const guild = await client.guilds.fetch(GUILD_ID).catch(() => null);
    const member =
      message.member ||
      (guild ? await guild.members.fetch(message.author.id).catch(() => null) : null);

    if (!member) {
      await message.reply("❌ Membre introuvable sur le serveur The Army.");
      return;
    }

    const res = await runReminders({
      targetMember: member,
      source: `!test-rappel par ${message.author.tag}`
    });
    await message.reply(
      res.sent.length
        ? "✅ MP de test envoyé !"
        : "❌ Impossible d'envoyer le MP (vérifie tes messages privés)."
    );
    return;
  }

  if (cmd === "!rappel") {
    const res = await runReminders({ source: `!rappel par ${message.author.tag}` });
    await message.reply(
      `📨 Rappel envoyé à **${res.sent.length}** membre(s) (${res.failed.length} échec(s)).`
    );
  }
});

client.on("interactionCreate", async (interaction) => {
  if (!interaction.isButton() || interaction.customId !== "army_done_btn") return;

  try {
    const disabledRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("army_done_btn")
        .setLabel("✅ Validé !")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(true)
    );

    await interaction.update({
      content: `${interaction.message.content}\n\n✅ **C'est noté !**`,
      components: [disabledRow]
    });

    const logs = await getLogsChannel();
    if (logs) {
      await logs.send(`✅ **${interaction.user.tag}** a cliqué sur **C'est fait !**.`);
    }
  } catch (err) {
    console.error("Erreur bouton :", err.message);
  }
});

// --- SESSION SIGNÉE ---
function signPayload(obj) {
  const data = Buffer.from(JSON.stringify(obj)).toString("base64url");
  const sig = crypto
    .createHmac("sha256", SESSION_SECRET)
    .update(data)
    .digest("base64url");
  return `${data}.${sig}`;
}

function verifyPayload(cookieVal) {
  if (!cookieVal || typeof cookieVal !== "string") return null;
  const parts = cookieVal.split(".");
  if (parts.length !== 2) return null;
  const [data, sig] = parts;
  const expected = crypto
    .createHmac("sha256", SESSION_SECRET)
    .update(data)
    .digest("base64url");
  try {
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
      return null;
    }
    const parsed = JSON.parse(Buffer.from(data, "base64url").toString("utf8"));
    if (!parsed || typeof parsed.exp !== "number" || Date.now() > parsed.exp) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function getCookies(req) {
  const raw = req.headers.cookie || "";
  const out = {};
  for (const piece of raw.split(";")) {
    const idx = piece.indexOf("=");
    if (idx > -1) {
      out[piece.slice(0, idx).trim()] = decodeURIComponent(piece.slice(idx + 1).trim());
    }
  }
  return out;
}

// --- RÔLE FONDATEUR "." ET PERMISSIONS ---
async function getMemberPermissions(userId) {
  if (!userId || !client.isReady()) {
    return {
      isFounder: false,
      hasTryRole: false,
      hasTryGcRole: false,
      canAccessTry: false,
      canAccessTryGc: false,
      canManageRules: false,
      canManageNews: false
    };
  }
  try {
    const guild = await client.guilds.fetch(GUILD_ID);
    const member = await guild.members.fetch(userId).catch(() => null);
    if (!member) {
      return {
        isFounder: false,
        hasTryRole: false,
        hasTryGcRole: false,
        canAccessTry: false,
        canAccessTryGc: false,
        canManageRules: false,
        canManageNews: false
      };
    }

    const founderRole = findRoleByNameOrId(guild, FOUNDER_ROLE_ID, FOUNDER_ROLE_NAME);
    const tryRole = findRoleByNameOrId(guild, TRY_ROLE_ID, TRY_ROLE_NAME);
    const tryGcRole = findRoleByNameOrId(guild, TRY_GC_ROLE_ID, TRY_GC_ROLE_NAME);

    const isFounder = founderRole ? member.roles.cache.has(founderRole.id) : false;
    const hasTryRole = tryRole ? member.roles.cache.has(tryRole.id) : false;
    const hasTryGcRole = tryGcRole ? member.roles.cache.has(tryGcRole.id) : false;

    return {
      isFounder,
      hasTryRole,
      hasTryGcRole,
      canAccessTry: isFounder || hasTryRole,
      canAccessTryGc: isFounder || hasTryGcRole,
      canManageRules: isFounder,
      canManageNews: isFounder
    };
  } catch {
    return {
      isFounder: false,
      hasTryRole: false,
      hasTryGcRole: false,
      canAccessTry: false,
      canAccessTryGc: false,
      canManageRules: false,
      canManageNews: false
    };
  }
}

async function getAuthedMemberContext(req, res) {
  const cookies = getCookies(req);
  const session = verifyPayload(cookies.army_v2_session);
  if (!session || !session.userId) {
    res.status(401).json({ error: "Connexion Discord requise." });
    return null;
  }
  const perms = await getMemberPermissions(session.userId);
  return { session, perms };
}

function canAccessRosterKey(perms, rosterKey) {
  if (!perms) return false;
  if (perms.isFounder) return true;
  if (rosterKey === "try") return Boolean(perms.hasTryRole);
  if (rosterKey === "try-gc") return Boolean(perms.hasTryGcRole);
  return false;
}

async function requireFounder(req, res, next) {
  const ctx = await getAuthedMemberContext(req, res);
  if (!ctx) return;
  if (!ctx.perms.isFounder) {
    return res.status(403).json({ error: 'Accès réservé au rôle fondateur ".".' });
  }
  req.armyUser = { ...ctx.session, ...ctx.perms };
  next();
}

// --- ROUTES EXPRESS ---
app.get("/", (req, res) => {
  const htmlPath = path.join(__dirname, "index.html");
  if (fs.existsSync(htmlPath)) {
    return res.sendFile(htmlPath);
  }
  return res.status(200).send("The Army — index.html manquant.");
});

app.get("/api/me", async (req, res) => {
  const cookies = getCookies(req);
  const session = verifyPayload(cookies.army_v2_session);
  if (!session || !session.userId) {
    return res.json({
      loggedIn: false,
      userId: null,
      username: null,
      avatar: null,
      isFounder: false,
      hasTryRole: false,
      hasTryGcRole: false,
      canAccessTry: false,
      canAccessTryGc: false,
      canManageRules: false,
      canManageNews: false
    });
  }

  const perms = await getMemberPermissions(session.userId);
  return res.json({
    loggedIn: true,
    userId: session.userId,
    username: session.username || "Membre",
    avatar: session.avatar || null,
    ...perms
  });
});

app.get("/api/rules", (req, res) => {
  res.json({
    content: rulesContent,
    teamContent: teamRulesContent
  });
});

app.put("/api/rules", requireFounder, (req, res) => {
  const hasGeneral = typeof req.body?.content === "string";
  const hasTeam = typeof req.body?.teamContent === "string";

  if (!hasGeneral && !hasTeam) {
    return res.status(400).json({ error: "Contenu du règlement invalide." });
  }

  if (hasGeneral) {
    if (!req.body.content.trim()) {
      return res.status(400).json({ error: "Le règlement ne peut pas être vide." });
    }
    rulesContent = req.body.content;
  }
  if (hasTeam) {
    if (!req.body.teamContent.trim()) {
      return res.status(400).json({ error: "Le règlement team ne peut pas être vide." });
    }
    teamRulesContent = req.body.teamContent;
  }

  savePersistedData();
  res.json({
    ok: true,
    content: rulesContent,
    teamContent: teamRulesContent
  });
});

app.get("/api/news", async (req, res) => {
  const cookies = getCookies(req);
  const session = verifyPayload(cookies.army_v2_session);
  const viewerId = session?.userId || `guest-${req.ip}`;
  const perms = session?.userId ? await getMemberPermissions(session.userId) : { isFounder: false };

  res.json({
    news: newsItems.map((item) => ({
      id: item.id,
      title: item.title,
      content: item.content,
      createdAt: item.createdAt,
      seenCount: item.seenBy.length,
      alreadySeen: item.seenBy.includes(viewerId),
      seenUsers: perms.isFounder ? item.seenUsers || [] : undefined
    }))
  });
});

app.post("/api/news", requireFounder, (req, res) => {
  const title = String(req.body?.title || "").trim();
  const content = String(req.body?.content || "").trim();
  if (!title || !content) {
    return res.status(400).json({ error: "Titre et contenu requis." });
  }
  const item = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    title: title.slice(0, 120),
    content: content.slice(0, 2000),
    createdAt: Date.now(),
    seenBy: [],
    seenUsers: []
  };
  newsItems.unshift(item);
  savePersistedData();
  res.status(201).json({
    ok: true,
    item: {
      id: item.id,
      title: item.title,
      content: item.content,
      createdAt: item.createdAt,
      seenCount: 0,
      alreadySeen: false,
      seenUsers: []
    }
  });
});

app.post("/api/news/:id/seen", (req, res) => {
  const item = newsItems.find((n) => n.id === req.params.id);
  if (!item) {
    return res.status(404).json({ error: "Actualité introuvable." });
  }
  const cookies = getCookies(req);
  const session = verifyPayload(cookies.army_v2_session);
  const viewerId = session?.userId || `guest-${req.ip}`;
  const readerName = session?.username || "Visiteur";

  item.seenUsers = Array.isArray(item.seenUsers) ? item.seenUsers : [];
  const alreadySeen = item.seenBy.includes(viewerId);
  if (!alreadySeen) {
    item.seenBy.push(viewerId);
    if (!item.seenUsers.includes(readerName)) {
      item.seenUsers.push(readerName);
    }
    savePersistedData();
  }
  res.json({
    ok: true,
    seenCount: item.seenBy.length,
    alreadySeen: true,
    seenUsers: item.seenUsers
  });
});

app.delete("/api/news/:id", requireFounder, (req, res) => {
  const before = newsItems.length;
  newsItems = newsItems.filter((n) => n.id !== req.params.id);
  if (newsItems.length === before) {
    return res.status(404).json({ error: "Actualité introuvable." });
  }
  savePersistedData();
  res.json({ ok: true });
});

// --- ROUTES PLANNINGS COMMUNS ROSTERS (TRY & TRY GC) ---
app.get("/api/rosters/:key", async (req, res) => {
  const key = req.params.key;
  if (!rostersStore[key]) {
    return res.status(404).json({ error: "Roster introuvable." });
  }
  const ctx = await getAuthedMemberContext(req, res);
  if (!ctx) return;

  if (!canAccessRosterKey(ctx.perms, key)) {
    return res.status(403).json({ error: "Accès refusé à ce roster." });
  }

  const members = ctx.perms.isFounder
    ? rostersStore[key]
    : rostersStore[key].filter((m) => m.ownerId === ctx.session.userId);

  res.json({ key, members });
});

app.post("/api/rosters/:key/join", async (req, res) => {
  const key = req.params.key;
  if (!rostersStore[key]) {
    return res.status(404).json({ error: "Roster introuvable." });
  }
  const ctx = await getAuthedMemberContext(req, res);
  if (!ctx) return;

  if (!canAccessRosterKey(ctx.perms, key)) {
    return res.status(403).json({ error: "Accès refusé à ce roster." });
  }

  const pseudo = String(req.body?.pseudo || "").trim();
  const info = String(req.body?.info || "").trim();
  if (!pseudo) {
    return res.status(400).json({ error: "Pseudo requis." });
  }

  const already = rostersStore[key].find((m) => m.ownerId === ctx.session.userId);
  if (already) {
    return res.status(409).json({ error: "Tu es déjà inscrit dans ce roster." });
  }

  const member = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    ownerId: ctx.session.userId,
    pseudo: pseudo.slice(0, 40),
    info: info.slice(0, 60),
    frozen: false,
    slots: {}
  };
  rostersStore[key].push(member);
  savePersistedData();

  const members = ctx.perms.isFounder
    ? rostersStore[key]
    : rostersStore[key].filter((m) => m.ownerId === ctx.session.userId);

  res.status(201).json({ ok: true, member, members });
});

app.post("/api/rosters/:key/slot", async (req, res) => {
  const key = req.params.key;
  if (!rostersStore[key]) {
    return res.status(404).json({ error: "Roster introuvable." });
  }
  const ctx = await getAuthedMemberContext(req, res);
  if (!ctx) return;

  if (!canAccessRosterKey(ctx.perms, key)) {
    return res.status(403).json({ error: "Accès refusé à ce roster." });
  }

  const { memberId, slotKey, state } = req.body || {};
  const allowedStates = ["none", "present", "absent", "maybe"];
  const member = rostersStore[key].find((m) => m.id === memberId);
  if (!member) {
    return res.status(404).json({ error: "Joueur introuvable." });
  }
  if (member.ownerId !== ctx.session.userId && !ctx.perms.isFounder) {
    return res.status(403).json({ error: "Tu ne peux modifier que ton propre planning." });
  }
  if (member.frozen && !ctx.perms.isFounder) {
    return res.status(403).json({ error: "Ton planning est figé. Défige-le pour le modifier." });
  }
  if (typeof slotKey !== "string" || !allowedStates.includes(state)) {
    return res.status(400).json({ error: "État de case invalide." });
  }

  member.slots = member.slots || {};
  if (state === "none") {
    delete member.slots[slotKey];
  } else {
    member.slots[slotKey] = state;
  }
  savePersistedData();

  const members = ctx.perms.isFounder
    ? rostersStore[key]
    : rostersStore[key].filter((m) => m.ownerId === ctx.session.userId);

  res.json({ ok: true, member, members });
});

app.post("/api/rosters/:key/freeze", async (req, res) => {
  const key = req.params.key;
  if (!rostersStore[key]) {
    return res.status(404).json({ error: "Roster introuvable." });
  }
  const ctx = await getAuthedMemberContext(req, res);
  if (!ctx) return;

  if (!canAccessRosterKey(ctx.perms, key)) {
    return res.status(403).json({ error: "Accès refusé à ce roster." });
  }

  const { memberId, frozen } = req.body || {};
  const member = rostersStore[key].find((m) => m.id === memberId);
  if (!member) {
    return res.status(404).json({ error: "Joueur introuvable." });
  }
  if (member.ownerId !== ctx.session.userId && !ctx.perms.isFounder) {
    return res.status(403).json({ error: "Tu ne peux figer que ton propre planning." });
  }

  member.frozen = Boolean(frozen);
  savePersistedData();

  const members = ctx.perms.isFounder
    ? rostersStore[key]
    : rostersStore[key].filter((m) => m.ownerId === ctx.session.userId);

  res.json({ ok: true, member, members });
});

app.post("/api/rosters/:key/reset-slots", requireFounder, (req, res) => {
  const key = req.params.key;
  if (!rostersStore[key]) {
    return res.status(404).json({ error: "Roster introuvable." });
  }
  const forceAll = Boolean(req.body?.forceAll);
  resetRosterSlots(key, forceAll);
  res.json({ ok: true, members: rostersStore[key] });
});

app.delete("/api/rosters/:key/:memberId", requireFounder, (req, res) => {
  const key = req.params.key;
  if (!rostersStore[key]) {
    return res.status(404).json({ error: "Roster introuvable." });
  }
  rostersStore[key] = rostersStore[key].filter((m) => m.id !== req.params.memberId);
  savePersistedData();
  res.json({ ok: true, members: rostersStore[key] });
});

app.get("/auth/discord", (req, res) => {
  if (!CLIENT_ID || !REDIRECT_URI) {
    return res
      .status(500)
      .send("Configuration Discord OAuth2 manquante (DISCORD_CLIENT_ID / DISCORD_REDIRECT_URI).");
  }

  const state = crypto.randomBytes(16).toString("hex");
  res.cookie("army_v2_state", state, {
    httpOnly: true,
    sameSite: "lax",
    maxAge: 10 * 60 * 1000
  });

  const params = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    response_type: "code",
    scope: "identify",
    state
  });

  res.redirect(`https://discord.com/api/oauth2/authorize?${params.toString()}`);
});

app.get("/auth/discord/callback", async (req, res) => {
  const { code, state } = req.query;
  const cookies = getCookies(req);

  if (!code || !state || state !== cookies.army_v2_state) {
    return res.status(400).send("État OAuth2 invalide.");
  }

  if (!CLIENT_ID || !CLIENT_SECRET || !REDIRECT_URI) {
    return res.status(500).send("Variables OAuth2 incomplètes.");
  }

  try {
    const tokenRes = await fetch("https://discord.com/api/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        grant_type: "authorization_code",
        code: String(code),
        redirect_uri: REDIRECT_URI
      })
    });

    if (!tokenRes.ok) {
      return res.status(401).send("Échec de l'authentification Discord.");
    }

    const tokenData = await tokenRes.json();
    const meRes = await fetch("https://discord.com/api/users/@me", {
      headers: { Authorization: `Bearer ${tokenData.access_token}` }
    });

    if (!meRes.ok) {
      return res.status(401).send("Impossible de lire le profil Discord.");
    }

    const user = await meRes.json();
    const displayName = user.global_name || user.username || "Membre";
    const avatarUrl = user.avatar
      ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=128`
      : null;

    const cookieVal = signPayload({
      userId: user.id,
      username: displayName,
      avatar: avatarUrl,
      exp: Date.now() + 7 * 24 * 60 * 60 * 1000
    });

    res.clearCookie("army_v2_state");
    res.cookie("army_v2_session", cookieVal, {
      httpOnly: true,
      sameSite: "lax",
      maxAge: 7 * 24 * 60 * 60 * 1000
    });

    return res.redirect("/");
  } catch (err) {
    console.error("Erreur callback :", err.message);
    return res.status(500).send("Erreur lors de la connexion Discord.");
  }
});

app.post("/auth/logout", (req, res) => {
  res.clearCookie("army_v2_session");
  res.json({ ok: true });
});

app.listen(PORT, () => {
  console.log(`🌐 Serveur démarré sur le port ${PORT} (DATA_DIR=${DATA_DIR})`);
});

if (!BOT_TOKEN) {
  console.error("❌ TOKEN manquant.");
} else {
  client.login(BOT_TOKEN).catch((err) => {
    console.error("❌ Connexion bot échouée :", err.message);
  });
}