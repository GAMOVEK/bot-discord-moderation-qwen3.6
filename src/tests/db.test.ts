import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ModerationStore } from '../lib/db.js';

function makeStore(): ModerationStore {
  return new ModerationStore(':memory:');
}

const base = {
  guildId: 'guild-1',
  userId: 'user-1',
  moderatorId: 'mod-1',
};

test('addCase returns an auto-incremented id and stored fields', () => {
  const store = makeStore();
  const first = store.addCase({ ...base, type: 'warn', reason: 'spam' });
  const second = store.addCase({ ...base, type: 'timeout', reason: null });
  assert.ok(first.id > 0);
  assert.ok(second.id > first.id);
  assert.equal(first.type, 'warn');
  assert.equal(first.reason, 'spam');
  assert.equal(second.reason, null);
  assert.ok(first.createdAt > 0);
  store.close();
});

test('listCases returns newest first and respects the limit', () => {
  const store = makeStore();
  for (let i = 0; i < 5; i++) {
    store.addCase({ ...base, type: 'warn', reason: `w${i}` });
  }
  store.addCase({ ...base, userId: 'user-2', type: 'kick', reason: 'other user' });
  const cases = store.listCases('guild-1', 'user-1', 3);
  assert.equal(cases.length, 3);
  assert.equal(cases[0]?.reason, 'w4');
  assert.equal(cases[2]?.reason, 'w2');
  store.close();
});

test('listCases can filter by case type', () => {
  const store = makeStore();
  store.addCase({ ...base, type: 'warn', reason: 'w1' });
  store.addCase({ ...base, type: 'timeout', reason: 't1' });
  store.addCase({ ...base, type: 'warn', reason: 'w2' });
  const warns = store.listCases('guild-1', 'user-1', 10, 'warn');
  assert.equal(warns.length, 2);
  assert.ok(warns.every(caseRecord => caseRecord.type === 'warn'));
  assert.equal(warns[0]?.reason, 'w2');
  store.close();
});

test('countCases counts all types and filters by type', () => {
  const store = makeStore();
  store.addCase({ ...base, type: 'warn', reason: null });
  store.addCase({ ...base, type: 'warn', reason: null });
  store.addCase({ ...base, type: 'ban', reason: null });
  store.addCase({ ...base, userId: 'user-2', type: 'warn', reason: null });
  assert.equal(store.countCases('guild-1', 'user-1'), 3);
  assert.equal(store.countCases('guild-1', 'user-1', 'warn'), 2);
  assert.equal(store.countCases('guild-1', 'user-1', 'kick'), 0);
  store.close();
});

test('modlog channel: set, overwrite and clear', () => {
  const store = makeStore();
  assert.equal(store.getModlogChannel('guild-1'), null);
  store.setModlogChannel('guild-1', 'channel-1');
  assert.equal(store.getModlogChannel('guild-1'), 'channel-1');
  store.setModlogChannel('guild-1', 'channel-2');
  assert.equal(store.getModlogChannel('guild-1'), 'channel-2');
  store.setModlogChannel('guild-1', null);
  assert.equal(store.getModlogChannel('guild-1'), null);
  store.close();
});

test('constructor creates the database file and its parent directory', () => {
  const dir = join(tmpdir(), `modbot-test-${randomUUID()}`);
  const dbPath = join(dir, 'nested', 'modbot.db');
  const store = new ModerationStore(dbPath);
  try {
    store.addCase({ ...base, type: 'warn', reason: 'persisted' });
    assert.ok(existsSync(dbPath));
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});