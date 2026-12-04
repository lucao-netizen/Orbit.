// Orbit – modularer Discord-Bot. Jede Datei in /modules ist ein Feature.
const fs = require('fs');
const path = require('path');
const { Client, GatewayIntentBits, Events, MessageFlags } = require('discord.js');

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

client.once(Events.ClientReady, async () => {
  for (const g of client.guilds.cache.values()) await g.commands.set(commands).catch(console.error);
  console.log(`Orbit online als ${client.user.tag} | ${modules.length} Modul(e) geladen`);
});

client.on(Events.GuildCreate, g => g.commands.set(commands).catch(console.error));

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

// Mini-Webserver für Hosting-Healthchecks (Port & URL)
require('http').createServer((_, res) => res.end('Orbit läuft')).listen(process.env.PORT || 3000);

client.login(process.env.TOKEN);
