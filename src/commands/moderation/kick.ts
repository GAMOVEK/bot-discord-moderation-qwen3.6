import { InteractionContextType, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import type { AppContext } from '../../context.js';
import type { SlashCommand } from '../types.js';
import { runModerationAction } from './shared.js';

export function createKickCommand(ctx: AppContext): SlashCommand {
  const data = new SlashCommandBuilder()
    .setName('kick')
    .setDescription('Kick a member from the server')
    .setDefaultMemberPermissions(PermissionFlagsBits.KickMembers)
    .setContexts([InteractionContextType.Guild])
    .addUserOption((option) => option.setName('member').setDescription('Member to kick').setRequired(true))
    .addStringOption((option) => option.setName('reason').setDescription('Reason for the kick'));

  return {
    data,
    execute(interaction) {
      return runModerationAction(interaction, ctx, ['KickMembers'], {
        type: 'kick',
        async run(_guild, member, reason) {
          await member.kick(reason ?? undefined);
          return `Kicked ${member.displayName}.`;
        },
      });
    },
  };
}