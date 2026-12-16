import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type DB = Database.Database;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS guild_settings (
  guild_id TEXT PRIMARY KEY,
  modlog_channel_id TEXT,
  automod_enabled INTEGER NOT NULL DEFAULT 0,
  anti_spam_enabled INTEGER NOT NULL DEFAULT 0,
  anti_spam_max INTEGER NOT NULL DEFAULT 5,
  anti_spam_window_s INTEGER NOT NULL DEFAULT 10,
  anti_spam_action TEXT NOT NULL DEFAULT 'timeout',
  anti_spam_duration_s INTEGER NOT NULL DEFAULT 600,
  anti_links_enabled INTEGER NOT NULL DEFAULT 0,
  anti_links_action TEXT NOT NULL DEFAULT 'delete',
  anti_mentions_enabled INTEGER NOT NULL DEFAULT 0,
  anti_mentions_max INTEGER NOT NULL DEFAULT 10,
  anti_mentions_action TEXT NOT NULL DEFAULT 'delete',
  anti_raid_enabled INTEGER NOT NULL DEFAULT 0,
  anti_raid_joins_per_min INTEGER NOT NULL DEFAULT 10,
  anti_raid_action TEXT NOT NULL DEFAULT 'kick'
);

CREATE TABLE IF NOT EXISTS cases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  type TEXT NOT NULL,
  user_id TEXT NOT NULL,
  moderator_id TEXT NOT NULL,
  reason TEXT,
  duration_s INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cases_guild ON cases (guild_id, id);
CREATE INDEX IF NOT EXISTS idx_cases_user ON cases (guild_id, user_id);

CREATE TABLE IF NOT EXISTS warnings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  case_id INTEGER NOT NULL REFERENCES cases (id),
  reason TEXT,
  created_at INTEGER NOT NULL,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_warnings_user ON warnings (guild_id, user_id, active);
`;

export function openDatabase(path: string): DB {
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true });
  }
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  return db;
}