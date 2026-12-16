import { PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import type { AppContext } from '../../context.js';
import { clearWarnings } from '../../db/cases.js';
import type { SlashCommand } from '../types.js';

export function createClearWarningsCommand(ctx: AppContext): SlashCommand {
  const data = new SlashCommandBuilder()
    .setName('clearwarnings')
    .setDescription("Clear a member's active warnings")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addUserOption((option) => option.setName('member').setDescription('Member whose warnings are cleared').setRequired(true));

  return {
    data,
    async execute(interaction) {
      try {
        if (!interaction.inCachedGuild()) {
          await interaction.reply({ content: 'This command can only be used in a server.', ephemeral: true });
          return;
        }
        const user = interaction.options.getUser('member', true);
        const cleared = clearWarnings(ctx.db, interaction.guild.id, user.id);
        await interaction.reply(`Cleared ${cleared} active warning(s) for ${user.tag}.`);
      } catch (error) {
        console.error('clearwarnings command failed:', error);
        const content = 'Could not clear warnings.';
        if (interaction.replied || interaction.deferred) {
          await interaction.followUp({ content, ephemeral: true });
        } else {
          await interaction.reply({ content, ephemeral: true });
        }
      }
    },
  };
}