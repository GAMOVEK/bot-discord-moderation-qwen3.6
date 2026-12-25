import { EmbedBuilder, InteractionContextType, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import type { AppContext } from '../../context.js';
import { getCase } from '../../db/cases.js';
import { formatDuration } from '../../lib/duration.js';
import { MAX_EMBED_FIELD_LENGTH } from '../../lib/constants.js';
import type { SlashCommand } from '../types.js';

export function createCaseCommand(ctx: AppContext): SlashCommand {
  const data = new SlashCommandBuilder()
    .setName('case')
    .setDescription('View a moderation case')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .setContexts([InteractionContextType.Guild])
    .addIntegerOption((option) =>
      option.setName('case_id').setDescription('Case number').setRequired(true).setMinValue(1),
    );

  return {
    data,
    async execute(interaction) {
      try {
        if (!interaction.inCachedGuild()) {
          await interaction.reply({ content: 'This command can only be used in a server.', ephemeral: true });
          return;
        }
        const id = interaction.options.getInteger('case_id', true);
        const record = getCase(ctx, interaction.guild.id, id);
        if (!record) {
          await interaction.reply({ content: `Case #${id} not found in this server.`, ephemeral: true });
          return;
        }

        const embed = new EmbedBuilder()
          .setTitle(`Case #${record.id}`)
          .addFields(
            { name: 'Type', value: record.type, inline: true },
            { name: 'User', value: `<@${record.user_id}>`, inline: true },
            { name: 'Moderator', value: `<@${record.moderator_id}>`, inline: true },
            { name: 'Reason', value: ((record.reason ?? '').trim() || 'None').slice(0, MAX_EMBED_FIELD_LENGTH) },
            { name: 'Date', value: `<t:${Math.floor(record.created_at / 1000)}:F>` },
          );
        if (record.duration_s !== null) {
          embed.addFields({ name: 'Duration', value: formatDuration(record.duration_s), inline: true });
        }
        await interaction.reply({ embeds: [embed] });
      } catch (error) {
        console.error('case command failed:', error);
        const content = 'Could not fetch the case.';
        if (interaction.replied || interaction.deferred) {
          await interaction.followUp({ content, ephemeral: true });
        } else {
          await interaction.reply({ content, ephemeral: true });
        }
      }
    },
  };
}