import { InteractionContextType, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import type { AppContext } from '../../context.js';
import { applyMute } from '../../lib/mute.js';
import type { SlashCommand } from '../types.js';
import { runModerationAction } from './shared.js';

export function createMuteCommand(ctx: AppContext): SlashCommand {
  const data = new SlashCommandBuilder()
    .setName('mute')
    .setDescription('Mute a member (role + channel overwrites)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
    .setContexts([InteractionContextType.Guild])
    .addUserOption((option) => option.setName('member').setDescription('Member to mute').setRequired(true))
    .addStringOption((option) => option.setName('reason').setDescription('Reason for the mute'));

  return {
    data,
    execute(interaction) {
      return runModerationAction(interaction, ctx, ['ManageRoles'], {
        type: 'mute',
        async run(guild, member, reason) {
          await applyMute(ctx.db, guild, member, reason);
          return `Muted ${member.displayName}.`;
        },
      });
    },
  };
}