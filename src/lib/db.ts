import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type CaseType = 'warn' | 'timeout' | 'kick' | 'ban' | 'unban' | 'automod_timeout';

export interface ModerationCase {
  id: number;
  guildId: string;
  type: CaseType;
  userId: string;
  moderatorId: string;
  reason: string | null;
  createdAt: number;
}

export interface NewCase {
  guildId: string;
  type: CaseType;
  userId: string;
  moderatorId: string;
  reason: string | null;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS cases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  type TEXT NOT NULL,
  user_id TEXT NOT NULL,
  moderator_id TEXT NOT NULL,
  reason TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cases_guild_user ON cases (guild_id, user_id, created_at);

CREATE TABLE IF NOT EXISTS guild_settings (
  guild_id TEXT PRIMARY KEY,
  modlog_channel_id TEXT
);
`;

function asNumber(value: unknown): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'bigint') return Number(value);
  throw new Error(`Expected a numeric SQLite value, got ${typeof value}`);
}

function rowToCase(row: Record<string, unknown>): ModerationCase {
  return {
    id: asNumber(row['id']),
    guildId: String(row['guild_id']),
    type: String(row['type']) as CaseType,
    userId: String(row['user_id']),
    moderatorId: String(row['moderator_id']),
    reason: row['reason'] === null ? null : String(row['reason']),
    createdAt: asNumber(row['created_at']),
  };
}

/** SQLite persistence for moderation cases and per-guild settings (node:sqlite, synchronous). */
export class ModerationStore {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    const dir = dirname(dbPath);
    if (dir !== '' && dir !== '.') {
      mkdirSync(dir, { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec(SCHEMA);
  }

  addCase(input: NewCase): ModerationCase {
    const createdAt = Date.now();
    const result = this.db
      .prepare('INSERT INTO cases (guild_id, type, user_id, moderator_id, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(input.guildId, input.type, input.userId, input.moderatorId, input.reason, createdAt);
    return {
      id: asNumber(result.lastInsertRowid),
      guildId: input.guildId,
      type: input.type,
      userId: input.userId,
      moderatorId: input.moderatorId,
      reason: input.reason,
      createdAt,
    };
  }

  /** Cases for one user in one guild, newest first, capped at `limit`, optionally filtered by type. */
  listCases(guildId: string, userId: string, limit = 10, type?: CaseType): ModerationCase[] {
    const sql = type === undefined
      ? 'SELECT * FROM cases WHERE guild_id = ? AND user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?'
      : 'SELECT * FROM cases WHERE guild_id = ? AND user_id = ? AND type = ? ORDER BY created_at DESC, id DESC LIMIT ?';
    const rows = type === undefined
      ? this.db.prepare(sql).all(guildId, userId, limit)
      : this.db.prepare(sql).all(guildId, userId, type, limit);
    return rows.map(rowToCase);
  }

  /** Number of cases for one user in one guild, optionally filtered by type. */
  countCases(guildId: string, userId: string, type?: CaseType): number {
    const sql = type === undefined
      ? 'SELECT COUNT(*) AS n FROM cases WHERE guild_id = ? AND user_id = ?'
      : 'SELECT COUNT(*) AS n FROM cases WHERE guild_id = ? AND user_id = ? AND type = ?';
    const row = type === undefined
      ? this.db.prepare(sql).get(guildId, userId)
      : this.db.prepare(sql).get(guildId, userId, type);
    return row === undefined ? 0 : asNumber(row['n']);
  }

  /** Point (or clear, with null) the moderation log channel of a guild. */
  setModlogChannel(guildId: string, channelId: string | null): void {
    this.db
      .prepare(
        'INSERT INTO guild_settings (guild_id, modlog_channel_id) VALUES (?, ?) ' +
          'ON CONFLICT(guild_id) DO UPDATE SET modlog_channel_id = excluded.modlog_channel_id',
      )
      .run(guildId, channelId);
  }

  getModlogChannel(guildId: string): string | null {
    const row = this.db.prepare('SELECT modlog_channel_id FROM guild_settings WHERE guild_id = ?').get(guildId);
    if (row === undefined || row['modlog_channel_id'] === null) return null;
    return String(row['modlog_channel_id']);
  }

  close(): void {
    this.db.close();
  }
}