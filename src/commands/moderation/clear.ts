import { InteractionContextType, PermissionFlagsBits, SlashCommandBuilder, type Message } from 'discord.js';
import type { AppContext } from '../../context.js';
import { createCase } from '../../db/cases.js';
import { postCaseLog } from '../../lib/modlog.js';
import { checkBotPermissions } from '../../lib/permissions.js';
import type { SlashCommand } from '../types.js';

export function createClearCommand(ctx: AppContext): SlashCommand {
  const data = new SlashCommandBuilder()
    .setName('clear')
    .setDescription('Delete messages in this channel (younger than 14 days only, max 100)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .setContexts([InteractionContextType.Guild])
    .addIntegerOption((option) =>
      option
        .setName('amount')
        .setDescription('Number of messages to delete (1-100)')
        .setRequired(true)
        .setMinValue(1)
        .setMaxValue(100),
    )
    .addUserOption((option) => option.setName('user').setDescription('Only delete messages from this user'));

  return {
    data,
    async execute(interaction) {
      try {
        if (!interaction.inCachedGuild()) {
          await interaction.reply({ content: 'This command can only be used in a server.', ephemeral: true });
          return;
        }
        const botCheck = checkBotPermissions(interaction.guild, ['ManageMessages', 'ReadMessageHistory']);
        if (!botCheck.ok) {
          await interaction.reply({ content: botCheck.reason, ephemeral: true });
          return;
        }
        const channel = interaction.channel;
        if (!channel || !channel.isTextBased()) {
          await interaction.reply({ content: 'This command can only be used in a text channel.', ephemeral: true });
          return;
        }

        const amount = interaction.options.getInteger('amount', true);
        await interaction.deferReply();
        const user = interaction.options.getUser('user');
        const fetchOptions = user
          ? { limit: amount, filter: (message: Message) => message.author.id === user.id }
          : { limit: amount };
        const messages = await channel.messages.fetch(fetchOptions);
        const deleted = await channel.bulkDelete(messages);

        const scope = user ? ` from ${user.displayName}` : '';
        const moderatorId = interaction.guild.members.me?.user.id ?? '0';
        const caseId = createCase(ctx, {
          guildId: interaction.guild.id,
          type: 'clear',
          userId: interaction.user.id,
          moderatorId,
          reason: `Purged ${deleted.size} message(s)${scope}`,
        });
        await postCaseLog(ctx, interaction.guild, caseId);
        await interaction.followUp(`Deleted ${deleted.size} message(s)${scope}.`);
      } catch (error) {
        console.error('clear command failed:', error);
        const content = 'Could not delete messages. Older messages (14+ days) cannot be bulk-deleted.';
        if (interaction.replied || interaction.deferred) {
          await interaction.followUp({ content, ephemeral: true });
        } else {
          await interaction.reply({ content, ephemeral: true });
        }
      }
    },
  };
}