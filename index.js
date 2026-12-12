// Orbit – modularer Discord-Bot. Jede Datei in /modules ist ein Feature.
const fs = require('fs');
const path = require('path');
const { Client, GatewayIntentBits, Events, MessageFlags } = require('discord.js');
const { discordToken } = require('./utils/env');
const { initStore, flushStore, setBotGuildIds, storeStatus } = require('./utils/db');

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
});

// Alle Module automatisch laden
const modules = fs.readdirSync(path.join(__dirname, 'modules'))
  .filter(f => f.endsWith('.js'))
  .map(f => require(`./modules/${f}`));
const commands = modules.flatMap(m => m.commands || []);

function updateBotStatus() {
  setBotGuildIds([...client.guilds.cache.keys()]);
}

client.once(Events.ClientReady, async () => {
  updateBotStatus();
  for (const g of client.guilds.cache.values()) await g.commands.set(commands).catch(console.error);
  console.log(
    `Orbit online als ${client.user.tag} | ${modules.length} Modul(e) geladen | Store: ${storeStatus().mode}`,
  );
});

client.on(Events.GuildCreate, (g) => {
  updateBotStatus();
  g.commands.set(commands).catch(console.error);
});
client.on(Events.GuildDelete, updateBotStatus);

client.on(Events.MessageCreate, async (msg) => {
  try {
    for (const m of modules) {
      if (typeof m.onMessageCreate === 'function' && await m.onMessageCreate(msg, client)) return;
    }
  } catch (e) {
    console.error(e);
  }
});

client.on(Events.InteractionCreate, async (i) => {
  try {
    for (const m of modules) if (await m.handle(i, client)) return;
  } catch (e) {
    console.error(e);
    const msg = '❌ Fehler – prüfe die Bot-Rechte (Kanäle verwalten).';
    const opts = { content: msg, flags: MessageFlags.Ephemeral };
    if (i.replied || i.deferred) i.followUp(opts).catch(() => {});
    else i.reply(opts).catch(() => {});
  }
});

// Mini-Webserver für Hosting-Healthchecks (FadeHost, Port aus Umgebung)
const healthServer = require('http')
  .createServer((_, res) => res.end(client.isReady() ? 'Orbit läuft' : 'Orbit startet'))
  .listen(process.env.PORT || 3000);

// Bei Shutdown (FadeHost-Redeploy) ausstehende Änderungen noch schreiben.
let shuttingDown = false;
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`${signal} erhalten, speichere Daten und beende …`);
    try {
      await Promise.race([
        flushStore(),
        new Promise((resolve) => setTimeout(resolve, 5000)),
      ]);
    } catch (err) {
      console.error('[store] Flush beim Shutdown fehlgeschlagen:', err.message);
    }
    healthServer.close();
    client.destroy();
    process.exit(0);
  });
}

async function main() {
  const token = discordToken();
  if (!token) {
    console.error('DISCORD_TOKEN fehlt. Auf FadeHost in den Environment-Variablen setzen.');
    healthServer.close();
    process.exit(1);
  }
  // Store vor dem Login laden, damit Dashboard-Einstellungen von Anfang an
  // gelten. Ohne Supabase-Env läuft der Bot wie bisher mit data.json.
  await initStore().catch((err) => {
    console.error('[store] Initialisierung fehlgeschlagen, Fallback auf data.json:', err.message);
  });
  await client.login(token);
}

main().catch((err) => {
  console.error('Orbit konnte nicht starten:', err.message);
  healthServer.close();
  process.exit(1);
});
