// Modul: Tickets + Bewertungssystem
const {
  EmbedBuilder, ActionRowBuilder, StringSelectMenuBuilder, StringSelectMenuOptionBuilder,
  ButtonBuilder, ButtonStyle, ChannelType, PermissionFlagsBits, SlashCommandBuilder, MessageFlags,
} = require('discord.js');
const { save, cfg, pending } = require('../utils/db');

const PRIO = {
  niedrig: { label: '🟢 Niedrig', color: 0x57f287 },
  mittel: { label: '🟡 Mittel', color: 0xfee75c },
  hoch: { label: '🟠 Hoch', color: 0xe67e22 },
  dringend: { label: '🔴 Dringend', color: 0xed4245 },
};
const admin = PermissionFlagsBits.ManageGuild;

const commands = [
  new SlashCommandBuilder().setName('panel-config').setDescription('Panel-Aussehen ändern')
    .addStringOption(o => o.setName('titel').setDescription('Titel'))
    .addStringOption(o => o.setName('beschreibung').setDescription('Beschreibung (\\n = Zeilenumbruch)'))
    .addStringOption(o => o.setName('farbe').setDescription('Hex-Farbe z.B. #ff0000'))
    .setDefaultMemberPermissions(admin),
  new SlashCommandBuilder().setName('panel-senden').setDescription('Ticket-Panel in einen Kanal senden')
    .addChannelOption(o => o.setName('kanal').setDescription('Zielkanal').addChannelTypes(ChannelType.GuildText).setRequired(true))
    .setDefaultMemberPermissions(admin),
  new SlashCommandBuilder().setName('kategorie-setzen').setDescription('Ticket-Kategorie erstellen/überschreiben')
    .addStringOption(o => o.setName('name').setDescription('Name').setRequired(true))
    .addStringOption(o => o.setName('emoji').setDescription('Emoji (auch Custom-Emoji)'))
    .addStringOption(o => o.setName('beschreibung').setDescription('Kurzbeschreibung im Auswahlmenü'))
    .addRoleOption(o => o.setName('staff-rolle').setDescription('Rolle, die diese Tickets sieht'))
    .addChannelOption(o => o.setName('discord-kategorie').setDescription('Discord-Kategorie für diese Tickets').addChannelTypes(ChannelType.GuildCategory))
    .addStringOption(o => o.setName('willkommen').setDescription('Nachricht im Ticket. {user} {kategorie} \\n = Zeilenumbruch'))
    .setDefaultMemberPermissions(admin),
  new SlashCommandBuilder().setName('kategorie-entfernen').setDescription('Kategorie löschen')
    .addStringOption(o => o.setName('name').setDescription('Name').setRequired(true))
    .setDefaultMemberPermissions(admin),
  new SlashCommandBuilder().setName('kategorie-liste').setDescription('Alle Kategorien anzeigen')
    .setDefaultMemberPermissions(admin),
  new SlashCommandBuilder().setName('ticket-config').setDescription('Allgemeine Einstellungen')
    .addChannelOption(o => o.setName('log-kanal').setDescription('Log-Kanal').addChannelTypes(ChannelType.GuildText))
    .addChannelOption(o => o.setName('bewertungs-kanal').setDescription('Kanal für Bewertungen (sonst Log-Kanal)').addChannelTypes(ChannelType.GuildText))
    .addBooleanOption(o => o.setName('bewertung').setDescription('Bewertung nach Ticket-Ende an/aus'))
    .addIntegerOption(o => o.setName('max-tickets').setDescription('Max. offene Tickets pro User').setMinValue(1).setMaxValue(10))
    .setDefaultMemberPermissions(admin),
  new SlashCommandBuilder().setName('bewertungen').setDescription('Bewertungs-Statistik anzeigen')
    .addUserOption(o => o.setName('staff').setDescription('Nur für dieses Teammitglied'))
    .setDefaultMemberPermissions(admin),
  // Im Ticket
  new SlashCommandBuilder().setName('claim').setDescription('Ticket übernehmen'),
  new SlashCommandBuilder().setName('prioritaet').setDescription('Priorität setzen')
    .addStringOption(o => o.setName('stufe').setDescription('Stufe').setRequired(true)
      .addChoices(...Object.entries(PRIO).map(([k, v]) => ({ name: v.label, value: k })))),
  new SlashCommandBuilder().setName('staff-rufen').setDescription('Staff-Rolle dieses Tickets pingen'),
  new SlashCommandBuilder().setName('ersteller-benachrichtigen').setDescription('Ticket-Ersteller pingen')
    .addStringOption(o => o.setName('nachricht').setDescription('Optionale Nachricht')),
  new SlashCommandBuilder().setName('user-hinzufuegen').setDescription('User zum Ticket hinzufügen')
    .addUserOption(o => o.setName('user').setDescription('User').setRequired(true)),
  new SlashCommandBuilder().setName('schliessen').setDescription('Ticket schließen'),
].map(c => c.toJSON());

const reply = (i, content, extra = {}) => i.reply({ content, flags: MessageFlags.Ephemeral, ...extra });
const fmt = (s) => s.replace(/\\n/g, '\n');
const stars = (n) => '⭐'.repeat(n) + '▫️'.repeat(5 - n);

const isStaff = (i, t) => {
  const cat = cfg(i.guildId).categories[t.category];
  return i.memberPermissions.has(admin) || (cat?.staffRole && i.member.roles.cache.has(cat.staffRole));
};

// ---------- Bewertung anfragen (per DM) ----------
async function askForRating(client, i, t) {
  const c = cfg(i.guildId);
  if (c.ratingEnabled === false) return;
  const key = i.channelId;
  pending()[key] = { guildId: i.guildId, userId: t.userId, staff: t.claimedBy, category: t.category };
  save();
  const row = new ActionRowBuilder().addComponents(
    [1, 2, 3, 4, 5].map(n => new ButtonBuilder().setCustomId(`rate:${key}:${n}`).setLabel(`${n} ⭐`).setStyle(ButtonStyle.Secondary)));
  const user = await client.users.fetch(t.userId).catch(() => null);
  await user?.send({
    embeds: [new EmbedBuilder().setColor(0xfee75c).setTitle('Wie war dein Support?')
      .setDescription(`Dein Ticket auf **${i.guild.name}** wurde geschlossen.\nBitte bewerte den Support von 1 bis 5 Sternen.`)],
    components: [row],
  }).catch(() => { delete pending()[key]; save(); }); // DMs aus -> keine Bewertung möglich
}

async function closeTicket(i, t, client) {
  const c = cfg(i.guildId);
  if (!isStaff(i, t) && i.user.id !== t.userId) return reply(i, '❌ Keine Berechtigung.');
  await i.reply('🔒 Ticket wird in 5 Sekunden geschlossen …');
  if (c.logChannel) {
    const log = await i.guild.channels.fetch(c.logChannel).catch(() => null);
    log?.send({ embeds: [new EmbedBuilder().setTitle('Ticket geschlossen').setColor(0xed4245).addFields(
      { name: 'Kanal', value: i.channel.name, inline: true },
      { name: 'Ersteller', value: `<@${t.userId}>`, inline: true },
      { name: 'Kategorie', value: t.category, inline: true },
      { name: 'Geclaimt von', value: t.claimedBy ? `<@${t.claimedBy}>` : '–', inline: true },
      { name: 'Priorität', value: PRIO[t.priority].label, inline: true },
      { name: 'Geschlossen von', value: `<@${i.user.id}>`, inline: true })] });
  }
  await askForRating(client, i, t);
  delete c.tickets[i.channelId]; save();
  setTimeout(() => i.channel.delete().catch(() => {}), 5000);
}

async function claim(i, t) {
  if (!isStaff(i, t)) return reply(i, '❌ Nur Staff kann Tickets claimen.');
  if (t.claimedBy) return reply(i, `❌ Bereits von <@${t.claimedBy}> übernommen.`);
  t.claimedBy = i.user.id; save();
  return i.reply({ embeds: [new EmbedBuilder().setColor(0x57f287).setDescription(`✅ ${i.user} hat dieses Ticket übernommen.`)] });
}

async function handle(i, client) {
  // ---------- Bewertung (kommt aus der DM, daher vor dem Guild-Check) ----------
  if (i.isButton() && i.customId.startsWith('rate:')) {
    const [, key, n] = i.customId.split(':');
    const p = pending()[key];
    if (!p) { await i.update({ content: 'Diese Bewertung wurde schon abgegeben.', embeds: [], components: [] }); return true; }
    const s = Number(n);
    const guild = await client.guilds.fetch(p.guildId).catch(() => null);
    const c = cfg(p.guildId);
    c.ratings.push({ staff: p.staff, user: p.userId, stars: s, category: p.category, ts: Date.now() });
    delete pending()[key]; save();
    await i.update({ content: `Danke für deine Bewertung: ${stars(s)}`, embeds: [], components: [] });
    const chId = c.ratingChannel || c.logChannel;
    const ch = chId && guild ? await guild.channels.fetch(chId).catch(() => null) : null;
    ch?.send({ embeds: [new EmbedBuilder().setTitle('⭐ Neue Bewertung').setColor(s >= 4 ? 0x57f287 : s === 3 ? 0xfee75c : 0xed4245)
      .addFields(
        { name: 'Bewertung', value: stars(s) },
        { name: 'Von', value: `<@${p.userId}>`, inline: true },
        { name: 'Betreuer', value: p.staff ? `<@${p.staff}>` : '–', inline: true },
        { name: 'Kategorie', value: p.category, inline: true })] });
    return true;
  }

  if (!i.guild) return false;
  const c = cfg(i.guildId);

  // ---------- Panel-Auswahl: Ticket erstellen ----------
  if (i.isStringSelectMenu() && i.customId === 'ticket_select') {
    const key = i.values[0];
    const cat = c.categories[key];
    if (!cat) { await reply(i, '❌ Kategorie existiert nicht mehr.'); return true; }
    const open = Object.values(c.tickets).filter(t => t.userId === i.user.id).length;
    if (open >= c.maxTickets) { await reply(i, `❌ Du hast bereits ${open} offene(s) Ticket(s) (Maximum: ${c.maxTickets}).`); return true; }

    const perms = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles];
    const overwrites = [
      { id: i.guild.id, deny: [PermissionFlagsBits.ViewChannel] },
      { id: i.user.id, allow: perms },
      { id: i.client.user.id, allow: [...perms, PermissionFlagsBits.ManageChannels] },
    ];
    if (cat.staffRole) overwrites.push({ id: cat.staffRole, allow: perms });

    const ch = await i.guild.channels.create({
      name: `${key}-${i.user.username}`.slice(0, 90),
      type: ChannelType.GuildText,
      parent: cat.parent || null,
      permissionOverwrites: overwrites,
    });
    c.tickets[ch.id] = { userId: i.user.id, category: key, claimedBy: null, priority: 'mittel' }; save();

    const text = fmt(cat.welcome || 'Hallo {user}, beschreibe dein Anliegen. Das Team meldet sich bald.')
      .replace(/{user}/g, `<@${i.user.id}>`).replace(/{kategorie}/g, cat.name);
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('t_claim').setLabel('Claim').setEmoji('🙋').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('t_close').setLabel('Schließen').setEmoji('🔒').setStyle(ButtonStyle.Danger));
    await ch.send({
      content: `<@${i.user.id}>${cat.staffRole ? ` <@&${cat.staffRole}>` : ''}`,
      embeds: [new EmbedBuilder().setTitle(`${cat.emoji || '🎫'} ${cat.name}`).setDescription(text).setColor(c.panel.color)],
      components: [row],
    });
    await reply(i, `✅ Ticket erstellt: ${ch}`);
    return true;
  }

  // ---------- Buttons im Ticket ----------
  if (i.isButton() && (i.customId === 't_claim' || i.customId === 't_close')) {
    const t = c.tickets[i.channelId];
    if (!t) { await reply(i, '❌ Das ist kein Ticket.'); return true; }
    await (i.customId === 't_claim' ? claim(i, t) : closeTicket(i, t, client));
    return true;
  }

  if (!i.isChatInputCommand()) return false;
  const n = i.commandName;
  const ticketCmds = ['claim', 'schliessen', 'prioritaet', 'staff-rufen', 'ersteller-benachrichtigen', 'user-hinzufuegen'];
  const adminCmds = ['panel-config', 'panel-senden', 'kategorie-setzen', 'kategorie-entfernen', 'kategorie-liste', 'ticket-config', 'bewertungen'];
  if (!ticketCmds.includes(n) && !adminCmds.includes(n)) return false;

  // ---------- Konfiguration ----------
  if (n === 'panel-config') {
    const o = i.options;
    if (o.getString('titel')) c.panel.title = o.getString('titel');
    if (o.getString('beschreibung')) c.panel.description = fmt(o.getString('beschreibung'));
    if (o.getString('farbe')) {
      if (!/^#[0-9a-f]{6}$/i.test(o.getString('farbe'))) { await reply(i, '❌ Ungültige Farbe, nutze z.B. #ff0000'); return true; }
      c.panel.color = o.getString('farbe');
    }
    save(); await reply(i, '✅ Panel aktualisiert. Sende es mit `/panel-senden` neu.'); return true;
  }
  if (n === 'kategorie-setzen') {
    const name = i.options.getString('name');
    const key = name.toLowerCase().replace(/[^a-z0-9äöüß]+/g, '-').slice(0, 30);
    const old = c.categories[key] || {};
    if (!old.name && Object.keys(c.categories).length >= 25) { await reply(i, '❌ Maximal 25 Kategorien.'); return true; }
    c.categories[key] = {
      name,
      emoji: i.options.getString('emoji') ?? old.emoji ?? null,
      description: i.options.getString('beschreibung') ?? old.description ?? null,
      staffRole: i.options.getRole('staff-rolle')?.id ?? old.staffRole ?? null,
      parent: i.options.getChannel('discord-kategorie')?.id ?? old.parent ?? null,
      welcome: i.options.getString('willkommen') ?? old.welcome ?? null,
    };
    save(); await reply(i, `✅ Kategorie **${name}** gespeichert. Panel neu senden, damit sie erscheint.`); return true;
  }
  if (n === 'kategorie-entfernen') {
    const key = Object.keys(c.categories).find(k => c.categories[k].name.toLowerCase() === i.options.getString('name').toLowerCase());
    if (!key) { await reply(i, '❌ Nicht gefunden.'); return true; }
    delete c.categories[key]; save(); await reply(i, '🗑️ Entfernt.'); return true;
  }
  if (n === 'kategorie-liste') {
    const list = Object.values(c.categories).map(k =>
      `${k.emoji || '🎫'} **${k.name}** – Staff: ${k.staffRole ? `<@&${k.staffRole}>` : '–'} – Kategorie: ${k.parent ? `<#${k.parent}>` : '–'}`).join('\n');
    await reply(i, list || 'Keine Kategorien. Erstelle eine mit `/kategorie-setzen`.'); return true;
  }
  if (n === 'ticket-config') {
    const o = i.options;
    if (o.getChannel('log-kanal')) c.logChannel = o.getChannel('log-kanal').id;
    if (o.getChannel('bewertungs-kanal')) c.ratingChannel = o.getChannel('bewertungs-kanal').id;
    if (o.getBoolean('bewertung') !== null) c.ratingEnabled = o.getBoolean('bewertung');
    if (o.getInteger('max-tickets')) c.maxTickets = o.getInteger('max-tickets');
    save(); await reply(i, '✅ Gespeichert.'); return true;
  }
  if (n === 'bewertungen') {
    const staff = i.options.getUser('staff');
    const list = c.ratings.filter(r => !staff || r.staff === staff.id);
    if (!list.length) { await reply(i, 'Noch keine Bewertungen.'); return true; }
    const avg = (arr) => (arr.reduce((a, r) => a + r.stars, 0) / arr.length).toFixed(2);
    let text = `**Gesamt:** ⭐ ${avg(list)} (${list.length} Bewertungen)`;
    if (!staff) {
      const by = {};
      list.forEach(r => r.staff && (by[r.staff] ??= []).push(r));
      const top = Object.entries(by).sort((a, b) => avg(b[1]) - avg(a[1])).slice(0, 10)
        .map(([id, arr]) => `<@${id}>: ⭐ ${avg(arr)} (${arr.length})`).join('\n');
      if (top) text += `\n\n**Team-Ranking:**\n${top}`;
    }
    await i.reply({ embeds: [new EmbedBuilder().setTitle('Bewertungen').setDescription(text).setColor(0xfee75c)], flags: MessageFlags.Ephemeral });
    return true;
  }
  if (n === 'panel-senden') {
    const cats = Object.entries(c.categories);
    if (!cats.length) { await reply(i, '❌ Erstelle zuerst Kategorien mit `/kategorie-setzen`.'); return true; }
    const menu = new StringSelectMenuBuilder().setCustomId('ticket_select').setPlaceholder('Kategorie auswählen …')
      .addOptions(cats.map(([k, v]) => {
        const opt = new StringSelectMenuOptionBuilder().setLabel(v.name).setValue(k);
        if (v.description) opt.setDescription(v.description.slice(0, 100));
        if (v.emoji) opt.setEmoji(v.emoji);
        return opt;
      }));
    const ch = i.options.getChannel('kanal');
    await ch.send({
      embeds: [new EmbedBuilder().setTitle(c.panel.title).setDescription(c.panel.description).setColor(c.panel.color)],
      components: [new ActionRowBuilder().addComponents(menu)],
    });
    await reply(i, `✅ Panel gesendet in ${ch}`); return true;
  }

  // ---------- Ticket-Befehle ----------
  const t = c.tickets[i.channelId];
  if (!t) { await reply(i, '❌ Dieser Befehl geht nur in einem Ticket.'); return true; }

  if (n === 'claim') { await claim(i, t); return true; }
  if (n === 'schliessen') { await closeTicket(i, t, client); return true; }
  if (!isStaff(i, t)) { await reply(i, '❌ Nur Staff.'); return true; }

  if (n === 'prioritaet') {
    t.priority = i.options.getString('stufe'); save();
    const p = PRIO[t.priority];
    await i.channel.setName(`${t.priority}-${i.channel.name.replace(/^(niedrig|mittel|hoch|dringend)-/, '')}`.slice(0, 90)).catch(() => {});
    await i.reply({ embeds: [new EmbedBuilder().setColor(p.color).setDescription(`Priorität: **${p.label}** (von ${i.user})`)] });
    return true;
  }
  if (n === 'staff-rufen') {
    const role = c.categories[t.category]?.staffRole;
    await i.reply(role ? `🔔 <@&${role}>, Hilfe benötigt!` : '❌ Keine Staff-Rolle für diese Kategorie gesetzt.');
    return true;
  }
  if (n === 'ersteller-benachrichtigen') {
    await i.reply(`🔔 <@${t.userId}> ${i.options.getString('nachricht') || 'Bitte schau in dein Ticket.'}`);
    return true;
  }
  if (n === 'user-hinzufuegen') {
    const u = i.options.getUser('user');
    await i.channel.permissionOverwrites.edit(u.id, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true });
    await i.reply(`✅ ${u} wurde hinzugefügt.`);
    return true;
  }
  return false;
}

module.exports = { commands, handle };
