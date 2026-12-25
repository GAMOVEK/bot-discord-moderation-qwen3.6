import type { AppContext } from '../context.js';

export const CASE_TYPES = [
  'ban',
  'kick',
  'timeout',
  'untimeout',
  'mute',
  'unmute',
  'warn',
  'clear',
  'clear_warnings',
  'automod_timeout',
  'automod_kick',
  'automod_ban',
  'automod_delete',
] as const;
export type CaseType = (typeof CASE_TYPES)[number];

export interface CaseRow {
  id: number;
  guild_id: string;
  type: CaseType;
  user_id: string;
  moderator_id: string;
  channel_id: string | null;
  reason: string | null;
  duration_s: number | null;
  created_at: number;
}

export interface WarningRow {
  id: number;
  guild_id: string;
  user_id: string;
  case_id: number;
  reason: string | null;
  created_at: number;
}

export interface NewCase {
  guildId: string;
  type: CaseType;
  userId: string;
  moderatorId: string;
  channelId?: string | null;
  reason?: string | null;
  durationS?: number | null;
}

export function createCase(ctx: AppContext, input: NewCase): number {
  const info = ctx.db
    .prepare(
      'INSERT INTO cases (guild_id, type, user_id, moderator_id, channel_id, reason, duration_s, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run(
      input.guildId,
      input.type,
      input.userId,
      input.moderatorId,
      input.channelId ?? null,
      input.reason ?? null,
      input.durationS ?? null,
      Date.now(),
    );
  return Number(info.lastInsertRowid);
}

export function getCase(ctx: AppContext, guildId: string, id: number): CaseRow | undefined {
  return ctx.db
    .prepare('SELECT * FROM cases WHERE guild_id = ? AND id = ?')
    .get(guildId, id) as CaseRow | undefined;
}

/** Maximum number of cases returned by listRecentCases to prevent DoS. */
const MAX_CASES_LIMIT = 100;

export function listRecentCases(ctx: AppContext, guildId: string, limit: number): CaseRow[] {
  const bounded = Math.min(limit, MAX_CASES_LIMIT);
  return ctx.db
    .prepare('SELECT * FROM cases WHERE guild_id = ? ORDER BY id DESC LIMIT ?')
    .all(guildId, bounded) as CaseRow[];
}

export function addWarning(ctx: AppContext, guildId: string, userId: string, caseId: number, reason: string | null): number {
  const info = ctx.db
    .prepare('INSERT INTO warnings (guild_id, user_id, case_id, reason, created_at, active) VALUES (?, ?, ?, ?, ?, 1)')
    .run(guildId, userId, caseId, reason, Date.now());
  return Number(info.lastInsertRowid);
}

export function listActiveWarnings(ctx: AppContext, guildId: string, userId: string): WarningRow[] {
  return ctx.db
    .prepare('SELECT * FROM warnings WHERE guild_id = ? AND user_id = ? AND active = 1 ORDER BY id')
    .all(guildId, userId) as WarningRow[];
}

export function countActiveWarnings(ctx: AppContext, guildId: string, userId: string): number {
  const row = ctx.db
    .prepare('SELECT COUNT(*) AS n FROM warnings WHERE guild_id = ? AND user_id = ? AND active = 1')
    .get(guildId, userId) as { n: number };
  return row.n;
}

export function clearWarnings(ctx: AppContext, guildId: string, userId: string): number {
  const info = ctx.db
    .prepare('UPDATE warnings SET active = 0 WHERE guild_id = ? AND user_id = ? AND active = 1')
    .run(guildId, userId);
  return info.changes;
}
