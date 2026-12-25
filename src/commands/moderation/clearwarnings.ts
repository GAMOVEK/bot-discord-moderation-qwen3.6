import { InteractionContextType, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import type { AppContext } from '../../context.js';
import { clearWarnings } from '../../db/cases.js';
import type { SlashCommand } from '../types.js';
import { runModerationAction } from './shared.js';

export function createClearWarningsCommand(ctx: AppContext): SlashCommand {
  const data = new SlashCommandBuilder()
    .setName('clearwarnings')
    .setDescription("Clear a member's active warnings")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts([InteractionContextType.Guild])
    .addUserOption((option) => option.setName('member').setDescription('Member whose warnings are cleared').setRequired(true))
    .addStringOption((option) => option.setName('reason').setDescription('Reason for clearing warnings'));

  return {
    data,
    execute(interaction) {
      return runModerationAction(interaction, ctx, [], {
        type: 'clear_warnings',
        async run(guild, member) {
          const cleared = clearWarnings(ctx, guild.id, member.id);
          return `Cleared ${cleared} active warning(s) for ${member.displayName}.`;
        },
      });
    },
  };
}