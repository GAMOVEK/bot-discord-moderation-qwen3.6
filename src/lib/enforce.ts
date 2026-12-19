import { PermissionFlagsBits, type Guild, type GuildMember, type Message, type PermissionsString } from 'discord.js';
import type { AppContext } from '../context.js';
import { createCase } from '../db/cases.js';
import type { AutoModAction } from '../db/settings.js';
import { postCaseLog } from './modlog.js';
import { checkBotPermissions } from './permissions.js';
import { MAX_REASON_LENGTH_API } from './constants.js';
import { retryWithBackoff } from './backoff.js';
import { recordAutomodEvent } from '../db/automodEvents.js';

const REQUIRED_PERMISSIONS: Record<AutoModAction, readonly PermissionsString[]> = {
  delete: ['ManageMessages'],
  timeout: ['ModerateMembers'],
  kick: ['KickMembers'],
  ban: ['BanMembers'],
};

const DEFAULT_TIMEOUT_SECONDS = 600; // internal constant, not exported

export interface AutomodOptions {
  /** The message to delete when the action is `delete`. */
  message?: Message;
  /** Timeout duration in seconds (only used by the `timeout` action). */
  durationS?: number;
}

/**
 * Executes an automod action against a member and records the case.
 * Returns the case id, or null when the action was skipped or failed.
 * Members with ManageGuild are never actioned.
 */
export async function applyAutomodAction(
  ctx: AppContext,
  guild: Guild,
  member: GuildMember,
  action: AutoModAction,
  reason: string,
  options: AutomodOptions = {},
): Promise<number | null> {
  if (member.permissions.has(PermissionFlagsBits.ManageGuild)) return null;
  if (member.id === guild.ownerId) return null;

  const trimmedReason = reason.length > MAX_REASON_LENGTH_API ? reason.slice(0, MAX_REASON_LENGTH_API) : reason;

  const botCheck = checkBotPermissions(guild, REQUIRED_PERMISSIONS[action]);
  if (!botCheck.ok) {
    console.warn(`automod "${action}" skipped in guild ${guild.id}: ${botCheck.reason}`);
    return null;
  }

  try {
    switch (action) {
      case 'delete': {
        if (!options.message) return null;
        await retryWithBackoff(async () => options.message!.delete());
        break;
      }
      case 'timeout': {
        const seconds = options.durationS ?? DEFAULT_TIMEOUT_SECONDS;
        await retryWithBackoff(async () => member.timeout(seconds * 1000, trimmedReason));
        break;
      }
      case 'kick': {
        await retryWithBackoff(async () => member.kick(trimmedReason));
        break;
      }
      case 'ban': {
        await retryWithBackoff(async () => member.ban({ reason: trimmedReason }));
        break;
      }
    }
  } catch (error) {
    console.error(`automod "${action}" failed in guild ${guild.id}:`, error);
    return null;
  }

  const timeoutSeconds = action === 'timeout' ? (options.durationS ?? DEFAULT_TIMEOUT_SECONDS) : null;
  // The action already succeeded, so the case must be recorded even if the bot's
  // member object is momentarily unavailable; fall back to a placeholder moderator.
  const moderatorId = guild.members.me?.user.id ?? '0';

  // Record the event for anti-spam bootstrap resilience.
  if (options.message) {
    recordAutomodEvent(ctx, guild.id, options.message.channelId, member.id);
  }

  const caseId = createCase(ctx, {
    guildId: guild.id,
    type: `automod_${action}`,
    userId: member.id,
    moderatorId,
    channelId: options.message?.channelId ?? null,
    reason: trimmedReason,
    durationS: timeoutSeconds,
  });
  await postCaseLog(ctx, guild, caseId);
  return caseId;
}