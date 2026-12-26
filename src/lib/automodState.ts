import type { AppContext } from '../context.js';
import type { CaseRow } from '../db/cases.js';
import type { AutomodEventRow } from '../db/automodEvents.js';
import { getRecentAutomodEvents } from '../db/automodEvents.js';
import { pruneTimestamps } from './automod.js';

/** Message timestamps are kept for this long to bound memory (rule windows are much smaller).
 *  Extended to match SEED_MESSAGE_KEEP_MS so bootstrap events survive recordMessage pruning. */
const MESSAGE_KEEP_MS = 30 * 60 * 1000;
/** Seed message timestamps are kept for this long — same as MESSAGE_KEEP_MS to avoid double-pruning. */
const SEED_MESSAGE_KEEP_MS = 30 * 60 * 1000;
/** Join timestamps are kept for the raid window (one minute). */
const JOIN_KEEP_MS = 60 * 1000;
/** Maximum lookback when bootstrapping state from the database. */
const BOOTSTRAP_LOOKBACK_MS = 30 * 60 * 1000;
/** Cooldown window for message dedup — prevents duplicate actions on the same message. */
const DEDUP_WINDOW_MS = 5_000;
/** Minimum interval between stale-key sweeps of the timestamp maps. */
const SWEEP_INTERVAL_MS = 60_000;

/**
 * In-memory timestamp tracking for automod rules. After startup, state is
 * populated from recent automod cases so that raids or spam that started
 * before the restart are still detected for the remainder of their window.
 */
export class AutomodState {
  private readonly messageTimestamps = new Map<string, number[]>();
  private readonly joinTimestamps = new Map<string, number[]>();
  /** Message IDs that have been actioned; pruned automatically by DEDUP_WINDOW_MS. */
  private readonly actionedMessages = new Map<string, number>();
  /** Timestamp of the last stale-key sweep (throttled by SWEEP_INTERVAL_MS). */
  private lastSweepMs = 0;

  /** Records a message and returns that user's timestamps in the channel (pruned). */
  recordMessage(guildId: string, channelId: string, userId: string, nowMs: number): number[] {
    const key = `${guildId}:${channelId}:${userId}`;
    const previous = this.messageTimestamps.get(key) ?? [];
    this.sweepStaleKeys(nowMs);
    const updated = pruneTimestamps([...previous, nowMs], nowMs, MESSAGE_KEEP_MS);
    this.messageTimestamps.set(key, updated);
    return updated;
  }

  /** Records a join and returns that guild's join timestamps (pruned). */
  recordJoin(guildId: string, nowMs: number): number[] {
    this.sweepStaleKeys(nowMs);
    const previous = this.joinTimestamps.get(guildId) ?? [];
    const updated = pruneTimestamps([...previous, nowMs], nowMs, JOIN_KEEP_MS);
    this.joinTimestamps.set(guildId, updated);
    return updated;
  }

  /**
   * Removes map keys whose newest timestamp has fallen out of the retention
   * window. Keys are only refreshed when the same guild/channel/user is seen
   * again, so without this sweep stale keys would accumulate indefinitely.
   * Throttled to run at most once per SWEEP_INTERVAL_MS.
   */
  private sweepStaleKeys(nowMs: number): void {
    if (nowMs - this.lastSweepMs < SWEEP_INTERVAL_MS) return;
    this.lastSweepMs = nowMs;
    const msgCutoff = nowMs - MESSAGE_KEEP_MS;
    for (const [key, ts] of this.messageTimestamps) {
      let newest = msgCutoff;
      for (const t of ts) if (t > newest) newest = t;
      if (newest <= msgCutoff) this.messageTimestamps.delete(key);
    }
    const joinCutoff = nowMs - JOIN_KEEP_MS;
    for (const [key, ts] of this.joinTimestamps) {
      let newest = joinCutoff;
      for (const t of ts) if (t > newest) newest = t;
      if (newest <= joinCutoff) this.joinTimestamps.delete(key);
    }
  }

  /**
   * Checks whether the given message ID was already actioned within the dedup window.
   * Prunes stale entries older than DEDUP_WINDOW_MS.
   */
  isDuplicateMessage(messageId: string, nowMs: number): boolean {
    // Prune stale entries first
    for (const [id, ts] of this.actionedMessages) {
      if (nowMs - ts >= DEDUP_WINDOW_MS) this.actionedMessages.delete(id);
    }
    const recorded = this.actionedMessages.get(messageId);
    return recorded !== undefined && nowMs - recorded < DEDUP_WINDOW_MS;
  }

  /** Marks a message ID as actioned so it won't trigger duplicate automod actions. */
  recordAction(messageId: string, nowMs: number): void {
    this.actionedMessages.set(messageId, nowMs);
  }

  /**
   * Seeds a historical join timestamp for a guild.
   * The timestamp is kept for `keepMs` so it falls within the current
   * anti-raid window and contributes to detection when new joins arrive.
   */
  seedJoins(guildId: string, timestamp: number, keepMs: number): void {
    const previous = this.joinTimestamps.get(guildId) ?? [];
    this.joinTimestamps.set(guildId, [...previous, timestamp]);
    // Pruning is deferred to the next recordJoin call so the seeded
    // timestamp stays alive for the full keepMs window.
  }

  /**
   * Seeds message timestamps from automod event records for anti-spam
   * bootstrap resilience. Applies pruneTimestamps so stale entries are
   * removed on startup.
   */
  seedMessages(events: AutomodEventRow[]): void {
    for (const e of events) {
      const key = `${e.guild_id}:${e.channel_id}:${e.user_id}`;
      const previous = this.messageTimestamps.get(key) ?? [];
      const pruned = pruneTimestamps([...previous, e.created_at], Date.now(), SEED_MESSAGE_KEEP_MS);
      if (pruned.length === 0) this.messageTimestamps.delete(key);
      else this.messageTimestamps.set(key, pruned);
    }
  }

  /**
   * Populates in-memory state from recent automod cases stored in the database.
   * Only cases of automod types within the last BOOTSTRAP_LOOKBACK_MS are used.
   * Returns true if any state was seeded.
   */
  bootstrap(cases: readonly CaseRow[]): boolean {
    let seeded = false;
    for (const c of cases) {
      if (c.created_at < Date.now() - BOOTSTRAP_LOOKBACK_MS) continue;
      if (isRaidCase(c.type)) {
        seeded = true;
        this.seedJoins(c.guild_id, c.created_at, JOIN_KEEP_MS);
      }
    }
    return seeded;
  }
}

/* ── helpers ─────────────────────────────────────────────────────────────── */

function isRaidCase(type: string): boolean {
  return (
    type === 'automod_ban' ||
    type === 'automod_kick' ||
    type === 'automod_timeout' ||
    type === 'automod_delete'
  );
}

/**
 * Bootstraps the given AutomodState with recent automod cases from the DB.
 * Logs errors but never throws so bot startup is not blocked.
 */
export function bootstrapAutomodState(state: AutomodState, ctx: AppContext, guildId: string): boolean {
  if (!ctx.db?.prepare) {
    return false;
  }
  try {
    const cases = ctx.db
      .prepare('SELECT * FROM cases WHERE guild_id = ? AND type IN (?, ?, ?, ?) ORDER BY id DESC LIMIT 50')
      .all(
        guildId,
        'automod_ban',
        'automod_kick',
        'automod_timeout',
        'automod_delete',
      ) as CaseRow[];
    const raidSeeded = state.bootstrap(cases);

    // Also bootstrap anti-spam from automod_events.
    try {
      const events = getRecentAutomodEvents(ctx, guildId);
      if (events.length > 0) {
        state.seedMessages(events);
      }
    } catch {
      // automod_events table may be missing in older schemas; ignore.
    }

    return raidSeeded;
  } catch (error) {
    console.error('Failed to bootstrap automod state:', error);
    return false;
  }
}
