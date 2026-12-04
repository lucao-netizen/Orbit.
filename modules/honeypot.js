// Modul: Honeypot mit deutlicher Warnansicht, Anpassung & anpassbarer Kick-DM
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

const DEFAULT_TITLE = '🚨 HONEYPOT-FALLE — NICHT SCHREIBEN! 🚨';
const DEFAULT_DESCRIPTION =
  '⛔ **STOPP! Dieser Kanal ist eine automatische Sicherheitsfalle.**\n\n' +
  '• Echte Mitglieder dürfen hier **auf keinen Fall** schreiben.\n' +
  '• Jede Nachricht löst sofort einen **automatischen Kick** aus.\n' +
  '• Dient zum Abfangen von Spam-, Raid- und Bot-Accounts.';
const DEFAULT_DM =
  'Du wurdest auf **{server}** automatisch gekickt, weil du im Honeypot-Kanal (**#{kanal}**) eine Nachricht gesendet hast.';

const commands = [
  new SlashCommandBuilder()
    .setName('honeypot-setup')
    .setDescription('Honeypot-Kanal, Ansicht und Kick-DM einrichten oder anpassen')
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
    .addStringOption(o =>
      o.setName('titel')
        .setDescription('Eigener Warn-Titel im Honeypot-Kanal (optional)')
    )
    .addStringOption(o =>
      o.setName('text')
        .setDescription('Eigener Warntext im Kanal (\\n für Zeilenumbruch, optional)')
    )
    .addStringOption(o =>
      o.setName('kick-dm')
        .setDescription('Eigene DM beim Kick ({server} und {kanal} nutzbar, optional)')
    )
    .setDefaultMemberPermissions(admin),
  new SlashCommandBuilder()
    .setName('honeypot-status')
    .setDescription('Zeigt die aktuelle Honeypot-Konfiguration an')
    .setDefaultMemberPermissions(admin),
].map(c => c.toJSON());

function getHpCfg(c) {
  c.honeypot ??= {
    channelId: null,
    panelMessageId: null,
    showKickCount: true,
    kickCount: 0,
    enabled: false,
    title: DEFAULT_TITLE,
    description: DEFAULT_DESCRIPTION,
    kickDm: DEFAULT_DM,
  };
  c.honeypot.kickCount ??= 0;
  c.honeypot.showKickCount ??= true;
  c.honeypot.title ??= DEFAULT_TITLE;
  c.honeypot.description ??= DEFAULT_DESCRIPTION;
  c.honeypot.kickDm ??= DEFAULT_DM;
  return c.honeypot;
}

function formatText(raw, guild, channel) {
  return String(raw || '')
    .replace(/\\n/g, '\n')
    .replace(/\{server\}/gi, guild?.name || 'Server')
    .replace(/\{kanal\}/gi, channel?.name || 'honeypot');
}

function buildTrapEmbed(hp, guild, channel, color) {
  const embed = new EmbedBuilder()
    .setTitle(formatText(hp.title || DEFAULT_TITLE, guild, channel))
    .setDescription(formatText(hp.description || DEFAULT_DESCRIPTION, guild, channel))
    .setColor(0xed4245)
    .setFooter({ text: `Orbit Security • ${color || '#6861e0'}` })
    .setTimestamp();

  if (hp.showKickCount) {
    embed.addFields({
      name: '👢 Automatische Kicks gesamt',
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
  await msg.edit({ embeds: [buildTrapEmbed(hp, guild, ch, color)] }).catch(() => {});
}

async function handle(i) {
  if (!i.guild || !i.isChatInputCommand()) return false;
  const c = cfg(i.guildId);
  const hp = getHpCfg(c);

  if (i.commandName === 'honeypot-setup') {
    const ch = i.options.getChannel('kanal');
    const showCount = i.options.getBoolean('kick-anzahl-zeigen');
    const enabled = i.options.getBoolean('aktiv') ?? true;
    const title = i.options.getString('titel');
    const desc = i.options.getString('text');
    const kickDm = i.options.getString('kick-dm');

    hp.channelId = ch.id;
    hp.showKickCount = showCount;
    hp.enabled = enabled;
    if (title !== null) hp.title = title.trim() || DEFAULT_TITLE;
    if (desc !== null) hp.description = desc.trim() || DEFAULT_DESCRIPTION;
    if (kickDm !== null) hp.kickDm = kickDm.trim() || DEFAULT_DM;

    const sent = await ch.send({ embeds: [buildTrapEmbed(hp, i.guild, ch, c.panel?.color)] });
    hp.panelMessageId = sent.id;
    save();

    await reply(
      i,
      `✅ Honeypot in ${ch} eingerichtet (${enabled ? '🟢 Aktiv' : '🔴 Inaktiv'} | Kick-Anzahl: **${showCount ? 'Ja' : 'Nein'}**).`
    );
    return true;
  }

  if (i.commandName === 'honeypot-status') {
    const chTxt = hp.channelId ? `<#${hp.channelId}>` : 'Nicht gesetzt';
    const countTxt = hp.showKickCount ? `Ja (**${hp.kickCount}** Kicks)` : 'Nein (ausgeblendet)';
    const dmPreview = formatText(hp.kickDm, i.guild, { name: 'honeypot' });
    await reply(
      i,
      `🍯 **Honeypot-Status:** ${hp.enabled ? '🟢 Aktiv' : '🔴 Inaktiv'}\n📍 **Kanal:** ${chTxt}\n👢 **Kick-Anzahl:** ${countTxt}\n✉️ **Kick-DM:** ${dmPreview}`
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

  const dmText = formatText(hp.kickDm || DEFAULT_DM, message.guild, message.channel);
  await message.author.send({
    embeds: [
      new EmbedBuilder()
        .setTitle('👢 Automatischer Kick — Honeypot')
        .setDescription(dmText)
        .setColor(0xed4245)
        .setTimestamp(),
    ],
  }).catch(() => {});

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
