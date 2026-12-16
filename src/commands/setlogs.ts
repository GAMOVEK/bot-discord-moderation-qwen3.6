import { ChannelType, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import type { BotCommand } from './types.js';
import { requireGuild, safeReply } from './shared.js';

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
  );

export const setlogsCommand: BotCommand = {
  builder,
  async execute(interaction, deps): Promise<void> {
    const guild = await requireGuild(interaction);
    if (guild === null) return;

    const channel = interaction.options.getChannel('salon');
    if (channel === null) {
      const configuredId = deps.store.getModlogChannel(guild.id);
      if (configuredId === null) {
        await safeReply(interaction, 'Aucun salon de journaux configuré : le salon système du serveur est utilisé.');
      } else {
        await safeReply(interaction, `Salon de journaux actuel : <#${configuredId}>.`);
      }
      return;
    }

    if (channel.type !== ChannelType.GuildText) {
      await safeReply(interaction, 'Le salon sélectionné doit être un salon texte.');
      return;
    }

    deps.store.setModlogChannel(guild.id, channel.id);
    await safeReply(interaction, `✅ Les journaux de modération seront envoyés dans ${channel}.`);
  },
};