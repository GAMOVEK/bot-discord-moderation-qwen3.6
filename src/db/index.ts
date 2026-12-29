import Database, { type Statement } from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type DB = InstanceType<typeof Database>;

export const SCHEMA_VERSION = 9;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS guild_settings (
  guild_id TEXT PRIMARY KEY,
  modlog_channel_id TEXT,
  message_log_enabled INTEGER NOT NULL DEFAULT 0,
  message_log_channel_id TEXT,
  automod_enabled INTEGER NOT NULL DEFAULT 0,
  anti_spam_enabled INTEGER NOT NULL DEFAULT 0,
  anti_spam_max INTEGER NOT NULL DEFAULT 5,
  anti_spam_window_s INTEGER NOT NULL DEFAULT 10,
  anti_spam_action TEXT NOT NULL DEFAULT 'timeout' CHECK (anti_spam_action IN ('delete', 'timeout', 'kick', 'ban')),
  anti_spam_duration_s INTEGER NOT NULL DEFAULT 600,
  anti_links_enabled INTEGER NOT NULL DEFAULT 0,
  anti_links_action TEXT NOT NULL DEFAULT 'delete' CHECK (anti_links_action IN ('delete', 'timeout', 'kick', 'ban')),
  anti_mentions_enabled INTEGER NOT NULL DEFAULT 0,
  anti_mentions_max INTEGER NOT NULL DEFAULT 10,
  anti_mentions_action TEXT NOT NULL DEFAULT 'delete' CHECK (anti_mentions_action IN ('delete', 'timeout', 'kick', 'ban')),
  anti_raid_enabled INTEGER NOT NULL DEFAULT 0,
  anti_raid_joins_per_min INTEGER NOT NULL DEFAULT 10,
  anti_raid_action TEXT NOT NULL DEFAULT 'kick' CHECK (anti_raid_action IN ('delete', 'timeout', 'kick', 'ban'))
);

CREATE TABLE IF NOT EXISTS cases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('ban', 'kick', 'timeout', 'untimeout', 'mute', 'unmute', 'warn', 'clear', 'clear_warnings', 'automod_timeout', 'automod_kick', 'automod_ban', 'automod_delete')),
  user_id TEXT NOT NULL,
  moderator_id TEXT NOT NULL,
  channel_id TEXT,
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
  case_id INTEGER NOT NULL UNIQUE REFERENCES cases (id),
  reason TEXT,
  created_at INTEGER NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);
CREATE INDEX IF NOT EXISTS idx_warnings_user ON warnings (guild_id, user_id, active);
CREATE INDEX IF NOT EXISTS idx_cases_type ON cases (guild_id, type);
CREATE INDEX IF NOT EXISTS idx_cases_created_at ON cases (guild_id, created_at);

CREATE TABLE IF NOT EXISTS automod_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  kind TEXT NOT NULL DEFAULT 'message'
);
CREATE INDEX IF NOT EXISTS idx_automod_events_guild ON automod_events (guild_id, created_at);
CREATE INDEX IF NOT EXISTS idx_automod_events_guild_user ON automod_events (guild_id, user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS mute_overwrite_snapshots (
  guild_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  overwrite_json TEXT NOT NULL,
  PRIMARY KEY (guild_id, channel_id)
);

CREATE TABLE IF NOT EXISTS muted_members (
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  muted_at INTEGER NOT NULL,
  status TEXT CHECK (status IS NULL OR status IN ('active', 'mutating', 'restoring', 'restore_failed', 'rollback_failed')),
  PRIMARY KEY (guild_id, user_id)
);

CREATE TABLE IF NOT EXISTS migrations (
  version INTEGER PRIMARY KEY,
  applied_at INTEGER NOT NULL
);
`;

/**
 * Runs schema creation and any pending migrations.
 * Returns the applied version (or 0 if no migration was needed).
 */
export function ensureSchema(db: DB): number {
  db.exec(SCHEMA);
  return runMigrations(db);
}

/** Runs any pending migrations and returns the new version, or 0 if none applied. */
function runMigrations(db: DB): number {
  const currentVersion = db.prepare('SELECT version FROM migrations ORDER BY version DESC LIMIT 1').get() as
    | { version: number }
    | undefined;
  const version = currentVersion?.version ?? 0;

  if (version >= SCHEMA_VERSION) return 0;

  // Migration 0 → 1: create automod_events table.
  if (version < 1) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS automod_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_automod_events_guild ON automod_events (guild_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_automod_events_guild_user ON automod_events (guild_id, user_id, created_at DESC);
    `);
  }

  // Migration 1 → 2: add channel_id column to cases table.
  if (version < 2) {
    const hasChannelId = db
      .prepare('PRAGMA table_info(cases)')
      .all() as { name: string }[];
    if (!hasChannelId.some((c) => c.name === 'channel_id')) {
      db.exec('ALTER TABLE cases ADD COLUMN channel_id TEXT');
    }
  }

  // Migration 2 → 3: add 'clear_warnings' to the cases type CHECK constraint.
  // SQLite cannot ALTER a CHECK constraint, so the table is rebuilt.
  // The rebuild runs inside one explicit transaction so a failure at any
  // step (create/copy/drop/rename) rolls back completely: the old table
  // and its rows survive and the recorded version stays at 2, making the
  // migration safely retryable. The foreign_keys pragma must be toggled
  // outside the transaction (SQLite ignores it inside), and is restored
  // in a finally block so a failed migration never leaves FKs disabled.
  // warnings.case_id is restored by the rename.
  if (version < 3) {
    const table = db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'cases'")
      .get() as { sql: string } | undefined;
    if (table && !table.sql.includes('clear_warnings')) {
      db.pragma('foreign_keys = OFF');
      try {
        db.transaction(() => {
          // Recovery: an earlier non-atomic rebuild interrupted mid-way may
          // have left the temp table behind. Drop it before re-creating so
          // CREATE TABLE cannot fail on the stale artifact.
          db.exec('DROP TABLE IF EXISTS cases_new');
          db.exec(`
            CREATE TABLE cases_new (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              guild_id TEXT NOT NULL,
              type TEXT NOT NULL CHECK (type IN ('ban', 'kick', 'timeout', 'untimeout', 'mute', 'unmute', 'warn', 'clear', 'clear_warnings', 'automod_timeout', 'automod_kick', 'automod_ban', 'automod_delete')),
              user_id TEXT NOT NULL,
              moderator_id TEXT NOT NULL,
              channel_id TEXT,
              reason TEXT,
              duration_s INTEGER,
              created_at INTEGER NOT NULL
            );
            INSERT INTO cases_new SELECT id, guild_id, type, user_id, moderator_id, channel_id, reason, duration_s, created_at FROM cases;
            DROP TABLE cases;
            ALTER TABLE cases_new RENAME TO cases;
            CREATE INDEX IF NOT EXISTS idx_cases_guild ON cases (guild_id, id);
            CREATE INDEX IF NOT EXISTS idx_cases_user ON cases (guild_id, user_id);
            CREATE INDEX IF NOT EXISTS idx_cases_type ON cases (guild_id, type);
            CREATE INDEX IF NOT EXISTS idx_cases_created_at ON cases (guild_id, created_at);
          `);
        })();
      } finally {
        db.pragma('foreign_keys = ON');
      }
    }
  }

  // Migration 3 → 4: add message log columns to guild_settings.
  if (version < 4) {
    const cols = db
      .prepare('PRAGMA table_info(guild_settings)')
      .all() as { name: string }[];
    if (!cols.some((c) => c.name === 'message_log_enabled')) {
      db.exec('ALTER TABLE guild_settings ADD COLUMN message_log_enabled INTEGER NOT NULL DEFAULT 0');
    }
    if (!cols.some((c) => c.name === 'message_log_channel_id')) {
      db.exec('ALTER TABLE guild_settings ADD COLUMN message_log_channel_id TEXT');
    }
  }

  // Migration 4 → 5: add kind column to automod_events.
  // 'message' = anti-spam message event; 'join' = real GuildMemberAdd event.
  // Existing rows default to 'message', which keeps anti-spam bootstrap intact.
  if (version < 5) {
    const cols = db
      .prepare('PRAGMA table_info(automod_events)')
      .all() as { name: string }[];
    if (cols.length > 0 && !cols.some((c) => c.name === 'kind')) {
      db.exec("ALTER TABLE automod_events ADD COLUMN kind TEXT NOT NULL DEFAULT 'message'");
    }
  }

  if (version < 6) {
    // v5→v6: mute overwrite snapshot table (T78).
    // SCHEMA already creates it via CREATE TABLE IF NOT EXISTS, so this
    // step exists to bump the recorded version on pre-existing databases.
    db.exec(`
      CREATE TABLE IF NOT EXISTS mute_overwrite_snapshots (
        guild_id TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        overwrite_json TEXT NOT NULL,
        PRIMARY KEY (guild_id, channel_id)
      );
    `);
  }

  if (version < 7) {
    // v6→v7: muted_members tracking table.
    // Records every member currently holding the Muted role so removeMute
    // only restores channel overwrites once the last muted member is unmuted.
    db.exec(`
      CREATE TABLE IF NOT EXISTS muted_members (
        guild_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        muted_at INTEGER NOT NULL,
        PRIMARY KEY (guild_id, user_id)
      );
    `);
  }

  if (version < 8) {
    // v7→v8: status column on muted_members (V12 Defect D).
    // NULL = known-muted (backward compatible with pre-v8 rows);
    // 'active' = mute applied / in flight; 'rollback_failed' = a rollback
    // partially failed and the row must be reconciled before deletion.
    const cols = db.prepare('PRAGMA table_info(muted_members)').all() as { name: string }[];
    if (cols.length > 0 && !cols.some((c) => c.name === 'status')) {
      db.exec('ALTER TABLE muted_members ADD COLUMN status TEXT');
    }
  }

  if (version < 9) {
    // v8→v9: CHECK constraint on muted_members.status with the in-flight
    // operation statuses (V14): 'mutating' (mute role/overwrite application
    // in progress), 'restoring' (unmute overwrite restoration in progress),
    // 'restore_failed' (restoration partially failed, needs reconciliation).
    // SQLite cannot ALTER a CHECK constraint, so the table is rebuilt (same
    // pattern as migration 2→3). Existing values (NULL, 'active',
    // 'rollback_failed') all remain valid and are preserved as-is.
    // muted_members has no secondary indexes, so none need recreating.
    const table = db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'muted_members'")
      .get() as { sql: string } | undefined;
    if (table && !table.sql.includes('mutating')) {
      // The rebuild runs inside one explicit transaction so a failure at any
      // step (create/copy/drop/rename) rolls back completely: the old table
      // and its rows survive and the recorded version stays at 8, making the
      // migration safely retryable. The foreign_keys pragma must be toggled
      // outside the transaction (SQLite ignores it inside), and is restored
      // in a finally block so a failed migration never leaves FKs disabled.
      db.pragma('foreign_keys = OFF');
      try {
        db.transaction(() => {
          // Recovery: an earlier non-atomic rebuild interrupted mid-way may
          // have left the temp table behind. Drop it before re-creating so
          // CREATE TABLE cannot fail on the stale artifact.
          db.exec('DROP TABLE IF EXISTS muted_members_new');
          db.exec(`
            CREATE TABLE muted_members_new (
              guild_id TEXT NOT NULL,
              user_id TEXT NOT NULL,
              muted_at INTEGER NOT NULL,
              status TEXT CHECK (status IS NULL OR status IN ('active', 'mutating', 'restoring', 'restore_failed', 'rollback_failed')),
              PRIMARY KEY (guild_id, user_id)
            );
            INSERT INTO muted_members_new SELECT guild_id, user_id, muted_at, status FROM muted_members;
            DROP TABLE muted_members;
            ALTER TABLE muted_members_new RENAME TO muted_members;
          `);
        })();
      } finally {
        db.pragma('foreign_keys = ON');
      }
    }
  }

  // Record the final schema version (INSERT OR IGNORE handles idempotency).
  db.prepare('INSERT OR IGNORE INTO migrations (version, applied_at) VALUES (?, ?)').run(SCHEMA_VERSION, Date.now());
  return SCHEMA_VERSION;
}

/** Typed prepared-statement cache keyed by SQL string. */
export interface StatementCache {
  get(sql: string): Statement;
}

/** Creates a cache that compiles and memoizes prepared statements per database instance. */
export function createStatementCache(db: DB): StatementCache {
  const cache = new Map<string, Statement>();
  return {
    get(sql: string): Statement {
      let stmt = cache.get(sql);
      if (!stmt) {
        stmt = db.prepare(sql);
        cache.set(sql, stmt);
      }
      return stmt;
    },
  };
}

/** Returns a fresh statement cache for a given database instance. */
export function createDatabaseCache(db: DB): { statements: StatementCache } {
  return { statements: createStatementCache(db) };
}

export type DatabaseCache = ReturnType<typeof createDatabaseCache>;

/** Opens and configures the SQLite database with performance optimizations. */
export function openDatabase(path: string): { db: DB; cache: DatabaseCache } {
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true });
  }
  const db = new Database(path);

  // auto_vacuum must be INCREMENTAL (2) for incremental_vacuum to reclaim pages.
  // On existing databases the mode change only takes effect after a VACUUM,
  // so run one when the stored mode is not yet 2. Set before ensureSchema so
  // new databases get the mode from the start.
  if ((db.pragma('auto_vacuum', { simple: true }) as number) !== 2) {
    db.pragma('auto_vacuum = 2');
    db.exec('VACUUM');
  }

  // WAL mode: enables concurrent reads/writes and faster writes.
  db.pragma('journal_mode = WAL');
  // Enable foreign key constraints.
  db.pragma('foreign_keys = ON');
  // Create schema and run migrations.
  ensureSchema(db);

  // Additional performance pragmas for a moderation bot with many guilds.
  // Incremental vacuum: free disk space gradually.
  db.pragma('incremental_vacuum = 100');
  // Cache size: -2000 = 2 MB (adjust based on available RAM).
  db.pragma('cache_size = -2000');
  // NORMAL sync: safe for WAL mode; balances durability and performance.
  // OFF risks data corruption on power loss; NORMAL flushes at checkpoints.
  db.pragma('synchronous = NORMAL');
  // busy_timeout: wait up to 5s on SQLITE_BUSY instead of throwing.
  db.pragma('busy_timeout = 5000');

  const cache = createDatabaseCache(db);
  return { db, cache };
}
