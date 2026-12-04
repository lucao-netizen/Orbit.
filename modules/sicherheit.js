// Modul: Sicherheitssystem (Anti-Invite, Anti-Link, Anti-Spam, Anti-CAPS, Anti-Mass-Mention)
const {
  EmbedBuilder,
  ChannelType,
  PermissionFlagsBits,
  SlashCommandBuilder,
  MessageFlags,
} = require('discord.js');
const { save, cfg } = require('../utils/db');

const admin = PermissionFlagsBits.ManageGuild;
const reply = (i, content, extra = {}) => i.reply({ content, flags: MessageFlags.Ephemeral, ...extra });

const INVITE_REGEX = /(?:https?:\/\/)?(?:www\.)?(?:discord\.gg|discordapp\.com\/invite|discord\.com\/invite)\/[a-zA-Z0-9-]+/i;
const LINK_REGEX = /https?:\/\/[^\s<>]+/i;
const spamTracker = new Map(); // `${guildId}:${userId}` -> timestamps[]

const commands = [
  new SlashCommandBuilder()
    .setName('sicherheit-setup')
    .setDescription('Einzelne Sicherheitsfunktionen ein- oder ausschalten')
    .addBooleanOption(o => o.setName('anti-invite').setDescription('Fremde Discord-Invites blockieren'))
    .addBooleanOption(o => o.setName('anti-link').setDescription('Externe Links blockieren'))
    .addBooleanOption(o => o.setName('anti-spam').setDescription('Schnelles Nachrichten-Spamming blockieren'))
    .addBooleanOption(o => o.setName('anti-caps').setDescription('Extremen Großbuchstaben-Spam blockieren'))
    .addBooleanOption(o => o.setName('anti-mass-mention').setDescription('Zu viele @Erwähnungen in einer Nachricht blockieren'))
    .addChannelOption(o =>
      o.setName('log-kanal')
        .setDescription('Optionaler Log-Kanal für Sicherheitsverstöße')
        .addChannelTypes(ChannelType.GuildText)
    )
    .setDefaultMemberPermissions(admin),
  new SlashCommandBuilder()
    .setName('sicherheit-status')
    .setDescription('Zeigt alle aktiven Schutzfunktionen an')
    .setDefaultMemberPermissions(admin),
].map(c => c.toJSON());

function getSecCfg(c) {
  c.security ??= {
    antiInvite: true,
    antiLink: false,
    antiSpam: true,
    antiCaps: false,
    antiMassMention: true,
    logChannelId: null,
  };
  return c.security;
}

function isBypassed(member) {
  if (!member) return false;
  return (
    member.permissions.has(PermissionFlagsBits.Administrator) ||
    member.permissions.has(PermissionFlagsBits.ManageGuild) ||
    member.permissions.has(PermissionFlagsBits.ModerateMembers)
  );
}

function checkViolation(content, guildId, userId, sec) {
  if (sec.antiInvite && INVITE_REGEX.test(content)) {
    return 'Discord-Einladungslink';
  }

  if (sec.antiLink && LINK_REGEX.test(content)) {
    return 'Externer Link';
  }

  if (sec.antiMassMention) {
    const mentions = (content.match(/<@!?\d+>|<@&\d+>/g) || []).length;
    if (mentions >= 5) return `Mass-Mention (${mentions} Erwähnungen)`;
  }

  if (sec.antiCaps) {
    const letters = (content.match(/[a-zA-ZäöüÄÖÜß]/g) || []);
    const upper = (content.match(/[A-ZÄÖÜ]/g) || []);
    if (letters.length >= 10 && upper.length / letters.length >= 0.75) {
      return 'Extremes CAPS';
    }
  }

  if (sec.antiSpam) {
    const key = `${guildId}:${userId}`;
    const now = Date.now();
    const recent = (spamTracker.get(key) || []).filter(ts => now - ts < 5000);
    recent.push(now);
    spamTracker.set(key, recent);
    if (recent.length >= 5) {
      spamTracker.set(key, []);
      return 'Nachrichten-Spam (5+ in 5s)';
    }
  }

  return null;
}

async function handle(i) {
  if (!i.guild || !i.isChatInputCommand()) return false;
  const c = cfg(i.guildId);
  const sec = getSecCfg(c);

  if (i.commandName === 'sicherheit-setup') {
    const o = i.options;
    if (o.getBoolean('anti-invite') !== null) sec.antiInvite = o.getBoolean('anti-invite');
    if (o.getBoolean('anti-link') !== null) sec.antiLink = o.getBoolean('anti-link');
    if (o.getBoolean('anti-spam') !== null) sec.antiSpam = o.getBoolean('anti-spam');
    if (o.getBoolean('anti-caps') !== null) sec.antiCaps = o.getBoolean('anti-caps');
    if (o.getBoolean('anti-mass-mention') !== null) sec.antiMassMention = o.getBoolean('anti-mass-mention');
    if (o.getChannel('log-kanal')) sec.logChannelId = o.getChannel('log-kanal').id;
    save();

    await reply(
      i,
      `✅ Sicherheitseinstellungen gespeichert.\n• Anti-Invite: **${sec.antiInvite ? '🟢 An' : '🔴 Aus'}**\n• Anti-Link: **${sec.antiLink ? '🟢 An' : '🔴 Aus'}**\n• Anti-Spam: **${sec.antiSpam ? '🟢 An' : '🔴 Aus'}**\n• Anti-CAPS: **${sec.antiCaps ? '🟢 An' : '🔴 Aus'}**\n• Anti-Mass-Mention: **${sec.antiMassMention ? '🟢 An' : '🔴 Aus'}**`
    );
    return true;
  }

  if (i.commandName === 'sicherheit-status') {
    const logTxt = (sec.logChannelId || c.logChannel) ? `<#${sec.logChannelId || c.logChannel}>` : 'Keiner';
    await reply(
      i,
      `🛡️ **Sicherheitssystem**\n• Anti-Invite: **${sec.antiInvite ? '🟢 An' : '🔴 Aus'}**\n• Anti-Link: **${sec.antiLink ? '🟢 An' : '🔴 Aus'}**\n• Anti-Spam: **${sec.antiSpam ? '🟢 An' : '🔴 Aus'}**\n• Anti-CAPS: **${sec.antiCaps ? '🟢 An' : '🔴 Aus'}**\n• Anti-Mass-Mention: **${sec.antiMassMention ? '🟢 An' : '🔴 Aus'}**\n• Log-Kanal: ${logTxt}`
    );
    return true;
  }

  return false;
}

async function onMessageCreate(message) {
  if (!message.guild || message.author.bot) return false;
  const c = cfg(message.guild.id);
  const sec = getSecCfg(c);

  const member = message.member || (await message.guild.members.fetch(message.author.id).catch(() => null));
  if (isBypassed(member)) return false;

  const reason = checkViolation(message.content || '', message.guild.id, message.author.id, sec);
  if (!reason) return false;

  await message.delete().catch(() => {});

  const warn = await message.channel
    .send(`⚠️ ${message.author}, deine Nachricht wurde blockiert (**${reason}**).`)
    .catch(() => null);
  if (warn) setTimeout(() => warn.delete().catch(() => {}), 5000);

  const logId = sec.logChannelId || c.logChannel;
  if (logId) {
    const logCh = await message.guild.channels.fetch(logId).catch(() => null);
    logCh?.send({
      embeds: [
        new EmbedBuilder()
          .setTitle('🛡️ Sicherheitsverstoß blockiert')
          .setColor('#6861e0')
          .addFields(
            { name: 'Nutzer', value: `${message.author.tag} (\`${message.author.id}\`)`, inline: true },
            { name: 'Kanal', value: `<#${message.channel.id}>`, inline: true },
            { name: 'Grund', value: reason, inline: true },
            { name: 'Inhalt', value: (message.content || '*[leer]*').slice(0, 1000), inline: false }
          )
          .setTimestamp(),
      ],
    }).catch(() => {});
  }

  return true;
}

module.exports = { commands, handle, onMessageCreate };
