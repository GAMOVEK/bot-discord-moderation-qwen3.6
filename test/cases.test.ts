import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { createCase, getCase, listRecentCases, deleteCase, countActiveWarnings, addWarning, listActiveWarnings, clearWarnings, type CaseRow, type WarningRow } from '../src/db/cases.js';

function createTestDB(): Database.Database {
  const db = new Database(':memory:');
  db.exec(`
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
      case_id INTEGER NOT NULL,
      reason TEXT,
      created_at INTEGER NOT NULL,
      active INTEGER NOT NULL DEFAULT 1
    );
  `);
  return db;
}

test('createCase + getCase: round-trip', () => {
  const db = createTestDB();
  const caseId = createCase(db, {
    guildId: 'g1',
    type: 'ban',
    userId: 'u1',
    moderatorId: 'mod1',
    reason: 'Toxic behavior',
    durationS: null,
  });
  assert.ok(caseId > 0);
  const row = getCase(db, 'g1', caseId);
  assert.equal(row?.guild_id, 'g1');
  assert.equal(row?.type, 'ban');
  assert.equal(row?.user_id, 'u1');
  assert.equal(row?.reason, 'Toxic behavior');
  assert.equal(row?.duration_s, null);
});

test('createCase: returns sequential IDs', () => {
  const db = createTestDB();
  const id1 = createCase(db, { guildId: 'g1', type: 'kick', userId: 'u1', moderatorId: 'mod1', reason: null, durationS: null });
  const id2 = createCase(db, { guildId: 'g1', type: 'timeout', userId: 'u2', moderatorId: 'mod1', reason: null, durationS: 600 });
  assert.equal(id2, id1 + 1);
});

test('createCase: guild-scoped IDs', () => {
  const db = createTestDB();
  const id1 = createCase(db, { guildId: 'g1', type: 'ban', userId: 'u1', moderatorId: 'mod1', reason: null, durationS: null });
  const id2 = createCase(db, { guildId: 'g2', type: 'ban', userId: 'u1', moderatorId: 'mod1', reason: null, durationS: null });
  assert.equal(id2, id1 + 1);
});

test('getCase: returns undefined for non-existent case', () => {
  const db = createTestDB();
  assert.equal(getCase(db, 'g1', 999), undefined);
});

test('getCase: returns undefined for case in different guild', () => {
  const db = createTestDB();
  createCase(db, { guildId: 'g1', type: 'ban', userId: 'u1', moderatorId: 'mod1', reason: null, durationS: null });
  assert.equal(getCase(db, 'g2', 1), undefined);
});

test('listRecentCases: returns cases for a guild', () => {
  const db = createTestDB();
  createCase(db, { guildId: 'g1', type: 'ban', userId: 'u1', moderatorId: 'mod1', reason: 'a', durationS: null });
  createCase(db, { guildId: 'g1', type: 'kick', userId: 'u2', moderatorId: 'mod1', reason: 'b', durationS: null });
  createCase(db, { guildId: 'g2', type: 'ban', userId: 'u1', moderatorId: 'mod1', reason: 'c', durationS: null });
  const cases = listRecentCases(db, 'g1', 10);
  assert.equal(cases.length, 2);
  // listRecentCases returns DESC order (newest first)
  assert.equal(cases[0].type, 'kick');
  assert.equal(cases[1].type, 'ban');
});

test('listRecentCases: empty result for non-existent guild', () => {
  const db = createTestDB();
  assert.equal(listRecentCases(db, 'no-guild', 10).length, 0);
});

test('listRecentCases: respects limit', () => {
  const db = createTestDB();
  createCase(db, { guildId: 'g1', type: 'ban', userId: 'u1', moderatorId: 'mod1', reason: null, durationS: null });
  createCase(db, { guildId: 'g1', type: 'kick', userId: 'u1', moderatorId: 'mod1', reason: null, durationS: null });
  createCase(db, { guildId: 'g1', type: 'timeout', userId: 'u1', moderatorId: 'mod1', reason: null, durationS: null });
  const cases = listRecentCases(db, 'g1', 2);
  assert.equal(cases.length, 2);
});

test('addWarning + listActiveWarnings: round-trip', () => {
  const db = createTestDB();
  const caseId = createCase(db, { guildId: 'g1', type: 'warn', userId: 'u1', moderatorId: 'mod1', reason: 'First warning', durationS: null });
  addWarning(db, 'g1', 'u1', caseId, 'First warning');
  const warnings = listActiveWarnings(db, 'g1', 'u1');
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].reason, 'First warning');
});

test('countActiveWarnings: counts warnings', () => {
  const db = createTestDB();
  const caseId1 = createCase(db, { guildId: 'g1', type: 'warn', userId: 'u1', moderatorId: 'mod1', reason: 'a', durationS: null });
  const caseId2 = createCase(db, { guildId: 'g1', type: 'warn', userId: 'u1', moderatorId: 'mod1', reason: 'b', durationS: null });
  addWarning(db, 'g1', 'u1', caseId1, 'a');
  addWarning(db, 'g1', 'u1', caseId2, 'b');
  assert.equal(countActiveWarnings(db, 'g1', 'u1'), 2);
});

test('countActiveWarnings: guild-scoped', () => {
  const db = createTestDB();
  const caseId = createCase(db, { guildId: 'g1', type: 'warn', userId: 'u1', moderatorId: 'mod1', reason: 'a', durationS: null });
  addWarning(db, 'g1', 'u1', caseId, 'a');
  assert.equal(countActiveWarnings(db, 'g2', 'u1'), 0);
});

test('clearWarnings: removes all active warnings for a user', () => {
  const db = createTestDB();
  const caseId1 = createCase(db, { guildId: 'g1', type: 'warn', userId: 'u1', moderatorId: 'mod1', reason: 'a', durationS: null });
  const caseId2 = createCase(db, { guildId: 'g1', type: 'warn', userId: 'u1', moderatorId: 'mod1', reason: 'b', durationS: null });
  addWarning(db, 'g1', 'u1', caseId1, 'a');
  addWarning(db, 'g1', 'u1', caseId2, 'b');
  const cleared = clearWarnings(db, 'g1', 'u1');
  assert.equal(cleared, 2);
  assert.equal(listActiveWarnings(db, 'g1', 'u1').length, 0);
  assert.equal(countActiveWarnings(db, 'g1', 'u1'), 0);
});

test('clearWarnings: returns 0 when no warnings exist', () => {
  const db = createTestDB();
  assert.equal(clearWarnings(db, 'g1', 'u1'), 0);
});

test('CaseRow + WarningRow types: runtime shape', () => {
  const db = createTestDB();
  const caseId = createCase(db, { guildId: 'g1', type: 'mute', userId: 'u1', moderatorId: 'mod1', reason: 'test', durationS: 3600 });
  addWarning(db, 'g1', 'u1', caseId, 'test');
  const row = getCase(db, 'g1', caseId);
  assert.ok(row);
  assert.equal(typeof row.id, 'number');
  assert.equal(typeof row.guild_id, 'string');
  assert.equal(typeof row.created_at, 'number');
});
