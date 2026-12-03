// Modul: Tickets + Bewertungssystem
const {
  EmbedBuilder,
  ActionRowBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ChannelType,
  PermissionFlagsBits,
  SlashCommandBuilder,
  MessageFlags,
} = require('discord.js');
const { save, cfg, pending } = require('../utils/db');

const PRIO = {
  niedrig: { label: '🟢 Niedrig', color: 0x57f287 },
  mittel: { label: '🟡 Mittel', color: 0xfee75c },
  hoch: { label: '🟠 Hoch', color: 0xe67e22 },
  dringend: { label: '🔴 Dringend', color: 0xed4245 },
};
const admin = PermissionFlagsBits.ManageGuild;

const kategorieCmd = new SlashCommandBuilder()
  .setName('kategorie-setzen')
  .setDescription('Ticket-Kategorie erstellen/überschreiben')
  .addStringOption(o => o.setName('name').setDescription('Name').setRequired(true))
  .addStringOption(o => o.setName('emoji').setDescription('Emoji (auch Custom-Emoji)'))
  .addStringOption(o => o.setName('beschreibung').setDescription('Kurzbeschreibung im Auswahlmenü'))
  .addRoleOption(o => o.setName('staff-rolle-1').setDescription('1. Staff-Rolle für diese Kategorie'))
  .addRoleOption(o => o.setName('staff-rolle-2').setDescription('2. Staff-Rolle (optional)'))
  .addRoleOption(o => o.setName('staff-rolle-3').setDescription('3. Staff-Rolle (optional)'))
  .addRoleOption(o => o.setName('staff-rolle-4').setDescription('4. Staff-Rolle (optional)'))
  .addRoleOption(o => o.setName('staff-rolle-5').setDescription('5. Staff-Rolle (optional)'))
  .addIntegerOption(o => o.setName('kapazitaet').setDescription('Optionales Limit für Auslastung (z.B. 10)').setMinValue(1).setMaxValue(500))
  .addChannelOption(o => o.setName('discord-kategorie').setDescription('Discord-Kategorie für diese Tickets').addChannelTypes(ChannelType.GuildCategory))
  .addStringOption(o => o.setName('willkommen').setDescription('Nachricht im Ticket. {user} {kategorie} \\n = Zeilenumbruch'))
  .setDefaultMemberPermissions(admin);

const commands = [
  new SlashCommandBuilder().setName('panel-config').setDescription('Panel-Aussehen ändern')
    .addStringOption(o => o.setName('titel').setDescription('Titel'))
    .addStringOption(o => o.setName('beschreibung').setDescription('Beschreibung (\\n = Zeilenumbruch)'))
    .addStringOption(o => o.setName('farbe').setDescription('Hex-Farbe z.B. #ff0000'))
    .setDefaultMemberPermissions(admin),
  new SlashCommandBuilder().setName('panel-senden').setDescription('Ticket-Panel in einen Kanal senden')
    .addChannelOption(o => o.setName('kanal').setDescription('Zielkanal').addChannelTypes(ChannelType.GuildText).setRequired(true))
    .setDefaultMemberPermissions(admin),
  kategorieCmd,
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
  // Im Ticket (zusätzlich zu den Buttons/Menüs)
  new SlashCommandBuilder().setName('claim').setDescription('Ticket übernehmen'),
  new SlashCommandBuilder().setName('prioritaet').setDescription('Priorität setzen')
    .addStringOption(o => o.setName('stufe').setDescription('Stufe').setRequired(true)
      .addChoices(...Object.entries(PRIO).map(([k, v]) => ({ name: v.label, value: k })))),
  new SlashCommandBuilder().setName('staff-rufen').setDescription('Staff-Rollen dieses Tickets pingen'),
  new SlashCommandBuilder().setName('ersteller-benachrichtigen').setDescription('Ticket-Ersteller pingen')
    .addStringOption(o => o.setName('nachricht').setDescription('Optionale Nachricht')),
  new SlashCommandBuilder().setName('user-hinzufuegen').setDescription('User zum Ticket hinzufügen')
    .addUserOption(o => o.setName('user').setDescription('User').setRequired(true)),
  new SlashCommandBuilder().setName('schliessen').setDescription('Ticket schließen'),
].map(c => c.toJSON());

const reply = (i, content, extra = {}) => i.reply({ content, flags: MessageFlags.Ephemeral, ...extra });
const fmt = (s) => s.replace(/\\n/g, '\n');
const stars = (n) => '⭐'.repeat(n) + '▫️'.repeat(5 - n);

const getStaffRoles = (cat) => {
  if (!cat) return [];
  if (Array.isArray(cat.staffRoles)) return [...new Set(cat.staffRoles.filter(Boolean))];
  if (cat.staffRole) return [cat.staffRole];
  return [];
};

const formatStaffMentions = (roles) => roles.map(id => `<@&${id}>`).join(' ');

const isStaff = (i, t) => {
  const cat = cfg(i.guildId).categories[t.category];
  const roles = getStaffRoles(cat);
  return i.memberPermissions.has(admin) || roles.some(id => i.member.roles.cache.has(id));
};

// ---------- Panel & Auslastung ----------
function getOpenCountByCategory(c) {
  const counts = {};
  for (const t of Object.values(c.tickets || {})) {
    counts[t.category] = (counts[t.category] || 0) + 1;
  }
  return counts;
}

function formatLoadLine(catKey, cat, openCount) {
  const prefix = cat.emoji ? `${cat.emoji} ` : '• ';
  if (cat.capacity && cat.capacity > 0) {
    const pct = Math.min(100, Math.round((openCount / cat.capacity) * 100));
    const status = pct >= 85 ? '🔴 Hoch' : pct >= 50 ? '🟡 Mittel' : '🟢 Verfügbar';
    return `${prefix}**${cat.name}:** ${status} \`${openCount}/${cat.capacity}\` (**${pct}%**)`;
  }
  const status = openCount >= 8 ? '🔴 Hoch' : openCount >= 4 ? '🟡 Mittel' : '🟢 Verfügbar';
  return `${prefix}**${cat.name}:** ${status} (**${openCount}** offen)`;
}

function buildPanelPayload(c) {
  const cats = Object.entries(c.categories || {});
  const counts = getOpenCountByCategory(c);

  const loadLines = cats.map(([k, v]) => formatLoadLine(k, v, counts[k] || 0)).join('\n');
  const baseDesc = c.panel?.description || 'Wähle unten eine Kategorie aus, um ein Ticket zu eröffnen.';
  const description = loadLines
    ? `${baseDesc}\n\n### 📊 Ticket-Auslastung\n${loadLines}`
    : baseDesc;

  const menu = new StringSelectMenuBuilder()
    .setCustomId('ticket_select')
    .setPlaceholder('Kategorie auswählen …')
    .addOptions(
      cats.map(([k, v]) => {
        const opt = new StringSelectMenuOptionBuilder().setLabel(v.name).setValue(k);
        if (v.description) opt.setDescription(v.description.slice(0, 100));
        if (v.emoji) opt.setEmoji(v.emoji);
        return opt;
      })
    );

  return {
    embeds: [
      new EmbedBuilder()
        .setTitle(c.panel?.title || '🎫 Support-Tickets')
        .setDescription(description)
        .setColor(c.panel?.color || '#6861e0'),
    ],
    components: [new ActionRowBuilder().addComponents(menu)],
  };
}

async function refreshPanel(guild, c) {
  if (!c.panelMessage?.channelId || !c.panelMessage?.messageId || !Object.keys(c.categories || {}).length) return;
  const ch = await guild.channels.fetch(c.panelMessage.channelId).catch(() => null);
  if (!ch?.messages) return;
  const msg = await ch.messages.fetch(c.panelMessage.messageId).catch(() => null);
  if (!msg) return;
  await msg.edit(buildPanelPayload(c)).catch(() => {});
}

// ---------- Bewertung anfragen (per DM) ----------
async function askForRating(client, i, t) {
  const c = cfg(i.guildId);
  if (c.ratingEnabled === false) return;
  const key = i.channelId;
  pending()[key] = { guildId: i.guildId, userId: t.userId, staff: t.claimedBy, category: t.category };
  save();
  const row = new ActionRowBuilder().addComponents(
    [1, 2, 3, 4, 5].map(n =>
      new ButtonBuilder().setCustomId(`rate:${key}:${n}`).setLabel(`${n} ⭐`).setStyle(ButtonStyle.Secondary)
    )
  );
  const user = await client.users.fetch(t.userId).catch(() => null);
  await user?.send({
    embeds: [new EmbedBuilder().setColor(0xfee75c).setTitle('Wie war dein Support?')
      .setDescription(`Dein Ticket auf **${i.guild.name}** wurde geschlossen.\nBitte bewerte den Support von 1 bis 5 Sternen.`)],
    components: [row],
  }).catch(() => { delete pending()[key]; save(); });
}

// ---------- Aktionen im Ticket ----------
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
      { name: 'Priorität', value: PRIO[t.priority]?.label || '🟡 Mittel', inline: true },
      { name: 'Geschlossen von', value: `<@${i.user.id}>`, inline: true }
    )] });
  }
  await askForRating(client, i, t);
  delete c.tickets[i.channelId]; save();
  await refreshPanel(i.guild, c);
  setTimeout(() => i.channel.delete().catch(() => {}), 5000);
}

async function claim(i, t) {
  if (!isStaff(i, t)) return reply(i, '❌ Nur Staff kann Tickets claimen.');
  if (t.claimedBy) return reply(i, `❌ Bereits von <@${t.claimedBy}> übernommen.`);
  t.claimedBy = i.user.id; save();
  return i.reply({ embeds: [new EmbedBuilder().setColor(0x57f287).setDescription(`✅ ${i.user} hat dieses Ticket übernommen.`)] });
}

async function setPriority(i, t, stufe) {
  if (!PRIO[stufe]) return reply(i, '❌ Ungültige Priorität.');
  t.priority = stufe; save();
  const p = PRIO[stufe];
  await i.channel.setName(`${stufe}-${i.channel.name.replace(/^(niedrig|mittel|hoch|dringend)-/, '')}`.slice(0, 90)).catch(() => {});
  return i.reply({ embeds: [new EmbedBuilder().setColor(p.color).setDescription(`Priorität: **${p.label}** (von ${i.user})`)] });
}

async function pingStaff(i, t, c) {
  const roles = getStaffRoles(c.categories[t.category]);
  if (!roles.length) return reply(i, '❌ Keine Staff-Rollen für diese Kategorie gesetzt.');
  return i.reply(`🔔 ${formatStaffMentions(roles)}, Hilfe benötigt!`);
}

async function notifyCreator(i, t, msg) {
  return i.reply(`🔔 <@${t.userId}> ${msg || 'Bitte schau in dein Ticket.'}`);
}

async function addUserToTicket(i, userId) {
  const member = await i.guild.members.fetch(userId).catch(() => null);
  if (!member) return reply(i, '❌ User nicht auf diesem Server gefunden.');
  await i.channel.permissionOverwrites.edit(member.id, {
    ViewChannel: true,
    SendMessages: true,
    ReadMessageHistory: true,
    AttachFiles: true,
  });
  return i.reply(`✅ ${member} wurde zum Ticket hinzugefügt.`);
}

function buildTicketComponents() {
  const prioMenu = new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId('t_prio')
      .setPlaceholder('Priorität / Dringlichkeit einstellen …')
      .addOptions(
        Object.entries(PRIO).map(([k, v]) =>
          new StringSelectMenuOptionBuilder().setLabel(v.label).setValue(k)
        )
      )
  );

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('t_claim').setLabel('Übernehmen').setEmoji('🙋').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('t_ping_staff').setLabel('Staff rufen').setEmoji('🔔').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('t_notify_user').setLabel('Ersteller pingen').setEmoji('📣').setStyle(ButtonStyle.Secondary),
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('t_add_user').setLabel('Person hinzufügen').setEmoji('➕').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('t_close').setLabel('Schließen').setEmoji('🔒').setStyle(ButtonStyle.Danger),
  );

  return [prioMenu, row1, row2];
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
        { name: 'Kategorie', value: p.category, inline: true }
      )] });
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

    const staffRoles = getStaffRoles(cat);
    const perms = [
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.ReadMessageHistory,
      PermissionFlagsBits.AttachFiles,
    ];
    const overwrites = [
      { id: i.guild.id, deny: [PermissionFlagsBits.ViewChannel] },
      { id: i.user.id, allow: perms },
      { id: i.client.user.id, allow: [...perms, PermissionFlagsBits.ManageChannels] },
      ...staffRoles.map(roleId => ({ id: roleId, allow: perms })),
    ];

    const ch = await i.guild.channels.create({
      name: `${key}-${i.user.username}`.slice(0, 90),
      type: ChannelType.GuildText,
      parent: cat.parent || null,
      permissionOverwrites: overwrites,
    });
    c.tickets[ch.id] = { userId: i.user.id, category: key, claimedBy: null, priority: 'mittel' }; save();
    await refreshPanel(i.guild, c);

    const text = fmt(cat.welcome || 'Hallo {user}, beschreibe dein Anliegen. Das Team meldet sich bald.')
      .replace(/{user}/g, `<@${i.user.id}>`)
      .replace(/{kategorie}/g, cat.name);

    const mentions = [`<@${i.user.id}>`, formatStaffMentions(staffRoles)].filter(Boolean).join(' ');
    await ch.send({
      content: mentions,
      embeds: [new EmbedBuilder().setTitle(`${cat.emoji || '🎫'} ${cat.name}`).setDescription(text).setColor(c.panel.color)],
      components: buildTicketComponents(),
    });
    await reply(i, `✅ Ticket erstellt: ${ch}`);
    return true;
  }

  // ---------- Select-Menü im Ticket (Priorität) ----------
  if (i.isStringSelectMenu() && i.customId === 't_prio') {
    const t = c.tickets[i.channelId];
    if (!t) { await reply(i, '❌ Das ist kein Ticket.'); return true; }
    if (!isStaff(i, t)) { await reply(i, '❌ Nur Staff.'); return true; }
    await setPriority(i, t, i.values[0]);
    return true;
  }

  // ---------- Buttons im Ticket ----------
  if (i.isButton() && i.customId.startsWith('t_')) {
    const t = c.tickets[i.channelId];
    if (!t) { await reply(i, '❌ Das ist kein Ticket.'); return true; }

    if (i.customId === 't_claim') { await claim(i, t); return true; }
    if (i.customId === 't_close') { await closeTicket(i, t, client); return true; }
    if (!isStaff(i, t)) { await reply(i, '❌ Nur Staff.'); return true; }

    if (i.customId === 't_ping_staff') {
      await pingStaff(i, t, c);
      return true;
    }
    if (i.customId === 't_notify_user') {
      const modal = new ModalBuilder().setCustomId('m_notify_user').setTitle('Ersteller benachrichtigen');
      const input = new TextInputBuilder()
        .setCustomId('msg')
        .setLabel('Nachricht (leer = Standard-Ping)')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(false);
      modal.addComponents(new ActionRowBuilder().addComponents(input));
      await i.showModal(modal);
      return true;
    }
    if (i.customId === 't_add_user') {
      const modal = new ModalBuilder().setCustomId('m_add_user').setTitle('Person zum Ticket hinzufügen');
      const input = new TextInputBuilder()
        .setCustomId('user_id')
        .setLabel('User-ID oder @Erwähnung')
        .setStyle(TextInputStyle.Short)
        .setRequired(true);
      modal.addComponents(new ActionRowBuilder().addComponents(input));
      await i.showModal(modal);
      return true;
    }
  }

  // ---------- Modals im Ticket ----------
  if (i.isModalSubmit() && i.customId.startsWith('m_')) {
    const t = c.tickets[i.channelId];
    if (!t) { await reply(i, '❌ Das ist kein Ticket.'); return true; }
    if (!isStaff(i, t)) { await reply(i, '❌ Nur Staff.'); return true; }

    if (i.customId === 'm_notify_user') {
      const msg = i.fields.getTextInputValue('msg')?.trim();
      await notifyCreator(i, t, msg);
      return true;
    }
    if (i.customId === 'm_add_user') {
      const raw = i.fields.getTextInputValue('user_id').trim();
      const userId = raw.replace(/[<@!>]/g, '');
      await addUserToTicket(i, userId);
      return true;
    }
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
    save();
    await refreshPanel(i.guild, c);
    await reply(i, '✅ Panel aktualisiert.'); return true;
  }
  if (n === 'kategorie-setzen') {
    const name = i.options.getString('name');
    const key = name.toLowerCase().replace(/[^a-z0-9äöüß]+/g, '-').slice(0, 30);
    const old = c.categories[key] || {};
    if (!old.name && Object.keys(c.categories).length >= 25) { await reply(i, '❌ Maximal 25 Kategorien.'); return true; }

    const pickedRoles = [1, 2, 3, 4, 5]
      .map(idx => i.options.getRole(`staff-rolle-${idx}`)?.id)
      .filter(Boolean);
    const staffRoles = pickedRoles.length ? [...new Set(pickedRoles)] : getStaffRoles(old);
    const capacity = i.options.getInteger('kapazitaet') ?? old.capacity ?? null;

    c.categories[key] = {
      name,
      emoji: i.options.getString('emoji') ?? old.emoji ?? null,
      description: i.options.getString('beschreibung') ?? old.description ?? null,
      staffRoles,
      capacity,
      parent: i.options.getChannel('discord-kategorie')?.id ?? old.parent ?? null,
      welcome: i.options.getString('willkommen') ?? old.welcome ?? null,
    };
    delete c.categories[key].staffRole;
    save();
    await refreshPanel(i.guild, c);
    await reply(i, `✅ Kategorie **${name}** gespeichert.`); return true;
  }
  if (n === 'kategorie-entfernen') {
    const key = Object.keys(c.categories).find(k => c.categories[k].name.toLowerCase() === i.options.getString('name').toLowerCase());
    if (!key) { await reply(i, '❌ Nicht gefunden.'); return true; }
    delete c.categories[key]; save();
    await refreshPanel(i.guild, c);
    await reply(i, '🗑️ Entfernt.'); return true;
  }
  if (n === 'kategorie-liste') {
    const counts = getOpenCountByCategory(c);
    const list = Object.entries(c.categories).map(([k, v]) => {
      const roles = getStaffRoles(v);
      const load = v.capacity ? `${counts[k] || 0}/${v.capacity}` : `${counts[k] || 0} offen`;
      return `${v.emoji || '🎫'} **${v.name}** (${load}) – Staff: ${roles.length ? formatStaffMentions(roles) : '–'} – Kategorie: ${v.parent ? `<#${v.parent}>` : '–'}`;
    }).join('\n');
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
    if (!Object.keys(c.categories || {}).length) { await reply(i, '❌ Erstelle zuerst Kategorien mit `/kategorie-setzen`.'); return true; }
    const ch = i.options.getChannel('kanal');
    const msg = await ch.send(buildPanelPayload(c));
    c.panelMessage = { channelId: ch.id, messageId: msg.id };
    save();
    await reply(i, `✅ Panel gesendet in ${ch}`); return true;
  }

  // ---------- Ticket-Befehle ----------
  const t = c.tickets[i.channelId];
  if (!t) { await reply(i, '❌ Dieser Befehl geht nur in einem Ticket.'); return true; }

  if (n === 'claim') { await claim(i, t); return true; }
  if (n === 'schliessen') { await closeTicket(i, t, client); return true; }
  if (!isStaff(i, t)) { await reply(i, '❌ Nur Staff.'); return true; }

  if (n === 'prioritaet') { await setPriority(i, t, i.options.getString('stufe')); return true; }
  if (n === 'staff-rufen') { await pingStaff(i, t, c); return true; }
  if (n === 'ersteller-benachrichtigen') { await notifyCreator(i, t, i.options.getString('nachricht')); return true; }
  if (n === 'user-hinzufuegen') { await addUserToTicket(i, i.options.getUser('user').id); return true; }
  return false;
}

module.exports = { commands, handle };
