import {
  type ChatInputCommandInteraction,
  type Guild,
  type GuildMember,
  type PermissionsString,
} from 'discord.js';
import type { AppContext } from '../../context.js';
import { createCase, type CaseType } from '../../db/cases.js';
import { postCaseLog } from '../../lib/modlog.js';
import { checkBotPermissions, checkHierarchy, checkTarget } from '../../lib/permissions.js';
import { MAX_REASON_LENGTH_API, MAX_REASON_LENGTH_EMBED } from '../../lib/constants.js';

/** Truncates a reason to the maximum allowed length (embed limit). */
export function trimReason(reason: string | null): string | null {
  if (!reason) return null;
  return reason.length > MAX_REASON_LENGTH_EMBED ? reason.slice(0, MAX_REASON_LENGTH_EMBED) : reason;
}

export interface ModerationAction {
  type: CaseType;
  durationS?: number | null;
  run(guild: Guild, member: GuildMember, reason: string | null): Promise<string>;
  /** Called after the case row is inserted (e.g. to link a warning row). May return a summary override. */
  afterCase?(caseId: number, guild: Guild, member: GuildMember, reason: string | null): void | string | Promise<void | string>;
}

/**
 * Shared flow for moderation commands: guild check, bot permission check,
 * member fetch, target/hierarchy checks, action execution, case recording
 * and reply. All failures are answered ephemerally.
 */
export async function runModerationAction(
  interaction: ChatInputCommandInteraction,
  ctx: AppContext,
  requiredPermissions: readonly PermissionsString[],
  action: ModerationAction,
): Promise<void> {
  try {
    if (!interaction.inCachedGuild()) {
      await interaction.reply({ content: 'This command can only be used in a server.', ephemeral: true });
      return;
    }
    const guild = interaction.guild;
    const moderator = interaction.member;
    const target = interaction.options.getUser('member', true);
    const reason = interaction.options.getString('reason');

    const botCheck = checkBotPermissions(guild, requiredPermissions);
    if (!botCheck.ok) {
      await interaction.reply({ content: botCheck.reason, ephemeral: true });
      return;
    }

    const member = await guild.members.fetch(target.id).catch(() => null);
    if (!member) {
      await interaction.reply({ content: `Member ${target.displayName} is not in this server.`, ephemeral: true });
      return;
    }

    const targetCheck = checkTarget(member, moderator.id, guild.ownerId);
    if (!targetCheck.ok) {
      await interaction.reply({ content: targetCheck.reason, ephemeral: true });
      return;
    }

    const hierarchyCheck = checkHierarchy(guild, member, moderator);
    if (!hierarchyCheck.ok) {
      await interaction.reply({ content: hierarchyCheck.reason, ephemeral: true });
      return;
    }

    // Sanction actions can take seconds (429 retries), so defer before running them.
    await interaction.deferReply();
    // The Discord API rejects audit-log reasons longer than 512 characters;
    // the full reason is still stored in the case record.
    const apiReason = reason && reason.length > MAX_REASON_LENGTH_API ? reason.slice(0, MAX_REASON_LENGTH_API) : reason;
    let summary = await action.run(guild, member, apiReason);
    try {
      const caseId = createCase(ctx, {
        guildId: guild.id,
        type: action.type,
        userId: target.id,
        moderatorId: moderator.id,
        reason: trimReason(reason),
        durationS: action.durationS ?? null,
      });
      if (action.afterCase) {
        const override = await action.afterCase(caseId, guild, member, trimReason(reason));
        if (typeof override === 'string') summary = override;
      }
      await postCaseLog(ctx, guild, caseId);
      await interaction.editReply(`${summary} (case #${caseId})`);
    } catch (recordError) {
      // The sanction was applied; only the case recording failed.
      console.error(`case recording for "${action.type}" failed:`, recordError);
      await interaction.editReply(`${summary} — but recording the case failed.`);
    }
  } catch (error) {
    console.error(`moderation action "${action.type}" failed:`, error);
    // Surface the real failure reason (e.g. mute rollback state) so the
    // moderator can act on it; fall back to the generic hint when the error
    // carries no usable message. Truncated to stay under Discord's 2000-char limit.
    const detail = error instanceof Error ? error.message.trim() : '';
    const content = detail
      ? `The moderation action failed: ${detail.slice(0, 1900)}`
      : 'The moderation action failed. Check my permissions and role hierarchy.';
    if (interaction.replied || interaction.deferred) {
      await interaction.followUp({ content, ephemeral: true });
    } else {
      await interaction.reply({ content, ephemeral: true });
    }
  }
}