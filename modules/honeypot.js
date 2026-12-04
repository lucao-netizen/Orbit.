// Modul: Honeypot mit fester Nachricht, Kanalwahl & optionaler Kick-Anzahl
const {
  EmbedBuilder,
  ChannelType,
  PermissionFlagsBits,
  SlashCommandBuilder,
  MessageFlags,
  Events,
} = require('discord.js');
const { save, cfg } = require('../utils/db');

const admin = PermissionFlagsBits.ManageGuild;
const reply = (i, content, extra = {}) => i.reply({ content, flags: MessageFlags.Ephemeral, ...extra });

const FIXED_HONEYPOT_MESSAGE =
  '🍯 **Honeypot-Falle aktiv!**\n\nDieser Kanal dient als Schutz gegen Spam- und Bot-Accounts. Wer hier schreibt, wird automatisch entfernt.';

const commands = [
  new SlashCommandBuilder()
    .setName('honeypot-setup')
    .setDescription('Honeypot-Kanal festlegen und wählen, ob die Kick-Anzahl angezeigt wird')
    .addChannelOption(o =>
      o.setName('kanal')
        .setDescription('Honeypot-Kanal (z.B. #honeypot)')
        .addChannelTypes(ChannelType.GuildText)
        .setRequired(true)
    )
    .addBooleanOption(o =>
      o.setName('kick-anzahl-zeigen')
        .setDescription('Soll angezeigt werden, wie viele Nutzer bereits gekickt wurden?')
        .setRequired(true)
    )
    .addBooleanOption(o =>
      o.setName('aktiv')
        .setDescription('Honeypot aktivieren oder deaktivieren (Standard: an)')
    )
    .setDefaultMemberPermissions(admin),
  new SlashCommandBuilder()
    .setName('honeypot-status')
    .setDescription('Zeigt die aktuelle Honeypot-Einstellung an')
    .setDefaultMemberPermissions(admin),
].map(c => c.toJSON());

function getHpCfg(c) {
  c.honeypot ??= {
    channelId: null,
    panelMessageId: null,
    showKickCount: true,
    kickCount: 0,
    enabled: false,
  };
  c.honeypot.kickCount ??= 0;
  c.honeypot.showKickCount ??= true;
  return c.honeypot;
}

function buildTrapEmbed(hp, color) {
  const embed = new EmbedBuilder()
    .setTitle('🍯 Honeypot')
    .setDescription(FIXED_HONEYPOT_MESSAGE)
    .setColor(color || '#6861e0');

  if (hp.showKickCount) {
    embed.addFields({
      name: '👢 Bisherige Kicks',
      value: `**${hp.kickCount}**`,
      inline: true,
    });
  }

  return embed;
}

async function refreshTrapMessage(guild, hp, color) {
  if (!hp.channelId || !hp.panelMessageId) return;
  const ch = await guild.channels.fetch(hp.channelId).catch(() => null);
  if (!ch?.messages) return;
  const msg = await ch.messages.fetch(hp.panelMessageId).catch(() => null);
  if (!msg) return;
  await msg.edit({ embeds: [buildTrapEmbed(hp, color)] }).catch(() => {});
}

async function handle(i) {
  if (!i.guild || !i.isChatInputCommand()) return false;
  const c = cfg(i.guildId);
  const hp = getHpCfg(c);

  if (i.commandName === 'honeypot-setup') {
    const ch = i.options.getChannel('kanal');
    const showCount = i.options.getBoolean('kick-anzahl-zeigen');
    const enabled = i.options.getBoolean('aktiv') ?? true;

    hp.channelId = ch.id;
    hp.showKickCount = showCount;
    hp.enabled = enabled;

    const sent = await ch.send({ embeds: [buildTrapEmbed(hp, c.panel?.color)] });
    hp.panelMessageId = sent.id;
    save();

    await reply(
      i,
      `✅ Honeypot in ${ch} eingerichtet (${enabled ? '🟢 Aktiv' : '🔴 Inaktiv'} | Kick-Anzahl anzeigen: **${showCount ? 'Ja' : 'Nein'}**).`
    );
    return true;
  }

  if (i.commandName === 'honeypot-status') {
    const chTxt = hp.channelId ? `<#${hp.channelId}>` : 'Nicht gesetzt';
    const countTxt = hp.showKickCount ? `Ja (**${hp.kickCount}** Kicks)` : 'Nein (ausgeblendet)';
    await reply(
      i,
      `🍯 **Honeypot-Status:** ${hp.enabled ? '🟢 Aktiv' : '🔴 Inaktiv'}\n📍 **Kanal:** ${chTxt}\n👢 **Kick-Anzahl:** ${countTxt}`
    );
    return true;
  }

  return false;
}

async function onMessageCreate(message) {
  if (!message.guild || message.author.bot) return false;
  const c = cfg(message.guild.id);
  const hp = getHpCfg(c);

  if (!hp.enabled || !hp.channelId || message.channel.id !== hp.channelId) return false;

  await message.delete().catch(() => {});

  const member = message.member || (await message.guild.members.fetch(message.author.id).catch(() => null));
  if (!member) return true;

  if (member.permissions.has(PermissionFlagsBits.Administrator) || !member.kickable) {
    return true;
  }

  await member.kick('Orbit Honeypot – Nachricht im Honeypot-Kanal gesendet').catch(() => {});
  hp.kickCount += 1;
  save();

  await refreshTrapMessage(message.guild, hp, c.panel?.color);

  const logId = c.logChannel;
  if (logId) {
    const logCh = await message.guild.channels.fetch(logId).catch(() => null);
    logCh?.send({
      embeds: [
        new EmbedBuilder()
          .setTitle('🍯 Honeypot-Kick')
          .setColor(0xed4245)
          .addFields(
            { name: 'Nutzer', value: `${message.author.tag} (\`${message.author.id}\`)`, inline: true },
            { name: 'Kanal', value: `<#${message.channel.id}>`, inline: true },
            ...(hp.showKickCount ? [{ name: 'Gesamt-Kicks', value: `**${hp.kickCount}**`, inline: true }] : [])
          )
          .setTimestamp(),
      ],
    }).catch(() => {});
  }

  return true;
}

module.exports = { commands, handle, onMessageCreate, Events };
