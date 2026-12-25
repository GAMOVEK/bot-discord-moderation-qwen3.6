import { InteractionContextType, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import type { AppContext } from '../../context.js';
import type { SlashCommand } from '../types.js';
import { runModerationAction } from './shared.js';

export function createUntimeoutCommand(ctx: AppContext): SlashCommand {
  const data = new SlashCommandBuilder()
    .setName('untimeout')
    .setDescription('Remove a member\'s timeout')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .setContexts([InteractionContextType.Guild])
    .addUserOption((option) => option.setName('member').setDescription('Member to untimeout').setRequired(true))
    .addStringOption((option) => option.setName('reason').setDescription('Reason (optional)'));

  return {
    data,
    execute(interaction) {
      return runModerationAction(interaction, ctx, ['ModerateMembers'], {
        type: 'untimeout',
        async run(_guild, member, reason) {
          await member.timeout(null, reason ?? undefined);
          return `Removed the timeout for ${member.displayName}.`;
        },
      });
    },
  };
}