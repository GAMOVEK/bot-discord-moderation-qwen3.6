import { InteractionContextType, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import type { AppContext } from '../../context.js';
import type { CaseType } from '../../db/cases.js';
import { runModerationAction } from './shared.js';
import type { ModerationAction } from './shared.js';
import type { SlashCommand } from '../types.js';

const SECONDS_PER_DAY = 86400;

export function createBanCommand(ctx: AppContext, customAction?: { type: CaseType; run?: ModerationAction['run'] }): SlashCommand {
  const data = new SlashCommandBuilder()
    .setName('ban')
    .setDescription('Ban a member from the server')
    .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
    .setContexts([InteractionContextType.Guild])
    .addUserOption((option) => option.setName('member').setDescription('Member to ban').setRequired(true))
    .addStringOption((option) => option.setName('reason').setDescription('Reason for the ban'))
    .addIntegerOption((option) =>
      option
        .setName('delete_message_days')
        .setDescription('Days of the member\'s messages to delete (0-7)')
        .setMinValue(0)
        .setMaxValue(7),
    );

  return {
    data,
    execute(interaction) {
      if (customAction) {
        return runModerationAction(interaction, ctx, ['BanMembers'], {
          type: customAction.type,
          run: customAction.run ?? ((_guild, _member, _reason) => Promise.resolve('banned')),
        });
      }
      return runModerationAction(interaction, ctx, ['BanMembers'], {
        type: 'ban',
        async run(_guild, member, reason) {
          const days = interaction.options.getInteger('delete_message_days') ?? 0;
          await member.ban({ deleteMessageSeconds: days * SECONDS_PER_DAY, reason: reason ?? undefined });
          return `Banned ${member.displayName}.`;
        },
      });
    },
  };
}