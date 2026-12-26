import { InteractionContextType, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import type { AppContext } from '../../context.js';
import { addWarning, countActiveWarnings } from '../../db/cases.js';
import type { SlashCommand } from '../types.js';
import { runModerationAction } from './shared.js';

export function createWarnCommand(ctx: AppContext): SlashCommand {
  const data = new SlashCommandBuilder()
    .setName('warn')
    .setDescription('Warn a member')
    .addUserOption((option) => option.setName('member').setDescription('Member to warn').setRequired(true))
    .addStringOption((option) => option.setName('reason').setDescription('Reason for the warning').setRequired(true))
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .setContexts([InteractionContextType.Guild]);

  return {
    data,
    execute(interaction) {
      return runModerationAction(interaction, ctx, [], {
        type: 'warn',
        async run(guild, member) {
          return `Warned ${member.displayName}.`;
        },
        afterCase(caseId, guild, member, reason) {
          addWarning(ctx, guild.id, member.id, caseId, reason);
          const active = countActiveWarnings(ctx, guild.id, member.id);
          const plural = active === 1 ? 'warning' : 'warnings';
          return `Warned ${member.displayName} (${active} active ${plural}).`;
        },
      });
    },
  };
}