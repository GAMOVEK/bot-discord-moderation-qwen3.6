import type { AppContext } from '../context.js';

/** Event kind: 'message' = anti-spam message event, 'join' = real GuildMemberAdd. */
export type AutomodEventKind = 'message' | 'join';

export interface AutomodEventRow {
  guild_id: string;
  channel_id: string;
  user_id: string;
  created_at: number;
  kind: AutomodEventKind;
}

/** Maximum age in milliseconds for automod event records (1 hour). */
const AUTOMOD_EVENT_KEEP_MS = 60 * 60 * 1000;
/** Maximum number of cases to retain per guild before pruning. */
const MAX_CASES_PER_GUILD = 500;
/** Maximum number of inactive warnings to retain before pruning. */
const MAX_INACTIVE_WARNINGS = 1000;

/** Records an automod event. kind defaults to 'message' (anti-spam); pass 'join'
 *  only for genuine GuildMemberAdd events so they are not confused with sanctions. */
export function recordAutomodEvent(
  ctx: AppContext,
  guildId: string,
  channelId: string,
  userId: string,
  kind: AutomodEventKind = 'message',
): void {
  ctx.db
    .prepare('INSERT INTO automod_events (guild_id, channel_id, user_id, created_at, kind) VALUES (?, ?, ?, ?, ?)')
    .run(guildId, channelId, userId, Date.now(), kind);
}

/**
 * Retrieves recent automod events of the given kind for a guild, within the
 * keep window, for bootstrap. Defaults to 'message' events (anti-spam).
 */
export function getRecentAutomodEvents(
  ctx: AppContext,
  guildId: string,
  kind: AutomodEventKind = 'message',
): AutomodEventRow[] {
  const cutoff = Date.now() - AUTOMOD_EVENT_KEEP_MS;
  return ctx.db
    .prepare(
      'SELECT guild_id, channel_id, user_id, created_at, kind FROM automod_events WHERE guild_id = ? AND kind = ? AND created_at > ? ORDER BY created_at DESC LIMIT 2000',
    )
    .all(guildId, kind, cutoff) as AutomodEventRow[];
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
 * Cases with active warnings (active = 1) are never pruned, so warnings stay
 * visible via their case. Inactive warnings referencing pruned cases are
 * deleted first: the FK has no ON DELETE CASCADE, so deleting a case with
 * warnings would fail otherwise.
 * Returns the number of case rows removed.
 */
export function pruneOldCases(ctx: AppContext, guildId: string, maxCases: number = MAX_CASES_PER_GUILD): number {
  return ctx.db.transaction((guildId: string, maxCases: number): number => {
    const count = ctx.db
      .prepare('SELECT COUNT(*) AS n FROM cases WHERE guild_id = ?')
      .get(guildId) as { n: number };
    if (count.n <= maxCases) return 0;
    const toDelete = count.n - maxCases;
    const oldIds = ctx.db
      .prepare(
        'SELECT id FROM cases WHERE guild_id = ? AND id NOT IN (SELECT case_id FROM warnings WHERE active = 1) ORDER BY id ASC LIMIT ?',
      )
      .all(guildId, toDelete) as { id: number }[];
    if (oldIds.length === 0) return 0;
    const placeholders = oldIds.map(() => '?').join(', ');
    const args = oldIds.map((row) => row.id);
    ctx.db.prepare(`DELETE FROM warnings WHERE case_id IN (${placeholders})`).run(...args);
    const info = ctx.db.prepare(`DELETE FROM cases WHERE id IN (${placeholders})`).run(...args);
    return info.changes;
  })(guildId, maxCases);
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
  const guildIds = ctx.db
    .prepare('SELECT DISTINCT guild_id FROM cases')
    .all() as { guild_id: string }[];
  let cases = 0;
  let warnings = 0;
  for (const { guild_id } of guildIds) {
    // Warnings must be pruned BEFORE cases: pruneOldCases deletes warnings
    // attached to pruned cases, which would otherwise drop the inactive
    // count below the limit and make pruneInactiveWarnings a no-op.
    warnings += pruneInactiveWarnings(ctx, guild_id);
    cases += pruneOldCases(ctx, guild_id);
  }
  return { automodEvents: events, cases, warnings };
}
