import { TextChannel } from 'discord.js';
import { LIMITS } from '../config.js';

export interface PurgeOptions {
  /** Maximum number of recent messages to consider (clamped to 1..100). */
  limit: number;
  /** When set, only messages authored by this user id are deleted. */
  authorId?: string;
}

export interface PurgeResult {
  /** Number of messages fetched before filtering. */
  fetched: number;
  /** Number of messages actually deleted. */
  deleted: number;
}

/**
 * Delete up to `limit` recent messages of a text channel, optionally only from one
 * author. Messages older than 14 days and pinned ones cannot go through the bulk
 * endpoint, so they are deleted one by one; the rest are bulk-deleted in chunks of
 * at most 100 ids (Discord API limit).
 */
export async function purgeMessages(channel: TextChannel, options: PurgeOptions): Promise<PurgeResult> {
  const limit = Math.min(Math.max(1, Math.floor(options.limit)), LIMITS.maxBulkDelete);
  const fetched = await channel.messages.fetch({ limit });

  let candidates = [...fetched.values()];
  if (options.authorId !== undefined) {
    candidates = candidates.filter(message => message.author.id === options.authorId);
  }
  if (candidates.length === 0) {
    return { fetched: fetched.size, deleted: 0 };
  }

  const cutoff = Date.now() - LIMITS.bulkDeleteMaxAgeMs;
  const bulkable = candidates.filter(message => !message.pinned && message.createdTimestamp >= cutoff);
  const singles = candidates.filter(message => message.pinned || message.createdTimestamp < cutoff);

  let deleted = 0;
  for (let i = 0; i < bulkable.length; i += LIMITS.maxBulkDelete) {
    const chunk = bulkable.slice(i, i + LIMITS.maxBulkDelete);
    const result = await channel.bulkDelete(chunk, false);
    deleted += result.size;
  }
  for (const message of singles) {
    try {
      await message.delete();
      deleted += 1;
    } catch {
      // The message is already gone (deleted by someone else); nothing to do.
    }
  }
  return { fetched: fetched.size, deleted };
}