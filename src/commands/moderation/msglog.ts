import { ChannelType, InteractionContextType, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import type { AppContext } from '../../context.js';
import { updateSettings } from '../../db/settings.js';
import type { SlashCommand } from '../types.js';

export function createMsglogCommand(ctx: AppContext): SlashCommand {
  const data = new SlashCommandBuilder()
    .setName('msglog')
    .setDescription('Configure logging of deleted and edited messages')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts([InteractionContextType.Guild])
    .addSubcommand((sub) =>
      sub
        .setName('channel')
        .setDescription('Set the channel where message logs are posted')
        .addChannelOption((option) =>
          option
            .setName('channel')
            .setDescription('Text channel for the message log')
            .addChannelTypes(ChannelType.GuildText)
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('toggle')
        .setDescription('Enable or disable message logging')
        .addBooleanOption((option) => option.setName('enabled').setDescription('Turn message logging on or off').setRequired(true)),
    );

  return {
    data,
    async execute(interaction) {
      try {
        if (!interaction.inCachedGuild()) {
          await interaction.reply({ content: 'This command can only be used in a server.', ephemeral: true });
          return;
        }
        const guildId = interaction.guild.id;
        const sub = interaction.options.getSubcommand(true);

        if (sub === 'channel') {
          const channel = interaction.options.getChannel('channel', true);
          if (channel.type !== ChannelType.GuildText) {
            await interaction.reply({ content: 'The message log channel must be a text channel.', ephemeral: true });
            return;
          }
          updateSettings(ctx, guildId, { messageLogChannelId: channel.id });
          await interaction.reply(`Message log channel set to ${channel}.`);
          return;
        }

        // sub === 'toggle'
        const enabled = interaction.options.getBoolean('enabled', true);
        updateSettings(ctx, guildId, { messageLogEnabled: enabled });
        await interaction.reply(
          enabled
            ? 'Message logging is now enabled. Set a channel with `/msglog channel` if not done yet.'
            : 'Message logging is now disabled.',
        );
      } catch (error) {
        console.error('msglog command failed:', error);
        const content = 'Could not update message logging settings.';
        if (interaction.replied || interaction.deferred) {
          await interaction.followUp({ content, ephemeral: true });
        } else {
          await interaction.reply({ content, ephemeral: true });
        }
      }
    },
  };
}