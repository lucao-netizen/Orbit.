// Modul: Bewerbungssystem mit bis zu 15 Fragen, Kategorie-Entfernung, Auto-Panel-Update & Auto-Status-Meldung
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
const { save, cfg } = require('../utils/db');

const admin = PermissionFlagsBits.ManageGuild;
const reply = (i, content, extra = {}) => i.reply({ content, flags: MessageFlags.Ephemeral, ...extra });

const appKatCmd = new SlashCommandBuilder()
  .setName('bewerbung-kategorie')
  .setDescription('Bewerbungskategorie erstellen oder bearbeiten (bis zu 15 Fragen)')
  .addStringOption(o => o.setName('name').setDescription('Name z.B. Entwickler').setRequired(true))
  .addStringOption(o => o.setName('emoji').setDescription('Emoji'))
  .addStringOption(o => o.setName('beschreibung').setDescription('Kurzbeschreibung im Menü'))
  .addChannelOption(o =>
    o.setName('kanal')
      .setDescription('Eingangskanal (Team-Zone) für neue Bewerbungen')
      .addChannelTypes(ChannelType.GuildText)
  )
  .addChannelOption(o =>
    o.setName('angenommen-kanal')
      .setDescription('Kanal für angenommene Bewerbungen (leer = bleibt da)')
      .addChannelTypes(ChannelType.GuildText)
  )
  .addChannelOption(o =>
    o.setName('abgelehnt-kanal')
      .setDescription('Kanal für abgelehnte Bewerbungen (leer = bleibt da)')
      .addChannelTypes(ChannelType.GuildText)
  )
  .addStringOption(o =>
    o.setName('status')
      .setDescription('Bewerbungsstatus dieser Kategorie')
      .addChoices(
        { name: '🟢 Offen', value: 'open' },
        { name: '🔴 Geschlossen', value: 'closed' }
      )
  )
  .addStringOption(o =>
    o.setName('geschlossen-text')
      .setDescription('Text, wenn jemand diese Kategorie trotz Schließung auswählt')
  )
  .addStringOption(o =>
    o.setName('fragen')
      .setDescription('Bis zu 15 Fragen, getrennt durch | (z.B. Warum wir? | Deine Erfahrung? | Alter?)')
  )
  .setDefaultMemberPermissions(admin);

const commands = [
  appKatCmd,
  new SlashCommandBuilder()
    .setName('bewerbung-entfernen')
    .setDescription('Einzelne Bewerbungskategorie löschen')
    .addStringOption(o =>
      o.setName('kategorie')
        .setDescription('Name der zu löschenden Kategorie')
        .setRequired(true)
    )
    .setDefaultMemberPermissions(admin),
  new SlashCommandBuilder()
    .setName('bewerbung-config')
    .setDescription('Kanal für automatische Status-Nachrichten (Offen/Geschlossen) festlegen')
    .addChannelOption(o =>
      o.setName('status-kanal')
        .setDescription('Kanal für automatische Meldungen bei Statusänderung')
        .addChannelTypes(ChannelType.GuildText)
        .setRequired(true)
    )
    .setDefaultMemberPermissions(admin),
  new SlashCommandBuilder()
    .setName('bewerbung-status')
    .setDescription('Status einer Bewerbungskategorie ändern (aktualisiert Panel & sendet Info)')
    .addStringOption(o => o.setName('kategorie').setDescription('Name der Kategorie').setRequired(true))
    .addStringOption(o =>
      o.setName('status')
        .setDescription('Neuer Status')
        .setRequired(true)
        .addChoices(
          { name: '🟢 Offen', value: 'open' },
          { name: '🔴 Geschlossen', value: 'closed' }
        )
    )
    .addStringOption(o =>
      o.setName('grund')
        .setDescription('Optionale Nachricht / Begründung zur Statusänderung')
    )
    .setDefaultMemberPermissions(admin),
  new SlashCommandBuilder()
    .setName('bewerbung-liste')
    .setDescription('Zeigt alle Bewerbungskategorien, Status, Kanäle und Fragenanzahl')
    .setDefaultMemberPermissions(admin),
  new SlashCommandBuilder()
    .setName('bewerbung-panel')
    .setDescription('Sendet das Bewerbungs-Auswahlpanel in einen Kanal')
    .addChannelOption(o =>
      o.setName('kanal')
        .setDescription('Zielkanal')
        .addChannelTypes(ChannelType.GuildText)
        .setRequired(true)
    )
    .addStringOption(o => o.setName('titel').setDescription('Optionaler Panel-Titel'))
    .addStringOption(o => o.setName('beschreibung').setDescription('Optionale Panel-Beschreibung'))
    .setDefaultMemberPermissions(admin),
].map(c => c.toJSON());

function getAppCfg(c) {
  c.applications ??= {
    categories: {},
    statusChannelId: null,
    panelMessage: null,
    panel: {
      title: '📋 Bewerbungen',
      description: 'Wähle unten den Bereich aus, für den du dich bewerben möchtest.',
    },
  };
  c.applications.categories ??= {};
  c.applications.panel ??= {
    title: '📋 Bewerbungen',
    description: 'Wähle unten den Bereich aus, für den du dich bewerben möchtest.',
  };
  return c.applications;
}

function buildAppPanelPayload(c, app) {
  const cats = Object.entries(app.categories || {});
  const statusLines = cats.map(([, v]) => {
    const isOpen = v.status !== 'closed';
    return `${v.emoji || '📋'} **${v.name}:** ${isOpen ? '🟢 Offen' : '🔴 Geschlossen'}`;
  });

  const baseDesc = app.panel.description || 'Wähle unten den Bereich aus, für den du dich bewerben möchtest.';
  const description = statusLines.length
    ? `${baseDesc}\n\n### 📌 Aktueller Status\n${statusLines.join('\n')}`
    : baseDesc;

  const menu = new StringSelectMenuBuilder()
    .setCustomId('app_select')
    .setPlaceholder('Bewerbungsbereich auswählen …')
    .addOptions(
      cats.map(([k, v]) => {
        const isOpen = v.status !== 'closed';
        const opt = new StringSelectMenuOptionBuilder()
          .setLabel(`${v.name} (${isOpen ? 'Offen' : 'Geschlossen'})`.slice(0, 100))
          .setValue(k);
        if (v.description) opt.setDescription(v.description.slice(0, 100));
        if (v.emoji) opt.setEmoji(v.emoji);
        return opt;
      })
    );

  return {
    embeds: [
      new EmbedBuilder()
        .setTitle(app.panel.title)
        .setDescription(description)
        .setColor(c.panel?.color || '#6861e0'),
    ],
    components: [new ActionRowBuilder().addComponents(menu)],
  };
}

async function refreshAppPanel(guild, c, app) {
  const pm = app.panelMessage;
  if (!pm?.channelId || !pm?.messageId) return;
  const ch = await guild.channels.fetch(pm.channelId).catch(() => null);
  if (!ch?.messages) return;
  const msg = await ch.messages.fetch(pm.messageId).catch(() => null);
  if (!msg) return;

  if (!Object.keys(app.categories || {}).length) {
    await msg.edit({
      embeds: [
        new EmbedBuilder()
          .setTitle(app.panel.title)
          .setDescription(app.panel.description || 'Aktuell sind keine Bewerbungskategorien verfügbar.')
          .setColor(c.panel?.color || '#6861e0'),
      ],
      components: [],
    }).catch(() => {});
    return;
  }

  await msg.edit(buildAppPanelPayload(c, app)).catch(() => {});
}

async function announceStatusChange(guild, c, app, cat, newStatus, reason = '') {
  const targetChannelId = app.statusChannelId || cat.channelId || c.logChannel;
  if (!targetChannelId) return;
  const ch = await guild.channels.fetch(targetChannelId).catch(() => null);
  if (!ch) return;

  const isOpen = newStatus === 'open';
  const embed = new EmbedBuilder()
    .setTitle(isOpen ? '🟢 Bewerbungsphase geöffnet' : '🔴 Bewerbungsphase geschlossen')
    .setColor(isOpen ? 0x57f287 : 0xed4245)
    .setDescription(
      isOpen
        ? `Die Bewerbungen für **${cat.emoji ? `${cat.emoji} ` : ''}${cat.name}** sind ab sofort **geöffnet**!`
        : `Die Bewerbungen für **${cat.emoji ? `${cat.emoji} ` : ''}${cat.name}** sind ab sofort **geschlossen**.${reason ? `\n\n**Hinweis:** ${reason}` : ''}`
    )
    .setTimestamp();

  await ch.send({ embeds: [embed] }).catch(() => {});
}

function parseQuestions(raw) {
  if (!raw) return null;
  const list = raw
    .split('|')
    .map(q => q.trim())
    .filter(Boolean)
    .slice(0, 15);
  return list.length ? list : null;
}

function buildPageModal(catKey, cat, pageIdx, draftAnswers = []) {
  const start = pageIdx * 5;
  const slice = cat.questions.slice(start, start + 5);
  const totalPages = Math.ceil(cat.questions.length / 5);

  const modal = new ModalBuilder()
    .setCustomId(`app_m:${catKey}:${pageIdx}`)
    .setTitle(`${cat.name} (${pageIdx + 1}/${totalPages})`.slice(0, 45));

  const rows = slice.map((qText, idx) => {
    const absIdx = start + idx;
    const input = new TextInputBuilder()
      .setCustomId(`q_${absIdx}`)
      .setLabel(`Frage ${absIdx + 1}: ${qText}`.slice(0, 45))
      .setPlaceholder(qText.slice(0, 100))
      .setStyle(TextInputStyle.Paragraph)
      .setRequired(true);
    if (draftAnswers[absIdx]) input.setValue(String(draftAnswers[absIdx]).slice(0, 1000));
    return new ActionRowBuilder().addComponents(input);
  });

  modal.addComponents(...rows);
  return modal;
}

async function submitApplication(i, c, catKey, cat, answers) {
  const targetChannelId = cat.channelId || c.logChannel;
  const ch = targetChannelId ? await i.guild.channels.fetch(targetChannelId).catch(() => null) : null;

  if (!ch) {
    await reply(i, '❌ Für diese Bewerbungskategorie ist kein Zielkanal gesetzt.');
    return;
  }

  const fields = cat.questions.map((qText, idx) => ({
    name: `${idx + 1}. ${qText}`.slice(0, 256),
    value: (answers[idx] && String(answers[idx]).trim()) ? String(answers[idx]).slice(0, 1024) : '–',
    inline: false,
  }));

  const appId = `${i.user.id}_${Date.now()}`;
  c.appSubmissions ??= {};
  c.appSubmissions[appId] = {
    userId: i.user.id,
    catKey,
    catName: cat.name,
    status: 'pending',
  };
  save();

  const embed = new EmbedBuilder()
    .setTitle(`📥 Neue Bewerbung: ${cat.emoji ? `${cat.emoji} ` : ''}${cat.name}`)
    .setColor(c.panel?.color || '#6861e0')
    .setAuthor({ name: i.user.tag, iconURL: i.user.displayAvatarURL() })
    .setDescription(`**Bewerber:** ${i.user} (\`${i.user.id}\`)`)
    .addFields(fields)
    .setTimestamp();

  const actionRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`app_dec:${appId}:accept`)
      .setLabel('Annehmen')
      .setEmoji('✅')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`app_dec:${appId}:reject`)
      .setLabel('Ablehnen')
      .setEmoji('❌')
      .setStyle(ButtonStyle.Danger)
  );

  await ch.send({ embeds: [embed], components: [actionRow] });
  await reply(i, `✅ Deine Bewerbung für **${cat.name}** wurde eingereicht!`);
}

async function handle(i, client) {
  if (!i.guild) return false;
  const c = cfg(i.guildId);
  const app = getAppCfg(c);
  c.appDrafts ??= {};
  c.appSubmissions ??= {};

  // ---------- Auswahl im Bewerbungs-Panel ----------
  if (i.isStringSelectMenu() && i.customId === 'app_select') {
    const catKey = i.values[0];
    const cat = app.categories[catKey];
    if (!cat) {
      await reply(i, '❌ Diese Bewerbungskategorie existiert nicht mehr.');
      return true;
    }

    if (cat.status === 'closed') {
      const msg =
        cat.closedMessage ||
        `Leider sind Bewerbungen für **${cat.name}** aktuell geschlossen. Schau später gerne noch einmal vorbei!`;
      await reply(i, `🔒 ${msg}`);
      return true;
    }

    if (!Array.isArray(cat.questions) || !cat.questions.length) {
      await reply(i, '❌ Für diese Kategorie sind noch keine Fragen hinterlegt.');
      return true;
    }

    const draftKey = `${i.user.id}:${catKey}`;
    c.appDrafts[draftKey] = { catKey, answers: [] };
    save();

    await i.showModal(buildPageModal(catKey, cat, 0, []));
    return true;
  }

  // ---------- Button für nächste Fragen-Seite (6-10 / 11-15) ----------
  if (i.isButton() && i.customId.startsWith('app_next:')) {
    const [, catKey, nextPageStr] = i.customId.split(':');
    const nextPage = Number(nextPageStr);
    const cat = app.categories[catKey];
    const draft = c.appDrafts[`${i.user.id}:${catKey}`];
    if (!cat || !draft) {
      await reply(i, '❌ Entwurf nicht gefunden. Bitte starte die Bewerbung neu.');
      return true;
    }
    await i.showModal(buildPageModal(catKey, cat, nextPage, draft.answers || []));
    return true;
  }

  // ---------- Annehmen / Ablehnen durch Team ----------
  if (i.isButton() && i.customId.startsWith('app_dec:')) {
    const [, appId, decision] = i.customId.split(':');
    const sub = c.appSubmissions[appId];
    if (!sub) {
      await reply(i, '❌ Diese Bewerbung wurde bereits bearbeitet.');
      return true;
    }
    if (!i.memberPermissions.has(admin)) {
      await reply(i, '❌ Nur Teammitglieder mit Server-Verwaltungsrechten können Bewerbungen entscheiden.');
      return true;
    }

    const modal = new ModalBuilder()
      .setCustomId(`app_dec_m:${appId}:${decision}`)
      .setTitle(decision === 'accept' ? 'Bewerbung annehmen' : 'Bewerbung ablehnen');

    const reasonInput = new TextInputBuilder()
      .setCustomId('reason')
      .setLabel('Rückmeldung / Begründung (optional)')
      .setStyle(TextInputStyle.Paragraph)
      .setRequired(false);

    modal.addComponents(new ActionRowBuilder().addComponents(reasonInput));
    await i.showModal(modal);
    return true;
  }

  // ---------- Modal-Auswertung der Fragen ----------
  if (i.isModalSubmit() && i.customId.startsWith('app_m:')) {
    const [, catKey, pageStr] = i.customId.split(':');
    const pageIdx = Number(pageStr);
    const cat = app.categories[catKey];
    const draftKey = `${i.user.id}:${catKey}`;
    const draft = c.appDrafts[draftKey];

    if (!cat || !draft) {
      await reply(i, '❌ Bewerbungssitzung abgelaufen. Bitte starte neu.');
      return true;
    }

    const answers = [...(draft.answers || [])];
    const start = pageIdx * 5;
    const slice = cat.questions.slice(start, start + 5);
    slice.forEach((_, idx) => {
      const absIdx = start + idx;
      answers[absIdx] = i.fields.getTextInputValue(`q_${absIdx}`).trim();
    });
    draft.answers = answers;
    save();

    const totalPages = Math.ceil(cat.questions.length / 5);
    if (pageIdx + 1 < totalPages) {
      const nextRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`app_next:${catKey}:${pageIdx + 1}`)
          .setLabel(`Weiter zu Teil ${pageIdx + 2}/${totalPages}`)
          .setEmoji('➡️')
          .setStyle(ButtonStyle.Primary)
      );
      await reply(
        i,
        `✅ Teil ${pageIdx + 1}/${totalPages} gespeichert. Klicke auf den Button, um die nächsten Fragen auszufüllen:`,
        { components: [nextRow] }
      );
      return true;
    }

    delete c.appDrafts[draftKey];
    save();
    await submitApplication(i, c, catKey, cat, answers);
    return true;
  }

  // ---------- Modal-Auswertung für Annehmen / Ablehnen ----------
  if (i.isModalSubmit() && i.customId.startsWith('app_dec_m:')) {
    const [, appId, decision] = i.customId.split(':');
    const sub = c.appSubmissions[appId];
    if (!sub) {
      await reply(i, '❌ Bewerbung nicht mehr gefunden.');
      return true;
    }

    const reason = i.fields.getTextInputValue('reason')?.trim() || '';
    const accepted = decision === 'accept';
    const cat = app.categories[sub.catKey] || {};
    sub.status = accepted ? 'accepted' : 'rejected';
    delete c.appSubmissions[appId];
    save();

    const updatedEmbed = EmbedBuilder.from(i.message.embeds[0])
      .setColor(accepted ? 0x57f287 : 0xed4245)
      .addFields({
        name: accepted ? '✅ Angenommen' : '❌ Abgelehnt',
        value: `Von ${i.user}${reason ? `\n**Grund:** ${reason}` : ''}`,
        inline: false,
      });

    const moveChannelId = accepted ? cat.acceptedChannelId : cat.rejectedChannelId;
    const moveChannel = moveChannelId
      ? await i.guild.channels.fetch(moveChannelId).catch(() => null)
      : null;

    if (moveChannel && moveChannel.id !== i.channelId) {
      await moveChannel.send({ embeds: [updatedEmbed] }).catch(() => {});
      await i.message.delete().catch(() => {});
    } else {
      await i.message.edit({ embeds: [updatedEmbed], components: [] }).catch(() => {});
    }

    const applicant = await client.users.fetch(sub.userId).catch(() => null);
    applicant?.send({
      embeds: [
        new EmbedBuilder()
          .setTitle(accepted ? '🎉 Bewerbung angenommen!' : '📋 Rückmeldung zu deiner Bewerbung')
          .setColor(accepted ? 0x57f287 : 0xed4245)
          .setDescription(
            `Deine Bewerbung als **${sub.catName}** auf **${i.guild.name}** wurde ${accepted ? '**angenommen**' : '**abgelehnt**'}.${reason ? `\n\n**Nachricht:** ${reason}` : ''}`
          ),
      ],
    }).catch(() => {});

    await reply(
      i,
      `✅ Bewerbung als **${accepted ? 'angenommen' : 'abgelehnt'}** markiert${moveChannel && moveChannel.id !== i.channelId ? ` und in ${moveChannel} verschoben` : ''}.`
    );
    return true;
  }

  if (!i.isChatInputCommand()) return false;

  if (i.commandName === 'bewerbung-entfernen') {
    const rawName = i.options.getString('kategorie').trim().toLowerCase();
    const entry = Object.entries(app.categories).find(
      ([k, v]) => k.toLowerCase() === rawName || v.name.toLowerCase() === rawName
    );
    if (!entry) {
      await reply(i, '❌ Bewerbungskategorie nicht gefunden.');
      return true;
    }

    const [catKey, cat] = entry;
    delete app.categories[catKey];
    save();
    await refreshAppPanel(i.guild, c, app);

    await reply(i, `🗑️ Bewerbungskategorie **${cat.name}** wurde entfernt und das Panel aktualisiert.`);
    return true;
  }

  if (i.commandName === 'bewerbung-config') {
    const ch = i.options.getChannel('status-kanal');
    app.statusChannelId = ch.id;
    save();
    await reply(i, `✅ Automatische Status-Nachrichten gehen ab sofort in ${ch}.`);
    return true;
  }

  if (i.commandName === 'bewerbung-kategorie') {
    const name = i.options.getString('name');
    const key = name.toLowerCase().replace(/[^a-z0-9äöüß]+/g, '-').slice(0, 30);
    const old = app.categories[key] || {};
    const prevStatus = old.status || 'open';

    const parsedQ = parseQuestions(i.options.getString('fragen'));
    const questions = parsedQ || old.questions || [
      'Warum möchtest du dich in diesem Bereich bewerben?',
      'Welche Erfahrungen bringst du mit?',
      'Wie viel Zeit hast du pro Woche?',
    ];

    const newStatus = i.options.getString('status') ?? prevStatus;
    const closedText =
      i.options.getString('geschlossen-text') ??
      old.closedMessage ??
      `Leider sind Bewerbungen für **${name}** aktuell geschlossen.`;

    app.categories[key] = {
      name,
      emoji: i.options.getString('emoji') ?? old.emoji ?? '📋',
      description: i.options.getString('beschreibung') ?? old.description ?? `Bewerbung für ${name}`,
      channelId: i.options.getChannel('kanal')?.id ?? old.channelId ?? null,
      acceptedChannelId: i.options.getChannel('angenommen-kanal')?.id ?? old.acceptedChannelId ?? null,
      rejectedChannelId: i.options.getChannel('abgelehnt-kanal')?.id ?? old.rejectedChannelId ?? null,
      status: newStatus,
      closedMessage: closedText,
      questions,
    };
    save();

    if (old.status && old.status !== newStatus) {
      await announceStatusChange(i.guild, c, app, app.categories[key], newStatus, closedText);
    }
    await refreshAppPanel(i.guild, c, app);

    const savedCat = app.categories[key];
    await reply(
      i,
      `✅ Kategorie **${name}** gespeichert (${questions.length} Frage(n), Status: **${savedCat.status === 'open' ? '🟢 Offen' : '🔴 Geschlossen'}**).\n📥 Eingang: ${savedCat.channelId ? `<#${savedCat.channelId}>` : 'Log/Standard'}\n✅ Angenommen: ${savedCat.acceptedChannelId ? `<#${savedCat.acceptedChannelId}>` : 'Bleibt da'}\n❌ Abgelehnt: ${savedCat.rejectedChannelId ? `<#${savedCat.rejectedChannelId}>` : 'Bleibt da'}`
    );
    return true;
  }

  if (i.commandName === 'bewerbung-status') {
    const rawName = i.options.getString('kategorie').toLowerCase();
    const entry = Object.entries(app.categories).find(([, v]) => v.name.toLowerCase() === rawName);
    if (!entry) {
      await reply(i, '❌ Bewerbungskategorie nicht gefunden.');
      return true;
    }
    const [, cat] = entry;
    const prevStatus = cat.status || 'open';
    const nextStatus = i.options.getString('status');
    const reason = i.options.getString('grund')?.trim() || '';

    cat.status = nextStatus;
    if (reason && nextStatus === 'closed') cat.closedMessage = reason;
    save();

    if (prevStatus !== nextStatus) {
      await announceStatusChange(i.guild, c, app, cat, nextStatus, reason || cat.closedMessage);
    }
    await refreshAppPanel(i.guild, c, app);

    await reply(
      i,
      `✅ Status für **${cat.name}** ist jetzt **${cat.status === 'open' ? '🟢 Offen' : '🔴 Geschlossen'}** – Panel wurde automatisch aktualisiert.`
    );
    return true;
  }

  if (i.commandName === 'bewerbung-liste') {
    const entries = Object.values(app.categories);
    if (!entries.length) {
      await reply(i, 'Noch keine Bewerbungskategorien angelegt. Nutze `/bewerbung-kategorie`.');
      return true;
    }
    const lines = entries.map(cat => {
      const st = cat.status === 'closed' ? '🔴 Geschlossen' : '🟢 Offen';
      const qCount = Array.isArray(cat.questions) ? cat.questions.length : 0;
      const chTxt = cat.channelId ? `<#${cat.channelId}>` : 'Log/Standard';
      const accTxt = cat.acceptedChannelId ? `<#${cat.acceptedChannelId}>` : 'Bleibt da';
      const rejTxt = cat.rejectedChannelId ? `<#${cat.rejectedChannelId}>` : 'Bleibt da';
      return `${cat.emoji || '📋'} **${cat.name}** – ${st} – **${qCount}/15** Fragen – Eingang: ${chTxt} | ✅ ${accTxt} | ❌ ${rejTxt}`;
    });
    await reply(i, lines.join('\n'));
    return true;
  }

  if (i.commandName === 'bewerbung-panel') {
    const cats = Object.entries(app.categories);
    if (!cats.length) {
      await reply(i, '❌ Erstelle zuerst Kategorien mit `/bewerbung-kategorie`.');
      return true;
    }

    if (i.options.getString('titel')) app.panel.title = i.options.getString('titel');
    if (i.options.getString('beschreibung')) app.panel.description = i.options.getString('beschreibung').replace(/\\n/g, '\n');

    const ch = i.options.getChannel('kanal');
    const msg = await ch.send(buildAppPanelPayload(c, app));
    app.panelMessage = { channelId: ch.id, messageId: msg.id };
    save();

    await reply(i, `✅ Bewerbungs-Panel in ${ch} gesendet (wird bei Statusänderungen automatisch aktualisiert).`);
    return true;
  }

  return false;
}

module.exports = { commands, handle };
