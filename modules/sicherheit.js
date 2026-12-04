// Modul: Erweitertes Sicherheitssystem (Anti-Invite, Anti-Link, Anti-Spam, Anti-CAPS, Anti-Mass-Mention, Anti-Badword, Auto-Timeout & Ausnahme-Kanäle)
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
const strikeTracker = new Map(); // `${guildId}:${userId}` -> count

const commands = [
  new SlashCommandBuilder()
    .setName('sicherheit-setup')
    .setDescription('Sicherheitsfunktionen, Auto-Timeout und Log-Kanal konfigurieren')
    .addBooleanOption(o => o.setName('anti-invite').setDescription('Fremde Discord-Invites blockieren'))
    .addBooleanOption(o => o.setName('anti-link').setDescription('Externe Links blockieren'))
    .addBooleanOption(o => o.setName('anti-spam').setDescription('Schnelles Nachrichten-Spamming blockieren'))
    .addBooleanOption(o => o.setName('anti-caps').setDescription('Extremen Großbuchstaben-Spam blockieren'))
    .addBooleanOption(o => o.setName('anti-mass-mention').setDescription('Zu viele @Erwähnungen in einer Nachricht blockieren'))
    .addBooleanOption(o => o.setName('anti-badword').setDescription('Verbotene Wörter blockieren'))
    .addIntegerOption(o =>
      o.setName('auto-timeout-minuten')
        .setDescription('Automatischer Timeout in Minuten bei Verstößen (0 = aus, max. 1440)')
        .setMinValue(0)
        .setMaxValue(1440)
    )
    .addChannelOption(o =>
      o.setName('log-kanal')
        .setDescription('Optionaler Log-Kanal für Sicherheitsverstöße')
        .addChannelTypes(ChannelType.GuildText)
    )
    .setDefaultMemberPermissions(admin),
  new SlashCommandBuilder()
    .setName('sicherheit-woerter')
    .setDescription('Verbotene Wörter für Anti-Badword festlegen oder anzeigen')
    .addStringOption(o =>
      o.setName('woerter')
        .setDescription('Wörter getrennt durch | oder , (leer lassen = nur anzeigen)')
    )
    .setDefaultMemberPermissions(admin),
  new SlashCommandBuilder()
    .setName('sicherheit-ausnahme')
    .setDescription('Kanal als Ausnahme hinzufügen oder entfernen')
    .addChannelOption(o =>
      o.setName('kanal')
        .setDescription('Kanal umschalten')
        .addChannelTypes(ChannelType.GuildText)
        .setRequired(true)
    )
    .setDefaultMemberPermissions(admin),
  new SlashCommandBuilder()
    .setName('sicherheit-status')
    .setDescription('Zeigt alle aktiven Schutzfunktionen und Einstellungen an')
    .setDefaultMemberPermissions(admin),
].map(c => c.toJSON());

function getSecCfg(c) {
  c.security ??= {
    antiInvite: true,
    antiLink: false,
    antiSpam: true,
    antiCaps: false,
    antiMassMention: true,
    antiBadword: false,
    badwords: [],
    timeoutMinutes: 5,
    ignoredChannels: [],
    logChannelId: null,
  };
  c.security.badwords ??= [];
  c.security.ignoredChannels ??= [];
  c.security.timeoutMinutes ??= 0;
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
  const lower = content.toLowerCase();

  if (sec.antiInvite && INVITE_REGEX.test(content)) {
    return { reason: 'Discord-Einladungslink', instantTimeout: false };
  }

  if (sec.antiLink && LINK_REGEX.test(content)) {
    return { reason: 'Externer Link', instantTimeout: false };
  }

  if (sec.antiBadword && Array.isArray(sec.badwords) && sec.badwords.length) {
    const hit = sec.badwords.find(w => w && lower.includes(w.toLowerCase()));
    if (hit) {
      return { reason: `Verbotenes Wort (${hit})`, instantTimeout: false };
    }
  }

  if (sec.antiMassMention) {
    const mentions = (content.match(/<@!?\d+>|<@&\d+>/g) || []).length;
    if (mentions >= 5) {
      return { reason: `Mass-Mention (${mentions} Erwähnungen)`, instantTimeout: true };
    }
  }

  if (sec.antiCaps) {
    const letters = content.match(/[a-zA-ZäöüÄÖÜß]/g) || [];
    const upper = content.match(/[A-ZÄÖÜ]/g) || [];
    if (letters.length >= 10 && upper.length / letters.length >= 0.75) {
      return { reason: 'Extremes CAPS', instantTimeout: false };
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
      return { reason: 'Nachrichten-Spam (5+ in 5s)', instantTimeout: true };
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
    if (o.getBoolean('anti-badword') !== null) sec.antiBadword = o.getBoolean('anti-badword');
    if (o.getInteger('auto-timeout-minuten') !== null) sec.timeoutMinutes = o.getInteger('auto-timeout-minuten');
    if (o.getChannel('log-kanal')) sec.logChannelId = o.getChannel('log-kanal').id;
    save();

    await reply(
      i,
      `✅ Sicherheitseinstellungen gespeichert.\n` +
      `• Anti-Invite: **${sec.antiInvite ? '🟢 An' : '🔴 Aus'}**\n` +
      `• Anti-Link: **${sec.antiLink ? '🟢 An' : '🔴 Aus'}**\n` +
      `• Anti-Spam: **${sec.antiSpam ? '🟢 An' : '🔴 Aus'}**\n` +
      `• Anti-CAPS: **${sec.antiCaps ? '🟢 An' : '🔴 Aus'}**\n` +
      `• Anti-Mass-Mention: **${sec.antiMassMention ? '🟢 An' : '🔴 Aus'}**\n` +
      `• Anti-Badword: **${sec.antiBadword ? '🟢 An' : '🔴 Aus'}**\n` +
      `• Auto-Timeout: **${sec.timeoutMinutes > 0 ? `${sec.timeoutMinutes} Min.` : 'Aus'}**`
    );
    return true;
  }

  if (i.commandName === 'sicherheit-woerter') {
    const raw = i.options.getString('woerter');
    if (!raw) {
      const list = sec.badwords.length ? sec.badwords.map(w => `\`${w}\``).join(', ') : '*Keine Wörter hinterlegt*';
      await reply(i, `🔤 **Verbotene Wörter (${sec.badwords.length}):** ${list}`);
      return true;
    }

    sec.badwords = raw
      .split(/[|,]/g)
      .map(w => w.trim().toLowerCase())
      .filter(Boolean)
      .slice(0, 100);
    save();

    await reply(i, `✅ **${sec.badwords.length}** verbotene(s) Wort/Wörter gespeichert.`);
    return true;
  }

  if (i.commandName === 'sicherheit-ausnahme') {
    const ch = i.options.getChannel('kanal');
    const idx = sec.ignoredChannels.indexOf(ch.id);
    let added;
    if (idx >= 0) {
      sec.ignoredChannels.splice(idx, 1);
      added = false;
    } else {
      sec.ignoredChannels.push(ch.id);
      added = true;
    }
    save();

    await reply(
      i,
      added
        ? `✅ ${ch} wurde zu den **Ausnahme-Kanälen** hinzugefügt.`
        : `🗑️ ${ch} wurde aus den **Ausnahme-Kanälen** entfernt.`
    );
    return true;
  }

  if (i.commandName === 'sicherheit-status') {
    const logTxt = (sec.logChannelId || c.logChannel) ? `<#${sec.logChannelId || c.logChannel}>` : 'Keiner';
    const exTxt = sec.ignoredChannels.length ? sec.ignoredChannels.map(id => `<#${id}>`).join(', ') : 'Keine';
    await reply(
      i,
      `🛡️ **Sicherheitssystem**\n` +
      `• Anti-Invite: **${sec.antiInvite ? '🟢 An' : '🔴 Aus'}**\n` +
      `• Anti-Link: **${sec.antiLink ? '🟢 An' : '🔴 Aus'}**\n` +
      `• Anti-Spam: **${sec.antiSpam ? '🟢 An' : '🔴 Aus'}**\n` +
      `• Anti-CAPS: **${sec.antiCaps ? '🟢 An' : '🔴 Aus'}**\n` +
      `• Anti-Mass-Mention: **${sec.antiMassMention ? '🟢 An' : '🔴 Aus'}**\n` +
      `• Anti-Badword: **${sec.antiBadword ? `🟢 An (${sec.badwords.length} Wörter)` : '🔴 Aus'}**\n` +
      `• Auto-Timeout: **${sec.timeoutMinutes > 0 ? `${sec.timeoutMinutes} Min.` : 'Aus'}**\n` +
      `• Ausnahme-Kanäle: ${exTxt}\n` +
      `• Log-Kanal: ${logTxt}`
    );
    return true;
  }

  return false;
}

async function onMessageCreate(message) {
  if (!message.guild || message.author.bot) return false;
  const c = cfg(message.guild.id);
  const sec = getSecCfg(c);

  if (sec.ignoredChannels.includes(message.channel.id)) return false;

  const member = message.member || (await message.guild.members.fetch(message.author.id).catch(() => null));
  if (isBypassed(member)) return false;

  const hit = checkViolation(message.content || '', message.guild.id, message.author.id, sec);
  if (!hit) return false;

  await message.delete().catch(() => {});

  const strikeKey = `${message.guild.id}:${message.author.id}`;
  const strikes = (strikeTracker.get(strikeKey) || 0) + 1;
  strikeTracker.set(strikeKey, strikes);

  let timedOut = false;
  if (sec.timeoutMinutes > 0 && member?.moderatable && (hit.instantTimeout || strikes >= 2)) {
    const ms = sec.timeoutMinutes * 60 * 1000;
    await member.timeout(ms, `Orbit Sicherheit: ${hit.reason}`).then(() => {
      timedOut = true;
      strikeTracker.set(strikeKey, 0);
    }).catch(() => {});
  }

  const warn = await message.channel
    .send(
      `⚠️ ${message.author}, deine Nachricht wurde blockiert (**${hit.reason}**)${timedOut ? ` — du wurdest für **${sec.timeoutMinutes} Min.** stummgeschaltet` : ''}.`
    )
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
            { name: 'Grund', value: hit.reason, inline: true },
            ...(timedOut ? [{ name: 'Aktion', value: `Timeout (${sec.timeoutMinutes} Min.)`, inline: true }] : []),
            { name: 'Inhalt', value: (message.content || '*[leer]*').slice(0, 1000), inline: false }
          )
          .setTimestamp(),
      ],
    }).catch(() => {});
  }

  return true;
}

module.exports = { commands, handle, onMessageCreate };
