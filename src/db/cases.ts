import type { DB } from './index.js';

export const CASE_TYPES = [
  'ban',
  'kick',
  'timeout',
  'untimeout',
  'mute',
  'unmute',
  'warn',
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
  reason?: string | null;
  durationS?: number | null;
}

export function createCase(db: DB, input: NewCase): number {
  const info = db
    .prepare(
      'INSERT INTO cases (guild_id, type, user_id, moderator_id, reason, duration_s, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run(
      input.guildId,
      input.type,
      input.userId,
      input.moderatorId,
      input.reason ?? null,
      input.durationS ?? null,
      Date.now(),
    );
  return Number(info.lastInsertRowid);
}

export function getCase(db: DB, guildId: string, id: number): CaseRow | undefined {
  return db
    .prepare('SELECT * FROM cases WHERE guild_id = ? AND id = ?')
    .get(guildId, id) as CaseRow | undefined;
}

export function listRecentCases(db: DB, guildId: string, limit: number): CaseRow[] {
  return db
    .prepare('SELECT * FROM cases WHERE guild_id = ? ORDER BY id DESC LIMIT ?')
    .all(guildId, limit) as CaseRow[];
}

export function addWarning(db: DB, guildId: string, userId: string, caseId: number, reason: string | null): number {
  const info = db
    .prepare('INSERT INTO warnings (guild_id, user_id, case_id, reason, created_at, active) VALUES (?, ?, ?, ?, ?, 1)')
    .run(guildId, userId, caseId, reason, Date.now());
  return Number(info.lastInsertRowid);
}

export function listActiveWarnings(db: DB, guildId: string, userId: string): WarningRow[] {
  return db
    .prepare('SELECT * FROM warnings WHERE guild_id = ? AND user_id = ? AND active = 1 ORDER BY id')
    .all(guildId, userId) as WarningRow[];
}

export function countActiveWarnings(db: DB, guildId: string, userId: string): number {
  const row = db
    .prepare('SELECT COUNT(*) AS n FROM warnings WHERE guild_id = ? AND user_id = ? AND active = 1')
    .get(guildId, userId) as { n: number };
  return row.n;
}

export function clearWarnings(db: DB, guildId: string, userId: string): number {
  const info = db
    .prepare('UPDATE warnings SET active = 0 WHERE guild_id = ? AND user_id = ? AND active = 1')
    .run(guildId, userId);
  return info.changes;
}