import { pruneTimestamps } from './automod.js';

/** Message timestamps are kept for this long to bound memory (rule windows are much smaller). */
const MESSAGE_KEEP_MS = 10 * 60 * 1000;
/** Join timestamps are kept for the raid window (one minute). */
const JOIN_KEEP_MS = 60 * 1000;

/**
 * In-memory timestamp tracking for automod rules. State is intentionally not
 * persisted: restarting the bot forgets recent activity.
 *
 * Known limitation: after a restart, the first 60 seconds are unprotected
 * against raids (anti-raid counters start empty). Spammers can exploit this
 * brief window. Consider a quick-start check against the database for
 * frequent raid patterns on production deployments.
 */
export class AutomodState {
  private readonly messageTimestamps = new Map<string, number[]>();
  private readonly joinTimestamps = new Map<string, number[]>();

  /** Records a message and returns that user's timestamps in the channel (pruned). */
  recordMessage(guildId: string, channelId: string, userId: string, nowMs: number): number[] {
    const key = `${guildId}:${channelId}:${userId}`;
    const previous = this.messageTimestamps.get(key) ?? [];
    const updated = pruneTimestamps([...previous, nowMs], nowMs, MESSAGE_KEEP_MS);
    this.messageTimestamps.set(key, updated);
    return updated;
  }

  /** Records a join and returns that guild's join timestamps (pruned). */
  recordJoin(guildId: string, nowMs: number): number[] {
    const previous = this.joinTimestamps.get(guildId) ?? [];
    const updated = pruneTimestamps([...previous, nowMs], nowMs, JOIN_KEEP_MS);
    this.joinTimestamps.set(guildId, updated);
    return updated;
  }
}