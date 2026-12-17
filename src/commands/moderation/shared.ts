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

/** Maximum length for a moderation reason before truncation (Discord embed limit is 4096). */
export const MAX_REASON_LENGTH = 4000;

/** Truncates a reason to the maximum allowed length. */
export function trimReason(reason: string | null): string | null {
  if (!reason) return null;
  return reason.length > MAX_REASON_LENGTH ? reason.slice(0, MAX_REASON_LENGTH) : reason;
}

export interface ModerationAction {
  type: CaseType;
  durationS?: number | null;
  run(guild: Guild, member: GuildMember, reason: string | null): Promise<string>;
  /** Called after the case row is inserted (e.g. to link a warning row). */
  afterCase?(caseId: number, guild: Guild, member: GuildMember, reason: string | null): void | Promise<void>;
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
      await interaction.reply({ content: `Member ${target.tag} is not in this server.`, ephemeral: true });
      return;
    }

    const targetCheck = checkTarget(member, moderator.id);
    if (!targetCheck.ok) {
      await interaction.reply({ content: targetCheck.reason, ephemeral: true });
      return;
    }

    const hierarchyCheck = checkHierarchy(guild, member, moderator);
    if (!hierarchyCheck.ok) {
      await interaction.reply({ content: hierarchyCheck.reason, ephemeral: true });
      return;
    }

    const summary = await action.run(guild, member, reason);
    const caseId = createCase(ctx, {
      guildId: guild.id,
      type: action.type,
      userId: target.id,
      moderatorId: moderator.id,
      reason: trimReason(reason),
      durationS: action.durationS ?? null,
    });
    if (action.afterCase) await action.afterCase(caseId, guild, member, trimReason(reason));
    await postCaseLog(ctx, guild, caseId);
    await interaction.reply(`${summary} (case #${caseId})`);
  } catch (error) {
    console.error(`moderation action "${action.type}" failed:`, error);
    const content = 'The moderation action failed. Check my permissions and role hierarchy.';
    if (interaction.replied || interaction.deferred) {
      await interaction.followUp({ content, ephemeral: true });
    } else {
      await interaction.reply({ content, ephemeral: true });
    }
  }
}