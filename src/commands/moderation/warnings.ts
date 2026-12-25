import { InteractionContextType, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import type { AppContext } from '../../context.js';
import { listActiveWarnings } from '../../db/cases.js';
import type { SlashCommand } from '../types.js';

export function createWarningsCommand(ctx: AppContext): SlashCommand {
  const data = new SlashCommandBuilder()
    .setName('warnings')
    .setDescription("List a member's active warnings")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts([InteractionContextType.Guild])
    .addUserOption((option) => option.setName('member').setDescription('Member to inspect').setRequired(true));

  return {
    data,
    async execute(interaction) {
      try {
        if (!interaction.inCachedGuild()) {
          await interaction.reply({ content: 'This command can only be used in a server.', ephemeral: true });
          return;
        }
        const user = interaction.options.getUser('member', true);
        const warnings = listActiveWarnings(ctx, interaction.guild.id, user.id);
        if (warnings.length === 0) {
          await interaction.reply(`${user.displayName} has no active warnings.`);
          return;
        }
        const lines = warnings.map(
          (warning) =>
            `#${warning.case_id}${warning.reason ? ` — ${warning.reason}` : ''} — <t:${Math.floor(warning.created_at / 1000)}:f>`,
        );
        const body = `Active warnings for ${user.displayName} (${warnings.length}):\n${lines.join('\n')}`;
        // Message content is capped at 2000 chars; keep room for the truncation marker.
        const content = body.length > 2000 ? `${body.slice(0, 1996)}...` : body;
        await interaction.reply(content);
      } catch (error) {
        console.error('warnings command failed:', error);
        const content = 'Could not fetch warnings.';
        if (interaction.replied || interaction.deferred) {
          await interaction.followUp({ content, ephemeral: true });
        } else {
          await interaction.reply({ content, ephemeral: true });
        }
      }
    },
  };
}