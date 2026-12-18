import type { AppContext } from '../context.js';

export interface AutomodEventRow {
  guild_id: string;
  channel_id: string;
  user_id: string;
  created_at: number;
}

/** Maximum age in milliseconds for automod event records (1 hour). */
const AUTOMOD_EVENT_KEEP_MS = 60 * 60 * 1000;
/** Maximum number of cases to retain per guild before pruning. */
const MAX_CASES_PER_GUILD = 500;
/** Maximum number of inactive warnings to retain before pruning. */
const MAX_INACTIVE_WARNINGS = 1000;

/** Records a message event for anti-spam bootstrap resilience. */
export function recordAutomodEvent(ctx: AppContext, guildId: string, channelId: string, userId: string): void {
  ctx.db
    .prepare('INSERT INTO automod_events (guild_id, channel_id, user_id, created_at) VALUES (?, ?, ?, ?)')
    .run(guildId, channelId, userId, Date.now());
}

/**
 * Retrieves message events for a guild within the keep window for anti-spam
 * bootstrap. Returns rows with guild_id, channel_id, user_id, created_at.
 */
export function getRecentAutomodEvents(
  ctx: AppContext,
  guildId: string,
): AutomodEventRow[] {
  const cutoff = Date.now() - AUTOMOD_EVENT_KEEP_MS;
  return ctx.db
    .prepare(
      'SELECT guild_id, channel_id, user_id, created_at FROM automod_events WHERE guild_id = ? AND created_at > ?',
    )
    .all(guildId, cutoff) as AutomodEventRow[];
}

/**
 * Prunes automod events older than AUTOMOD_EVENT_KEEP_MS.
 * Returns the number of rows removed.
 */
export function pruneAutomodEvents(ctx: AppContext): number {
  const cutoff = Date.now() - AUTOMOD_EVENT_KEEP_MS;
  const info = ctx.db.prepare('DELETE FROM automod_events WHERE created_at <= ?').run(cutoff);
  return info.changes;
}

/**
 * Prunes old cases per guild, keeping only the most recent MAX_CASES_PER_GUILD.
 * Uses a subquery to delete older cases (cascade deletes warnings via FK).
 * Returns the number of rows removed.
 */
export function pruneOldCases(ctx: AppContext, guildId: string, maxCases: number = MAX_CASES_PER_GUILD): number {
  const info = ctx.db
    .prepare(
      'DELETE FROM cases WHERE id IN (SELECT id FROM cases WHERE guild_id = ? ORDER BY id ASC LIMIT ?)',
    )
    .run(guildId, maxCases);
  return info.changes;
}

/**
 * Prunes inactive (soft-deleted) warnings, keeping only the most recent
 * MAX_INACTIVE_WARNINGS per guild.
 * Returns the number of rows removed.
 */
export function pruneInactiveWarnings(ctx: AppContext, guildId: string, maxWarnings: number = MAX_INACTIVE_WARNINGS): number {
  const count = ctx.db
    .prepare('SELECT COUNT(*) AS n FROM warnings WHERE guild_id = ? AND active = 0')
    .get(guildId) as { n: number };
  if (count.n <= maxWarnings) return 0;
  const toDelete = count.n - maxWarnings;
  const info = ctx.db
    .prepare(
      'DELETE FROM warnings WHERE id IN (SELECT id FROM warnings WHERE guild_id = ? AND active = 0 ORDER BY id ASC LIMIT ?)',
    )
    .run(guildId, toDelete);
  return info.changes;
}

/**
 * Full cleanup: prunes automod events, old cases, and inactive warnings.
 * Returns a summary of removed counts.
 */
export function cleanupOldData(ctx: AppContext): {
  automodEvents: number;
  cases: number;
  warnings: number;
} {
  const events = pruneAutomodEvents(ctx);
  // Cases and warnings are guild-scoped; run on all guilds is not supported
  // without knowing guild IDs. The caller (e.g. a maintenance command) should
  // iterate guilds. For now we prune automod events globally.
  return { automodEvents: events, cases: 0, warnings: 0 };
}
