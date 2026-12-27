import { InteractionContextType, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import type { AppContext } from '../../context.js';
import { removeMute } from '../../lib/mute.js';
import type { SlashCommand } from '../types.js';
import { runModerationAction } from './shared.js';

export function createUnmuteCommand(ctx: AppContext): SlashCommand {
  const data = new SlashCommandBuilder()
    .setName('unmute')
    .setDescription('Unmute a member (removes the Muted role and overwrites)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
    .setContexts([InteractionContextType.Guild])
    .addUserOption((option) => option.setName('member').setDescription('Member to unmute').setRequired(true))
    .addStringOption((option) => option.setName('reason').setDescription('Reason (optional)'));

  return {
    data,
    execute(interaction) {
      return runModerationAction(interaction, ctx, ['ManageRoles'], {
        type: 'unmute',
        async run(guild, member, reason) {
          await removeMute(ctx.db, guild, member, reason);
          return `Unmuted ${member.displayName}.`;
        },
      });
    },
  };
}