import { InteractionContextType, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import type { AppContext } from '../../context.js';
import { MAX_TIMEOUT_SECONDS, formatDuration, parseDuration } from '../../lib/duration.js';
import type { SlashCommand } from '../types.js';
import { runModerationAction } from './shared.js';

export function createTimeoutCommand(ctx: AppContext): SlashCommand {
  const data = new SlashCommandBuilder()
    .setName('timeout')
    .setDescription('Timeout a member for a duration (e.g. 30s, 10m, 2h, 1d)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .setContexts([InteractionContextType.Guild])
    .addUserOption((option) => option.setName('member').setDescription('Member to timeout').setRequired(true))
    .addStringOption((option) =>
      option.setName('duration').setDescription('Duration such as 30s, 10m, 2h, 1d').setRequired(true),
    )
    .addStringOption((option) => option.setName('reason').setDescription('Reason for the timeout'));

  return {
    data,
    async execute(interaction) {
      const raw = interaction.options.getString('duration', true);
      const seconds = parseDuration(raw);
      if (seconds === null) {
        await interaction.reply({ content: 'Invalid duration. Use formats like 30s, 10m, 2h, 1d.', ephemeral: true });
        return;
      }
      const clamped = Math.min(seconds, MAX_TIMEOUT_SECONDS);
      await runModerationAction(interaction, ctx, ['ModerateMembers'], {
        type: 'timeout',
        durationS: clamped,
        async run(_guild, member, reason) {
          await member.timeout(clamped * 1000, reason ?? undefined);
          const clampedNote = clamped < seconds ? ' (clamped to the 28d maximum)' : '';
          return `Timed out ${member.displayName} for ${formatDuration(clamped)}${clampedNote}.`;
        },
      });
    },
  };
}