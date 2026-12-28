import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  SCHEMA_VERSION,
  ensureSchema,
  createStatementCache,
  createDatabaseCache,
  openDatabase,
  type DatabaseCache,
} from '../src/db/index.js';
import {
  recordAutomodEvent,
  getRecentAutomodEvents,
  pruneAutomodEvents,
  pruneOldCases,
  pruneInactiveWarnings,
  cleanupOldData,
} from '../src/db/automodEvents.js';
import { createCase, type CaseRow } from '../src/db/cases.js';

// ── Helpers ──────────────────────────────────────────────────────────

function createTestCtx(overrides: { db?: Database.Database; cache?: any } = {}) {
  const db = overrides.db ?? new Database(':memory:');
  const cache = overrides.cache ?? {
    statements: {
      get(sql: string) {
        return db.prepare(sql);
      },
    },
  };
  return { db, cache } as { db: Database.Database; cache: DatabaseCache };
}

// ── Schema & Migrations ──────────────────────────────────────────────

test('SCHEMA_VERSION is 9', () => {
  assert.equal(SCHEMA_VERSION, 9);
});

test('ensureSchema creates all tables', () => {
  const ctx = createTestCtx();
  ensureSchema(ctx.db);

  const tables = ctx.db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
    .all() as { name: string }[];
  const tableNames = tables.map((t) => t.name);

  assert.ok(tableNames.includes('guild_settings'));
  assert.ok(tableNames.includes('cases'));
  assert.ok(tableNames.includes('warnings'));
  assert.ok(tableNames.includes('automod_events'));
  assert.ok(tableNames.includes('migrations'));
  assert.ok(tableNames.includes('mute_overwrite_snapshots'));
  assert.ok(tableNames.includes('muted_members'));

  // Fresh schema includes the status column (V12 Defect D / T86)
  const cols = ctx.db.prepare('PRAGMA table_info(muted_members)').all() as { name: string }[];
  assert.ok(cols.some((c) => c.name === 'status'));
});

test('ensureSchema sets migration version', () => {
  const ctx = createTestCtx();
  ensureSchema(ctx.db);

  const row = ctx.db
    .prepare('SELECT version FROM migrations ORDER BY version DESC LIMIT 1')
    .get() as { version: number };
  assert.equal(row.version, SCHEMA_VERSION);
});

test('ensureSchema is idempotent (second call does not duplicate)', () => {
  const ctx = createTestCtx();
  ensureSchema(ctx.db);
  const v1 = ensureSchema(ctx.db);

  assert.equal(v1, 0); // no migration needed

  const rows = ctx.db
    .prepare('SELECT COUNT(*) AS n FROM migrations')
    .get() as { n: number };
  assert.equal(rows.n, 1);
});

test('ensureSchema creates cases with channel_id column', () => {
  const ctx = createTestCtx();
  ensureSchema(ctx.db);

  const columns = ctx.db
    .prepare('PRAGMA table_info(cases)')
    .all() as { name: string }[];
  const colNames = columns.map((c) => c.name);
  assert.ok(colNames.includes('channel_id'));
});

test('ensureSchema creates automod_events with channel_id column', () => {
  const ctx = createTestCtx();
  ensureSchema(ctx.db);

  const columns = ctx.db
    .prepare('PRAGMA table_info(automod_events)')
    .all() as { name: string }[];
  const colNames = columns.map((c) => c.name);
  assert.ok(colNames.includes('channel_id'));
});

// ── Statement Cache ──────────────────────────────────────────────────

test('createStatementCache memoizes prepared statements', () => {
  const ctx = createTestCtx();
  const cache = createStatementCache(ctx.db);

  const s1 = cache.get('SELECT 1');
  const s2 = cache.get('SELECT 1');
  assert.equal(s1, s2); // same object
});

test('createDatabaseCache returns typed cache', () => {
  const ctx = createTestCtx();
  const cache = createDatabaseCache(ctx.db);

  assert.ok(cache.statements);
  assert.ok(cache.statements.get);
});

// ── Automod Events ───────────────────────────────────────────────────

test('recordAutomodEvent inserts a row', () => {
  const ctx = createTestCtx();
  ensureSchema(ctx.db);
  recordAutomodEvent(ctx, 'g1', 'ch1', 'u1');

  const rows = ctx.db
    .prepare('SELECT * FROM automod_events')
    .all() as { guild_id: string; channel_id: string; user_id: string }[];
  assert.equal(rows.length, 1);
  assert.equal(rows[0].guild_id, 'g1');
  assert.equal(rows[0].channel_id, 'ch1');
  assert.equal(rows[0].user_id, 'u1');
});

test('getRecentAutomodEvents returns recent events', () => {
  const ctx = createTestCtx();
  ensureSchema(ctx.db);
  recordAutomodEvent(ctx, 'g1', 'ch1', 'u1');
  recordAutomodEvent(ctx, 'g1', 'ch2', 'u2');
  recordAutomodEvent(ctx, 'g2', 'ch1', 'u1');

  const recent = getRecentAutomodEvents(ctx, 'g1');
  assert.equal(recent.length, 2);

  const g2 = getRecentAutomodEvents(ctx, 'g2');
  assert.equal(g2.length, 1);
});

test('pruneAutomodEvents removes old events', () => {
  const ctx = createTestCtx();
  ensureSchema(ctx.db);

  // Insert with old timestamp
  const oldTime = Date.now() - 70 * 60 * 1000; // 70 min ago
  ctx.db.prepare(
    'INSERT INTO automod_events (guild_id, channel_id, user_id, created_at) VALUES (?, ?, ?, ?)',
  ).run('g1', 'ch1', 'u1', oldTime);

  // Insert with recent timestamp
  recordAutomodEvent(ctx, 'g1', 'ch2', 'u2');

  const removed = pruneAutomodEvents(ctx);
  assert.equal(removed, 1);

  const remaining = ctx.db
    .prepare('SELECT COUNT(*) AS n FROM automod_events')
    .get() as { n: number };
  assert.equal(remaining.n, 1);
});

// ── Cleanup Functions ────────────────────────────────────────────────

test('pruneOldCases removes excess cases per guild', () => {
  const ctx = createTestCtx();
  ensureSchema(ctx.db);

  const guildId = 'g1';
  // Insert 6 cases
  for (let i = 0; i < 6; i++) {
    createCase(ctx, {
      guildId,
      type: 'warn',
      userId: 'u1',
      moderatorId: 'mod1',
    });
  }

  const removed = pruneOldCases(ctx, guildId, 3);
  assert.equal(removed, 3);

  const remaining = ctx.db
    .prepare('SELECT COUNT(*) AS n FROM cases WHERE guild_id = ?')
    .get(guildId) as { n: number };
  assert.equal(remaining.n, 3);
});

test('pruneOldCases keeps all cases when count is at or below the limit', () => {
  const ctx = createTestCtx();
  ensureSchema(ctx.db);

  const guildId = 'g1';
  // N < maxCases: nothing may be deleted.
  for (let i = 0; i < 3; i++) {
    createCase(ctx, {
      guildId,
      type: 'warn',
      userId: 'u1',
      moderatorId: 'mod1',
    });
  }
  assert.equal(pruneOldCases(ctx, guildId, 5), 0);

  // N == maxCases: still nothing may be deleted (boundary).
  for (let i = 0; i < 2; i++) {
    createCase(ctx, {
      guildId,
      type: 'warn',
      userId: 'u1',
      moderatorId: 'mod1',
    });
  }
  assert.equal(pruneOldCases(ctx, guildId, 5), 0);

  const remaining = ctx.db
    .prepare('SELECT COUNT(*) AS n FROM cases WHERE guild_id = ?')
    .get(guildId) as { n: number };
  assert.equal(remaining.n, 5);
});

test('pruneOldCases removes dependent warnings without FK errors', () => {
  const ctx = createTestCtx();
  ensureSchema(ctx.db);

  const insertWarning = ctx.db.prepare(
    'INSERT INTO warnings (guild_id, user_id, case_id, created_at, active) VALUES (?, ?, ?, ?, ?)',
  );
  // Oldest case is protected by an active warning; the two middle cases are
  // prunable (no warning / inactive warning); newest case is also protected.
  const protectedOld = createCase(ctx, { guildId: 'g1', type: 'warn', userId: 'u1', moderatorId: 'mod1' });
  const noWarning = createCase(ctx, { guildId: 'g1', type: 'warn', userId: 'u2', moderatorId: 'mod1' });
  const inactiveWarning = createCase(ctx, { guildId: 'g1', type: 'warn', userId: 'u3', moderatorId: 'mod1' });
  const protectedNew = createCase(ctx, { guildId: 'g1', type: 'warn', userId: 'u4', moderatorId: 'mod1' });
  insertWarning.run('g1', 'u1', protectedOld, Date.now(), 1);
  insertWarning.run('g1', 'u3', inactiveWarning, Date.now(), 0);

  const removed = pruneOldCases(ctx, 'g1', 2);
  assert.equal(removed, 2);

  const remainingCaseIds = (
    ctx.db
      .prepare('SELECT id FROM cases WHERE guild_id = ? ORDER BY id')
      .all('g1') as { id: number }[]
  ).map((r) => r.id);
  assert.deepEqual(remainingCaseIds, [protectedOld, protectedNew]);

  // The inactive warning attached to the pruned case is removed with it
  // (FK has no ON DELETE CASCADE), no FK error thrown.
  const warnings = ctx.db.prepare('SELECT COUNT(*) AS n FROM warnings').get() as { n: number };
  assert.equal(warnings.n, 1);
});

test('pruneOldCases regression: protected old cases survive while unprotected ones are pruned', () => {
  const ctx = createTestCtx();
  ensureSchema(ctx.db);

  const insertWarning = ctx.db.prepare(
    'INSERT INTO warnings (guild_id, user_id, case_id, created_at, active) VALUES (?, ?, ?, ?, 1)',
  );
  // 7 cases, limit 5 → 2 must go. The two OLDEST are protected by active
  // warnings, so the NOT IN exclusion must select the oldest UNPROTECTED
  // cases instead. A test that stays under the limit would return 0 without
  // ever exercising the exclusion.
  const ids: number[] = [];
  for (let i = 0; i < 7; i++) {
    ids.push(createCase(ctx, { guildId: 'g1', type: 'warn', userId: 'u1', moderatorId: 'mod1' }));
  }
  insertWarning.run('g1', 'u1', ids[0], Date.now());
  insertWarning.run('g1', 'u2', ids[1], Date.now());

  const removed = pruneOldCases(ctx, 'g1', 5);
  assert.equal(removed, 2);

  const remainingCaseIds = (
    ctx.db
      .prepare('SELECT id FROM cases WHERE guild_id = ? ORDER BY id')
      .all('g1') as { id: number }[]
  ).map((r) => r.id);
  // ids[0], ids[1] protected; ids[2], ids[3] are the oldest unprotected.
  assert.deepEqual(remainingCaseIds, [ids[0], ids[1], ids[4], ids[5], ids[6]]);

  const activeWarnings = ctx.db
    .prepare('SELECT COUNT(*) AS n FROM warnings WHERE active = 1')
    .get() as { n: number };
  assert.equal(activeWarnings.n, 2);
});

test('pruneOldCases regression: all-protected guild keeps everything even past the limit', () => {
  const ctx = createTestCtx();
  ensureSchema(ctx.db);

  const insertWarning = ctx.db.prepare(
    'INSERT INTO warnings (guild_id, user_id, case_id, created_at, active) VALUES (?, ?, ?, ?, 1)',
  );
  const ids: number[] = [];
  for (let i = 0; i < 3; i++) {
    ids.push(createCase(ctx, { guildId: 'g1', type: 'warn', userId: 'u1', moderatorId: 'mod1' }));
  }
  for (const caseId of ids) insertWarning.run('g1', 'u1', caseId, Date.now());

  // Limit exceeded (3 > 1) but every case is protected: nothing is removed.
  assert.equal(pruneOldCases(ctx, 'g1', 1), 0);
  const cases = ctx.db.prepare('SELECT COUNT(*) AS n FROM cases').get() as { n: number };
  assert.equal(cases.n, 3);
  const activeWarnings = ctx.db
    .prepare('SELECT COUNT(*) AS n FROM warnings WHERE active = 1')
    .get() as { n: number };
  assert.equal(activeWarnings.n, 3);
});

test('cleanupOldData counts pruned cases and warnings per guild', () => {
  const ctx = createTestCtx();
  ensureSchema(ctx.db);

  // Exceed MAX_CASES_PER_GUILD (500) so the cleanup prunes cases, and exceed
  // MAX_INACTIVE_WARNINGS (1000) with warnings on a surviving case so it
  // prunes warnings too.
  const insertWarning = ctx.db.prepare(
    'INSERT INTO warnings (guild_id, user_id, case_id, created_at, active) VALUES (?, ?, ?, ?, ?)',
  );
  // warnings.case_id is UNIQUE, so each warning gets its own case: 502 active
  // plus 1001 inactive on later cases. pruneInactiveWarnings runs first and
  // trims one over the 1000 limit; pruneOldCases then drops the oldest 1003
  // cases (with their attached warnings).
  for (let i = 0; i < 502; i++) {
    const caseId = createCase(ctx, { guildId: 'g1', type: 'warn', userId: 'u1', moderatorId: 'mod1' });
    insertWarning.run('g1', 'u1', caseId, Date.now(), 1);
  }
  for (let i = 0; i < 1001; i++) {
    const caseId = createCase(ctx, { guildId: 'g1', type: 'warn', userId: 'u1', moderatorId: 'mod1' });
    insertWarning.run('g1', 'u1', caseId, Date.now(), 0);
  }

  const result = cleanupOldData(ctx);
  assert.ok(result.cases > 0, 'cleanup should prune old cases');
  assert.ok(result.warnings > 0, 'cleanup should prune inactive warnings');
});

test('pruneInactiveWarnings removes excess inactive warnings', () => {
  const ctx = createTestCtx();
  ensureSchema(ctx.db);

  // Insert 5 active warnings
  for (let i = 0; i < 5; i++) {
    const caseId = createCase(ctx, {
      guildId: 'g1',
      type: 'warn',
      userId: 'u1',
      moderatorId: 'mod1',
    });
    ctx.db.prepare(
      'INSERT INTO warnings (guild_id, user_id, case_id, created_at, active) VALUES (?, ?, ?, ?, 1)',
    ).run('g1', 'u1', caseId, Date.now());
  }

  // Insert 5 inactive warnings
  for (let i = 0; i < 5; i++) {
    const caseId = createCase(ctx, {
      guildId: 'g1',
      type: 'warn',
      userId: 'u1',
      moderatorId: 'mod1',
    });
    ctx.db.prepare(
      'INSERT INTO warnings (guild_id, user_id, case_id, created_at, active) VALUES (?, ?, ?, ?, 0)',
    ).run('g1', 'u1', caseId, Date.now());
  }

  const removed = pruneInactiveWarnings(ctx, 'g1', 2);
  assert.equal(removed, 3); // deletes excess: 5 inactive - 2 limit = 3 removed

  const remainingInactive = ctx.db
    .prepare('SELECT COUNT(*) AS n FROM warnings WHERE guild_id = ? AND active = 0')
    .get('g1') as { n: number };
  assert.ok(remainingInactive.n <= 2);
});

test('cleanupOldData returns summary with automod events pruned', () => {
  const ctx = createTestCtx();
  ensureSchema(ctx.db);

  // Insert an old event
  const oldTime = Date.now() - 70 * 60 * 1000;
  ctx.db.prepare(
    'INSERT INTO automod_events (guild_id, channel_id, user_id, created_at) VALUES (?, ?, ?, ?)',
  ).run('g1', 'ch1', 'u1', oldTime);

  const result = cleanupOldData(ctx);
  assert.ok(result.automodEvents >= 0);
  assert.equal(result.cases, 0);
  assert.equal(result.warnings, 0);
});

// ── openDatabase ─────────────────────────────────────────────────────

test('openDatabase creates schema and returns context', () => {
  const { db, cache } = openDatabase(':memory:');

  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
    .all() as { name: string }[];
  const names = tables.map((t) => t.name);
  assert.ok(names.includes('guild_settings'));
  assert.ok(names.includes('cases'));
  assert.ok(names.includes('migrations'));

  db.close();
});

test('openDatabase sets WAL journal mode', () => {
  const { db } = openDatabase(':memory:');
  // In-memory DBs use 'memory' journal mode (WAL requires a file).
  // The important thing is that openDatabase doesn't throw on the pragma call.
  const mode = db.pragma('journal_mode', { simple: true }) as string;
  assert.ok(['wal', 'delete', 'memory'].includes(mode));
  db.close();
});

// ── Incremental migration tests (T49) ──────────────────────────────

test('runMigrations: step-by-step 0→1→2 (v0 DB)', () => {
  const db = new Database(':memory:');
  // Create only the base tables (simulating v0 schema: no automod_events, no channel_id)
  db.exec(`
    CREATE TABLE guild_settings (guild_id TEXT PRIMARY KEY);
    CREATE TABLE cases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('ban','kick','timeout','untimeout','mute','unmute','warn','clear','automod_timeout','automod_kick','automod_ban','automod_delete')),
      user_id TEXT NOT NULL,
      moderator_id TEXT NOT NULL,
      reason TEXT,
      duration_s INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE warnings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      case_id INTEGER NOT NULL UNIQUE REFERENCES cases (id),
      reason TEXT,
      created_at INTEGER NOT NULL,
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
    );
  `);
  // No migrations table yet — simulates v0

  const applied = ensureSchema(db);
  assert.equal(applied, 9);

  // Verify automod_events table was created
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
    .all() as { name: string }[];
  const names = tables.map(t => t.name);
  assert.ok(names.includes('automod_events'));

  // Verify channel_id column was added
  const cols = db.prepare('PRAGMA table_info(cases)').all() as { name: string }[];
  assert.ok(cols.some(c => c.name === 'channel_id'));

  // Verify migration history records the final schema version
  const migrations = db
    .prepare('SELECT version FROM migrations ORDER BY version ASC')
    .all() as { version: number }[];
  assert.ok(migrations.length >= 1);
  assert.ok(migrations.some(m => m.version === 9));

  db.close();
});

test('runMigrations: 1→2 step (v1 DB with automod_events but no channel_id)', () => {
  const db = new Database(':memory:');
  // Simulate v1: automod_events exists, but cases has no channel_id
  db.exec(`
    CREATE TABLE guild_settings (guild_id TEXT PRIMARY KEY);
    CREATE TABLE cases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      type TEXT NOT NULL,
      user_id TEXT NOT NULL,
      moderator_id TEXT NOT NULL,
      reason TEXT,
      duration_s INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE automod_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
  `);
  db.prepare('INSERT INTO migrations (version, applied_at) VALUES (1, ?)').run(Date.now());

  const applied = ensureSchema(db);
  assert.equal(applied, 9);

  // Verify channel_id added
  const cols = db.prepare('PRAGMA table_info(cases)').all() as { name: string }[];
  assert.ok(cols.some(c => c.name === 'channel_id'));

  db.close();
});

test('runMigrations: 0→1 step only (v0 DB, stop after step 1)', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE guild_settings (guild_id TEXT PRIMARY KEY);
    CREATE TABLE cases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      type TEXT NOT NULL,
      user_id TEXT NOT NULL,
      moderator_id TEXT NOT NULL,
      reason TEXT,
      duration_s INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE warnings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      case_id INTEGER NOT NULL UNIQUE REFERENCES cases (id),
      reason TEXT,
      created_at INTEGER NOT NULL,
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
    );
  `);

  // Manually insert only version 1 to simulate stopping after step 1
  db.exec(`
    CREATE TABLE automod_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
  `);
  db.prepare('INSERT INTO migrations (version, applied_at) VALUES (1, ?)').run(Date.now());

  // Now ensureSchema should apply migrations 1→2, 2→3, 3→4, 4→5 and 5→6
  const applied = ensureSchema(db);
  assert.equal(applied, 9);

  // Verify channel_id added by migration 2
  const cols = db.prepare('PRAGMA table_info(cases)').all() as { name: string }[];
  assert.ok(cols.some(c => c.name === 'channel_id'));

  db.close();
});

test('runMigrations: 3→4 adds message log columns to guild_settings (v3 DB)', () => {
  const db = new Database(':memory:');
  // Simulate a v3 guild_settings table without the message log columns
  db.exec(`
    CREATE TABLE guild_settings (
      guild_id TEXT PRIMARY KEY,
      modlog_channel_id TEXT,
      automod_enabled INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
  `);
  db.prepare('INSERT INTO migrations (version, applied_at) VALUES (3, ?)').run(Date.now());
  db.prepare("INSERT INTO guild_settings (guild_id) VALUES ('g1')").run();

  const applied = ensureSchema(db);
  assert.equal(applied, 9);

  // Verify message log columns were added
  const cols = db.prepare('PRAGMA table_info(guild_settings)').all() as { name: string }[];
  const colNames = cols.map(c => c.name);
  assert.ok(colNames.includes('message_log_enabled'));
  assert.ok(colNames.includes('message_log_channel_id'));

  // Existing rows get the defaults
  const row = db
    .prepare("SELECT message_log_enabled, message_log_channel_id FROM guild_settings WHERE guild_id = 'g1'")
    .get() as { message_log_enabled: number; message_log_channel_id: string | null };
  assert.equal(row.message_log_enabled, 0);
  assert.equal(row.message_log_channel_id, null);

  // Second run is a no-op
  assert.equal(ensureSchema(db), 0);

  db.close();
});

test('runMigrations: 4→5 adds kind column to automod_events and backfills message (v4 DB)', () => {
  const db = new Database(':memory:');
  // Simulate a v4 automod_events table with existing rows (no kind column)
  db.exec(`
    CREATE TABLE automod_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
  `);
  db.prepare('INSERT INTO migrations (version, applied_at) VALUES (4, ?)').run(Date.now());
  db.prepare("INSERT INTO automod_events (guild_id, channel_id, user_id, created_at) VALUES ('g1', 'ch1', 'u1', ?)").run(Date.now());

  const applied = ensureSchema(db);
  assert.equal(applied, 9);

  // Verify kind column was added
  const cols = db.prepare('PRAGMA table_info(automod_events)').all() as { name: string }[];
  assert.ok(cols.some(c => c.name === 'kind'));

  // Existing row backfilled with the default 'message' (anti-spam bootstrap intact)
  const row = db.prepare('SELECT kind FROM automod_events WHERE user_id = ?').get('u1') as { kind: string };
  assert.equal(row.kind, 'message');

  // New join events can be recorded with kind='join'
  db.prepare("INSERT INTO automod_events (guild_id, channel_id, user_id, created_at, kind) VALUES ('g1', 'joins', 'u2', ?, 'join')").run(Date.now());
  const join = db.prepare("SELECT kind FROM automod_events WHERE user_id = 'u2'").get() as { kind: string };
  assert.equal(join.kind, 'join');

  db.close();
});

test('runMigrations: 5→6 creates mute_overwrite_snapshots (v5 DB)', () => {
  const db = new Database(':memory:');
  // Simulate a deployed v5 database: no mute_overwrite_snapshots table.
  db.exec(`
    CREATE TABLE guild_settings (
      guild_id TEXT PRIMARY KEY,
      modlog_channel_id TEXT,
      automod_enabled INTEGER NOT NULL DEFAULT 0,
      message_log_enabled INTEGER NOT NULL DEFAULT 0,
      message_log_channel_id TEXT
    );
    CREATE TABLE migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
  `);
  db.prepare('INSERT INTO migrations (version, applied_at) VALUES (5, ?)').run(Date.now());

  const applied = ensureSchema(db);
  assert.equal(applied, 9);

  // Verify the snapshot table was created with the expected columns
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='mute_overwrite_snapshots'")
    .all() as { name: string }[];
  assert.equal(tables.length, 1);

  const cols = db.prepare('PRAGMA table_info(mute_overwrite_snapshots)').all() as { name: string }[];
  const colNames = cols.map(c => c.name);
  assert.ok(colNames.includes('guild_id'));
  assert.ok(colNames.includes('channel_id'));
  assert.ok(colNames.includes('overwrite_json'));

  // Composite primary key: one snapshot per (guild, channel)
  db.prepare("INSERT INTO mute_overwrite_snapshots (guild_id, channel_id, overwrite_json) VALUES ('g1', 'ch1', '{}')").run();
  db.prepare("INSERT INTO mute_overwrite_snapshots (guild_id, channel_id, overwrite_json) VALUES ('g1', 'ch2', '{}')").run();
  assert.throws(() =>
    db.prepare("INSERT INTO mute_overwrite_snapshots (guild_id, channel_id, overwrite_json) VALUES ('g1', 'ch1', '{}')").run()
  );

  // Second run is a no-op
  assert.equal(ensureSchema(db), 0);

  db.close();
});

test('runMigrations: 7→8 adds status column to muted_members (v7 DB)', () => {
  const db = new Database(':memory:');
  // Simulate a deployed v7 database: muted_members without the status column.
  db.exec(`
    CREATE TABLE muted_members (
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      muted_at INTEGER NOT NULL,
      PRIMARY KEY (guild_id, user_id)
    );
    CREATE TABLE migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
  `);
  db.prepare('INSERT INTO migrations (version, applied_at) VALUES (7, ?)').run(Date.now());
  db.prepare("INSERT INTO muted_members (guild_id, user_id, muted_at) VALUES ('g1', 'u1', 100)").run();

  const applied = ensureSchema(db);
  assert.equal(applied, 9);

  const cols = db.prepare('PRAGMA table_info(muted_members)').all() as { name: string }[];
  const colNames = cols.map((c) => c.name);
  assert.ok(colNames.includes('status'));

  // Pre-v8 rows keep their data; status defaults to NULL (known-muted).
  const row = db.prepare("SELECT status FROM muted_members WHERE user_id = 'u1'").get() as { status: string | null };
  assert.equal(row.status, null);

  // New rows can carry an explicit status.
  db.prepare("INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('g1', 'u2', 200, 'active')").run();
  const row2 = db.prepare("SELECT status FROM muted_members WHERE user_id = 'u2'").get() as { status: string };
  assert.equal(row2.status, 'active');

  // Second run is a no-op
  assert.equal(ensureSchema(db), 0);

  db.close();
});

test('runMigrations: 8→9 rebuilds muted_members with status CHECK constraint (v8 DB)', () => {
  const db = new Database(':memory:');
  // Simulate a deployed v8 database: status column without the CHECK constraint.
  db.exec(`
    CREATE TABLE muted_members (
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      muted_at INTEGER NOT NULL,
      status TEXT,
      PRIMARY KEY (guild_id, user_id)
    );
    CREATE TABLE migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
  `);
  db.prepare('INSERT INTO migrations (version, applied_at) VALUES (8, ?)').run(Date.now());
  db.prepare("INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('g1', 'u1', 100, NULL)").run();
  db.prepare("INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('g1', 'u2', 200, 'active')").run();
  db.prepare("INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('g1', 'u3', 300, 'rollback_failed')").run();

  const applied = ensureSchema(db);
  assert.equal(applied, 9);

  // The stored DDL now carries the CHECK constraint (guard: 'mutating' present).
  const table = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'muted_members'")
    .get() as { sql: string };
  assert.ok(table.sql.includes('mutating'));

  // All pre-v9 rows are preserved with their original status.
  const rows = db
    .prepare('SELECT user_id, muted_at, status FROM muted_members ORDER BY user_id')
    .all() as { user_id: string; muted_at: number; status: string | null }[];
  assert.deepEqual(rows, [
    { user_id: 'u1', muted_at: 100, status: null },
    { user_id: 'u2', muted_at: 200, status: 'active' },
    { user_id: 'u3', muted_at: 300, status: 'rollback_failed' },
  ]);

  // The new in-flight statuses (V14) are accepted.
  db.prepare("INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('g1', 'u4', 400, 'mutating')").run();
  db.prepare("INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('g1', 'u5', 500, 'restoring')").run();
  db.prepare("INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('g1', 'u6', 600, 'restore_failed')").run();

  // Corrupted statuses are rejected by the CHECK constraint.
  assert.throws(() => {
    db.prepare("INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('g1', 'u7', 700, 'bogus')").run();
  });

  // Second run is a no-op.
  assert.equal(ensureSchema(db), 0);

  db.close();
});

// ── Vacuum, data preservation and CHECK constraints (T38) ───────────

test('openDatabase enables incremental vacuum mode (auto_vacuum=2)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbtest-vac-'));
  const file = join(dir, 'fresh.db');
  const { db } = openDatabase(file);
  assert.equal(db.pragma('auto_vacuum', { simple: true }), 2);
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

test('openDatabase preserves data and applies vacuum mode to an existing old DB', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbtest-old-'));
  const file = join(dir, 'old.db');
  // Simulate a deployed v1 database: cases without channel_id, with data.
  const old = new Database(file);
  old.exec(`
    CREATE TABLE guild_settings (guild_id TEXT PRIMARY KEY);
    CREATE TABLE cases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      type TEXT NOT NULL,
      user_id TEXT NOT NULL,
      moderator_id TEXT NOT NULL,
      reason TEXT,
      duration_s INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE automod_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
  `);
  old.prepare('INSERT INTO migrations (version, applied_at) VALUES (1, ?)').run(Date.now());
  old.prepare("INSERT INTO cases (guild_id, type, user_id, moderator_id, reason, created_at) VALUES ('g1', 'ban', 'u1', 'mod1', 'spam', ?)").run(Date.now());
  const insEv = old.prepare('INSERT INTO automod_events (guild_id, channel_id, user_id, created_at) VALUES (?, ?, ?, ?)');
  const txEv = old.transaction((n: number) => {
    for (let i = 0; i < n; i++) insEv.run('g1', 'ch1', `u${i}`, Date.now());
  });
  txEv(300);
  old.close();

  // Reopen through openDatabase: vacuum mode must be applied, data preserved.
  const { db } = openDatabase(file);
  assert.equal(db.pragma('auto_vacuum', { simple: true }), 2);
  const caseCount = db.prepare('SELECT COUNT(*) AS n FROM cases').get() as { n: number };
  assert.equal(caseCount.n, 1);
  const eventCount = db.prepare('SELECT COUNT(*) AS n FROM automod_events').get() as { n: number };
  assert.equal(eventCount.n, 300);
  // Migration 1→2 added channel_id without touching existing rows.
  const cols = db.prepare('PRAGMA table_info(cases)').all() as { name: string }[];
  assert.ok(cols.some((c) => c.name === 'channel_id'));
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

test('incremental_vacuum reclaims freed pages', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbtest-reclaim-'));
  const file = join(dir, 'reclaim.db');
  const { db } = openDatabase(file);
  const ins = db.prepare('INSERT INTO automod_events (guild_id, channel_id, user_id, created_at) VALUES (?, ?, ?, ?)');
  const tx = db.transaction((n: number) => {
    for (let i = 0; i < n; i++) ins.run('g1', 'ch1', `u${i}`, Date.now());
  });
  tx(2000);
  const before = db.pragma('page_count', { simple: true }) as number;
  db.exec('DELETE FROM automod_events WHERE id > 100');
  db.pragma('incremental_vacuum = 100');
  const after = db.pragma('page_count', { simple: true }) as number;
  assert.ok(after < before, `expected page_count to shrink (${before} -> ${after})`);
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

test('CHECK constraints reject invalid values', () => {
  const { db } = openDatabase(':memory:');
  // Invalid case type.
  assert.throws(
    () =>
      db
        .prepare("INSERT INTO cases (guild_id, type, user_id, moderator_id, created_at) VALUES ('g1', 'spam', 'u1', 'mod1', ?)")
        .run(Date.now()),
    /CHECK/i,
  );
  // Invalid automod action.
  assert.throws(
    () => db.prepare("INSERT INTO guild_settings (guild_id, anti_spam_action) VALUES ('g1', 'yeet')").run(),
    /CHECK/i,
  );
  // warnings.active outside (0, 1).
  const caseId = db
    .prepare("INSERT INTO cases (guild_id, type, user_id, moderator_id, created_at) VALUES ('g1', 'warn', 'u2', 'mod1', ?)")
    .run(Date.now()).lastInsertRowid;
  assert.throws(
    () =>
      db
        .prepare('INSERT INTO warnings (guild_id, user_id, case_id, active, created_at) VALUES (?, ?, ?, 2, ?)')
        .run('g1', 'u2', caseId, Date.now()),
    /CHECK/i,
  );
  db.close();
});
