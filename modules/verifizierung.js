// Modul: Verifizierung mit Code-Modal, Rollen-Vergabe & Rollen-Entfernung
const {
  EmbedBuilder,
  ActionRowBuilder,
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

const commands = [
  new SlashCommandBuilder()
    .setName('verify-setup')
    .setDescription('Verifizierungs-Kanal und Rollen festlegen')
    .addChannelOption(o =>
      o.setName('kanal')
        .setDescription('Kanal, in dem das Verifizierungs-Panel landet')
        .addChannelTypes(ChannelType.GuildText)
        .setRequired(true)
    )
    .addRoleOption(o =>
      o.setName('rolle-geben')
        .setDescription('Rolle, die nach erfolgreicher Verifizierung vergeben wird (optional)')
    )
    .addRoleOption(o =>
      o.setName('rolle-entfernen')
        .setDescription('Rolle, die nach erfolgreicher Verifizierung entfernt wird (optional)')
    )
    .addChannelOption(o =>
      o.setName('log-kanal')
        .setDescription('Optionaler Kanal für Verifizierungs-Logs')
        .addChannelTypes(ChannelType.GuildText)
    )
    .addStringOption(o =>
      o.setName('titel')
        .setDescription('Optionaler Embed-Titel')
    )
    .addStringOption(o =>
      o.setName('beschreibung')
        .setDescription('Optionale Beschreibung (\\n = Zeilenumbruch)')
    )
    .setDefaultMemberPermissions(admin),
  new SlashCommandBuilder()
    .setName('verify-senden')
    .setDescription('Sendet das Verifizierungs-Panel in den konfigurierten Kanal')
    .setDefaultMemberPermissions(admin),
].map(c => c.toJSON());

function getVerifyCfg(c) {
  c.verify ??= {
    channelId: null,
    giveRoleId: null,
    removeRoleId: null,
    logChannelId: null,
    title: '🛡️ Server-Verifizierung',
    description: 'Klicke auf **Jetzt verifizieren**, gib den angezeigten Code ein und schalte den Server frei.',
  };
  return c.verify;
}

function makeCode() {
  return String(Math.floor(1000 + Math.random() * 9000));
}

function buildPanelEmbed(v, color) {
  return new EmbedBuilder()
    .setTitle(v.title || '🛡️ Server-Verifizierung')
    .setDescription((v.description || '').replace(/\\n/g, '\n'))
    .setColor(color || '#6861e0');
}

function buildPanelRow() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('v_start')
      .setLabel('Jetzt verifizieren')
      .setEmoji('✅')
      .setStyle(ButtonStyle.Success)
  );
}

async function handle(i, client) {
  if (!i.guild) return false;
  const c = cfg(i.guildId);
  const v = getVerifyCfg(c);

  if (i.isButton() && i.customId === 'v_start') {
    if (!v.giveRoleId && !v.removeRoleId) {
      await reply(i, '❌ Es ist noch keine Rolle zum Vergeben oder Entfernen eingerichtet.');
      return true;
    }

    const hasGive = v.giveRoleId ? i.member.roles.cache.has(v.giveRoleId) : true;
    const hasRemove = v.removeRoleId ? i.member.roles.cache.has(v.removeRoleId) : false;
    if (v.giveRoleId && hasGive && !hasRemove) {
      await reply(i, '✅ Du bist bereits verifiziert.');
      return true;
    }

    const code = makeCode();
    c.verifyCodes ??= {};
    c.verifyCodes[i.user.id] = { code, exp: Date.now() + 5 * 60 * 1000 };
    save();

    const modal = new ModalBuilder()
      .setCustomId('v_modal')
      .setTitle(`Verifizierung – Code: ${code}`);

    const input = new TextInputBuilder()
      .setCustomId('v_code_input')
      .setLabel(`Bitte tippe den Code ${code} ein`)
      .setPlaceholder(code)
      .setStyle(TextInputStyle.Short)
      .setMinLength(4)
      .setMaxLength(6)
      .setRequired(true);

    modal.addComponents(new ActionRowBuilder().addComponents(input));
    await i.showModal(modal);
    return true;
  }

  if (i.isModalSubmit() && i.customId === 'v_modal') {
    c.verifyCodes ??= {};
    const entry = c.verifyCodes[i.user.id];
    const typed = i.fields.getTextInputValue('v_code_input').trim();

    if (!entry || Date.now() > entry.exp) {
      delete c.verifyCodes[i.user.id];
      save();
      await reply(i, '❌ Der Code ist abgelaufen. Klicke erneut auf **Jetzt verifizieren**.');
      return true;
    }

    if (typed !== entry.code) {
      await reply(i, `❌ Falscher Code. Erwartet wurde **${entry.code}**.`);
      return true;
    }

    delete c.verifyCodes[i.user.id];
    save();

    const actions = [];
    try {
      if (v.giveRoleId && !i.member.roles.cache.has(v.giveRoleId)) {
        await i.member.roles.add(v.giveRoleId, 'Orbit Verifizierung');
        actions.push(`➕ Rolle vergeben: <@&${v.giveRoleId}>`);
      }
      if (v.removeRoleId && i.member.roles.cache.has(v.removeRoleId)) {
        await i.member.roles.remove(v.removeRoleId, 'Orbit Verifizierung');
        actions.push(`➖ Rolle entfernt: <@&${v.removeRoleId}>`);
      }
    } catch {
      await reply(i, '❌ Rollen konnten nicht geändert werden – prüfe, ob die Bot-Rolle über den Zielrollen steht.');
      return true;
    }

    const logId = v.logChannelId || c.logChannel;
    if (logId) {
      const logCh = await i.guild.channels.fetch(logId).catch(() => null);
      logCh?.send({
        embeds: [
          new EmbedBuilder()
            .setTitle('✅ Nutzer verifiziert')
            .setColor('#6861e0')
            .addFields(
              { name: 'Nutzer', value: `${i.user} (\`${i.user.id}\`)`, inline: false },
              { name: 'Änderungen', value: actions.length ? actions.join('\n') : 'Keine Rollenänderung nötig', inline: false }
            )
            .setTimestamp(),
        ],
      }).catch(() => {});
    }

    await reply(
      i,
      `✅ Du wurdest erfolgreich verifiziert!\n${actions.length ? actions.join('\n') : ''}`
    );
    return true;
  }

  if (!i.isChatInputCommand()) return false;

  if (i.commandName === 'verify-setup') {
    const ch = i.options.getChannel('kanal');
    const giveRole = i.options.getRole('rolle-geben');
    const removeRole = i.options.getRole('rolle-entfernen');
    const logCh = i.options.getChannel('log-kanal');
    const title = i.options.getString('titel');
    const desc = i.options.getString('beschreibung');

    v.channelId = ch.id;
    if (giveRole) v.giveRoleId = giveRole.id;
    if (removeRole) v.removeRoleId = removeRole.id;
    if (logCh) v.logChannelId = logCh.id;
    if (title) v.title = title;
    if (desc) v.description = desc;
    save();

    await reply(
      i,
      `✅ Verifizierung gespeichert für ${ch}.\n➕ Geben: ${v.giveRoleId ? `<@&${v.giveRoleId}>` : '–'}\n➖ Entfernen: ${v.removeRoleId ? `<@&${v.removeRoleId}>` : '–'}\nNutze jetzt \`/verify-senden\`.`
    );
    return true;
  }

  if (i.commandName === 'verify-senden') {
    const targetId = v.channelId || i.channelId;
    const ch = await i.guild.channels.fetch(targetId).catch(() => null);
    if (!ch) {
      await reply(i, '❌ Verifizierungs-Kanal nicht gefunden. Nutze zuerst `/verify-setup`.');
      return true;
    }

    await ch.send({
      embeds: [buildPanelEmbed(v, c.panel?.color)],
      components: [buildPanelRow()],
    });
    await reply(i, `✅ Verifizierungs-Panel in ${ch} gesendet.`);
    return true;
  }

  return false;
}

module.exports = { commands, handle };
