import { ChannelType, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import type { BotCommand } from './types.js';
import { requireBotChannelPermissions, requireGuild, safeReply } from './shared.js';

const builder = new SlashCommandBuilder()
  .setName('set-logs')
  .setDescription('Configurer (ou afficher) le salon des journaux de modération')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .setDMPermission(false)
  .addChannelOption(option =>
    option
      .setName('salon')
      .setDescription('Salon qui recevra les journaux de modération (sans argument : configuration actuelle)')
      .addChannelTypes(ChannelType.GuildText)
      .setRequired(false),
  )
  .addBooleanOption(option =>
    option
      .setName('desactiver')
      .setDescription('Désactiver les journaux de modération')
      .setRequired(false),
  );

export const setlogsCommand: BotCommand = {
  builder,
  requiredMemberPermission: PermissionFlagsBits.ManageGuild,
  async execute(interaction, deps): Promise<void> {
    const guild = await requireGuild(interaction);
    if (guild === null) return;

    const selectedChannel = interaction.options.getChannel('salon');
    const disable = interaction.options.getBoolean('desactiver') ?? false;

    if (disable && selectedChannel !== null) {
      await safeReply(interaction, 'Choisis soit un salon à configurer, soit la désactivation des journaux.');
      return;
    }

    if (disable) {
      deps.store.setModlogChannel(guild.id, null);
      await safeReply(interaction, '✅ Les journaux de modération sont désactivés.');
      return;
    }

    if (selectedChannel === null) {
      const configuredId = deps.store.getModlogChannel(guild.id);
      if (configuredId === null) {
        await safeReply(
          interaction,
          "Aucun salon de journaux configuré : aucun journal n'est publié. Utilise /set-logs avec un salon texte.",
        );
      } else {
        await safeReply(interaction, `Salon de journaux actuel : <#${configuredId}>.`);
      }
      return;
    }

    if (selectedChannel.type !== ChannelType.GuildText) {
      await safeReply(interaction, 'Le salon sélectionné doit être un salon texte.');
      return;
    }

    const channel =
      guild.channels.cache.get(selectedChannel.id) ??
      (await guild.channels.fetch(selectedChannel.id).catch(() => null));
    if (channel === null || channel.type !== ChannelType.GuildText) {
      await safeReply(interaction, 'Le salon sélectionné doit être un salon texte.');
      return;
    }

    if (
      !(await requireBotChannelPermissions(
        interaction,
        channel,
        [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.EmbedLinks,
        ],
        "Je ne peux pas publier de journaux dans ce salon : vérifie mes permissions (Voir le salon, Envoyer des messages, Intégrer des liens).",
      ))
    ) {
      return;
    }

    deps.store.setModlogChannel(guild.id, channel.id);
    await safeReply(interaction, `✅ Les journaux de modération seront envoyés dans <#${channel.id}>.`);
  },
};
