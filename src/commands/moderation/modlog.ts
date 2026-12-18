import { ChannelType, InteractionContextType, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import type { AppContext } from '../../context.js';
import { updateSettings } from '../../db/settings.js';
import type { SlashCommand } from '../types.js';

export function createModlogCommand(ctx: AppContext): SlashCommand {
  const data = new SlashCommandBuilder()
    .setName('modlog')
    .setDescription('Set the channel where moderation actions are logged')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts([InteractionContextType.Guild])
    .addChannelOption((option) =>
      option
        .setName('channel')
        .setDescription('Text channel for the mod log')
        .addChannelTypes(ChannelType.GuildText)
        .setRequired(true),
    );

  return {
    data,
    async execute(interaction) {
      try {
        if (!interaction.inCachedGuild()) {
          await interaction.reply({ content: 'This command can only be used in a server.', ephemeral: true });
          return;
        }
        const channel = interaction.options.getChannel('channel', true);
        if (channel.type !== ChannelType.GuildText) {
          await interaction.reply({ content: 'The mod log channel must be a text channel.', ephemeral: true });
          return;
        }
        updateSettings(ctx, interaction.guild.id, { modlogChannelId: channel.id });
        await interaction.reply(`Mod log channel set to ${channel}.`);
      } catch (error) {
        console.error('modlog command failed:', error);
        const content = 'Could not set the mod log channel.';
        if (interaction.replied || interaction.deferred) {
          await interaction.followUp({ content, ephemeral: true });
        } else {
          await interaction.reply({ content, ephemeral: true });
        }
      }
    },
  };
}