import test from 'node:test';
import assert from 'node:assert/strict';
import { AutomodState, bootstrapAutomodState } from '../src/lib/automodState.js';
import { openDatabase, type DB } from '../src/db/index.js';
import { recordAutomodEvent } from '../src/db/automodEvents.js';
import { shouldTriggerRaid } from '../src/lib/automod.js';
import type { AppContext } from '../src/context.js';
import type { AutomodEventRow } from '../src/db/automodEvents.js';

const joinEvent = (guildId: string, createdAt: number, userId = 'u1'): AutomodEventRow => ({
  guild_id: guildId,
  channel_id: 'joins',
  user_id: userId,
  created_at: createdAt,
  kind: 'join',
});

const messageEvent = (guildId: string, createdAt: number, userId = 'u1', channelId = 'ch1'): AutomodEventRow => ({
  guild_id: guildId,
  channel_id: channelId,
  user_id: userId,
  created_at: createdAt,
  kind: 'message',
});

test('AutomodState.seedJoins: stores historical timestamp without pruning', () => {
  const state = new AutomodState();
  state.seedJoins('g1', 1_000_000, 60_000);
  // No pruning yet — recordJoin handles pruning
  assert.equal(state.recordJoin('g1', 1_000_000).length, 2);
});

test('AutomodState.bootstrapJoins: no join events → nothing seeded', () => {
  const state = new AutomodState();
  const seeded = state.bootstrapJoins([]);
  assert.strictEqual(seeded, false);
});

test('AutomodState.bootstrapJoins: seeds join timestamps from join events', () => {
  const state = new AutomodState();
  const now = Date.now();
  const seeded = state.bootstrapJoins([joinEvent('g1', now - 10_000)]);
  assert.strictEqual(seeded, true);
  // Seeded timestamp should be present when a new join arrives
  const joins = state.recordJoin('g1', now);
  assert.equal(joins.length, 2);
});

test('AutomodState.bootstrapJoins: multiple join events seed multiple joins', () => {
  const state = new AutomodState();
  const now = Date.now();
  const seeded = state.bootstrapJoins([
    joinEvent('g1', now - 5_000, 'u1'),
    joinEvent('g1', now - 8_000, 'u2'),
    joinEvent('g1', now - 1_000, 'u3'),
  ]);
  assert.strictEqual(seeded, true);
  const joins = state.recordJoin('g1', now);
  assert.equal(joins.length, 4); // 3 seeded + 1 current
});

test('AutomodState.bootstrapJoins: anti-spam sanction events never seed the raid counter', () => {
  const state = new AutomodState();
  const now = Date.now();
  // kind='message' events are automod sanctions, not genuine joins.
  const seeded = state.bootstrapJoins([
    messageEvent('g1', now - 1_000, 'spammer1'),
    messageEvent('g1', now - 2_000, 'spammer2'),
    messageEvent('g1', now - 3_000, 'spammer3'),
  ]);
  assert.strictEqual(seeded, false);
  assert.equal(internals(state).joinTimestamps.size, 0);
  const joins = state.recordJoin('g1', now);
  assert.equal(joins.length, 1); // only the current real join
});

test('AutomodState.bootstrapJoins: anti-links sanction events never seed the raid counter', () => {
  const state = new AutomodState();
  const now = Date.now();
  // A link sanction persisted as a message event must not inflate joins.
  const seeded = state.bootstrapJoins([messageEvent('g1', now - 500, 'linker')]);
  assert.strictEqual(seeded, false);
  const joins = state.recordJoin('g1', now);
  assert.equal(joins.length, 1);
});

test('AutomodState.bootstrapJoins: ignores join events beyond BOOTSTRAP_LOOKBACK_MS', () => {
  const state = new AutomodState();
  const now = Date.now();
  const seeded = state.bootstrapJoins([
    joinEvent('g1', now - 31 * 60 * 1000, 'old'), // too old
    joinEvent('g1', now - 10_000, 'recent'),
  ]);
  assert.strictEqual(seeded, true);
  const joins = state.recordJoin('g1', now);
  assert.equal(joins.length, 2); // only the recent join
});

test('AutomodState: seeded state contributes to raid detection', () => {
  const state = new AutomodState();
  const now = Date.now();
  // Seed 3 past genuine joins from 5, 4 and 3 seconds ago.
  state.bootstrapJoins([
    joinEvent('g1', now - 5_000, 'u1'),
    joinEvent('g1', now - 4_000, 'u2'),
    joinEvent('g1', now - 3_000, 'u3'),
  ]);
  // Now 3 joins arrive rapidly (threshold = 2, meaning > 2 triggers)
  state.recordJoin('g1', now - 2_000);
  state.recordJoin('g1', now - 1_000);
  const joins = state.recordJoin('g1', now);
  // 3 seeded + 3 real = 6 total joins, well above threshold of 2
  assert.ok(shouldTriggerRaid(joins, now, 60_000, 2));
});

test('bootstrapAutomodState: seeds raid window from join events via mock DB', () => {
  const now = Date.now();
  const rows: Record<string, AutomodEventRow[]> = {
    join: [joinEvent('g1', now - 5_000)],
    message: [],
  };
  const mockDb = {
    prepare: () => ({
      all: (_guildId: string, kind: AutomodEventRow['kind'], _cutoff: number) => rows[kind] ?? [],
    }),
  } as unknown as DB;
  const ctx = { db: mockDb, cache: {} } as AppContext;
  const state = new AutomodState();
  const seeded = bootstrapAutomodState(state, ctx, 'g1');
  assert.strictEqual(seeded, true);
  const joins = state.recordJoin('g1', now);
  assert.equal(joins.length, 2);
});

test('bootstrapAutomodState: returns false when no join events found', () => {
  const mockDb = {
    prepare: () => ({
      all: () => [],
    }),
  } as unknown as DB;
  const ctx = { db: mockDb, cache: {} } as AppContext;
  const state = new AutomodState();
  const seeded = bootstrapAutomodState(state, ctx, 'g1');
  assert.strictEqual(seeded, false);
});

test('bootstrapAutomodState: handles DB errors gracefully', () => {
  const mockDb = {
    prepare: () => {
      throw new Error('DB is down');
    },
  } as unknown as DB;
  const ctx = { db: mockDb, cache: {} } as AppContext;
  const state = new AutomodState();
  const seeded = bootstrapAutomodState(state, ctx, 'g1');
  assert.strictEqual(seeded, false);
});

// ── Anti-raid false-positive regression (audit fix #1) ─────────────

test('restart regression: real joins are restored after restart, sanctions are not', () => {
  const { db, cache } = openDatabase(':memory:');
  const ctx = { db, cache } as AppContext;
  // Pre-restart: 2 genuine joins + 3 anti-spam sanctions + 1 anti-links sanction.
  recordAutomodEvent(ctx, 'g1', 'joins', 'raider1', 'join');
  recordAutomodEvent(ctx, 'g1', 'joins', 'raider2', 'join');
  recordAutomodEvent(ctx, 'g1', 'ch1', 'spammer1');
  recordAutomodEvent(ctx, 'g1', 'ch1', 'spammer2');
  recordAutomodEvent(ctx, 'g1', 'ch1', 'spammer3');
  recordAutomodEvent(ctx, 'g1', 'ch1', 'linker');
  // Restart: fresh in-memory state bootstrapped from the DB.
  const state = new AutomodState();
  const seeded = bootstrapAutomodState(state, ctx, 'g1');
  assert.strictEqual(seeded, true);
  // Only the 2 real joins must survive, not the 4 sanctions.
  const now = Date.now();
  const joins = state.recordJoin('g1', now);
  assert.equal(joins.length, 3); // 2 seeded joins + 1 new real join
  db.close();
});

test('restart regression: no false-positive raid when only sanctions were recorded', () => {
  const { db, cache } = openDatabase(':memory:');
  const ctx = { db, cache } as AppContext;
  // Pre-restart: only automod sanctions, zero genuine joins.
  recordAutomodEvent(ctx, 'g1', 'ch1', 'spammer1');
  recordAutomodEvent(ctx, 'g1', 'ch1', 'spammer2');
  recordAutomodEvent(ctx, 'g1', 'ch1', 'spammer3');
  // Restart.
  const state = new AutomodState();
  const seeded = bootstrapAutomodState(state, ctx, 'g1');
  assert.strictEqual(seeded, false);
  // A single new join after restart must NOT trigger the raid threshold (5/min).
  const now = Date.now();
  const joins = state.recordJoin('g1', now);
  assert.strictEqual(shouldTriggerRaid(joins, now, 60_000, 5), false);
  db.close();
});

test('restart regression: anti-raid threshold correctly respected with restored joins', () => {
  const { db, cache } = openDatabase(':memory:');
  const ctx = { db, cache } as AppContext;
  // Pre-restart: 4 genuine joins within the last minute.
  for (let i = 0; i < 4; i++) {
    recordAutomodEvent(ctx, 'g1', 'joins', `raider${i}`, 'join');
  }
  // Restart and 1 new join arrives: 5 total in the window, threshold is 5/min.
  const state = new AutomodState();
  bootstrapAutomodState(state, ctx, 'g1');
  const now = Date.now();
  const joins = state.recordJoin('g1', now);
  assert.equal(joins.length, 5);
  assert.strictEqual(shouldTriggerRaid(joins, now, 60_000, 5), false); // not above
  const extra = state.recordJoin('g1', now + 10);
  assert.strictEqual(shouldTriggerRaid(extra, now + 10, 60_000, 5), true); // 6 > 5
  db.close();
});

// ── Message dedup (T33) ──────────────────────────────────────────

test('AutomodState.isDuplicateMessage: same message ID returns true within window', () => {
  const state = new AutomodState();
  const now = Date.now();
  state.recordAction('msg1', now);
  assert.equal(state.isDuplicateMessage('msg1', now + 1000), true);
  assert.equal(state.isDuplicateMessage('msg1', now + 4000), true);
});

test('AutomodState.isDuplicateMessage: message ID expired returns false', () => {
  const state = new AutomodState();
  const now = Date.now();
  state.recordAction('msg1', now);
  assert.equal(state.isDuplicateMessage('msg1', now + 5000), false);
});

test('AutomodState.isDuplicateMessage: different message IDs are independent', () => {
  const state = new AutomodState();
  const now = Date.now();
  state.recordAction('msg1', now);
  assert.equal(state.isDuplicateMessage('msg1', now + 1000), true);
  assert.equal(state.isDuplicateMessage('msg2', now + 1000), false);
});

test('AutomodState.isDuplicateMessage: stale entries are pruned on access', () => {
  const state = new AutomodState();
  const now = Date.now();
  state.recordAction('old1', now - 10_000);
  state.recordAction('old2', now - 8_000);
  // Access triggers pruning
  state.recordAction('msg1', now);
  assert.equal(state.isDuplicateMessage('msg1', now), true);
  // Old entries should have been pruned by isDuplicateMessage call
  assert.equal(state.isDuplicateMessage('old1', now), false);
});

test('AutomodState.isDuplicateMessage: not recorded returns false', () => {
  const state = new AutomodState();
  assert.equal(state.isDuplicateMessage('unknown', Date.now()), false);
});

// ── seedMessages bootstrap resilience (T48) ─────────────────────────

test('AutomodState.seedMessages: extended keep window preserves events > 10 min', () => {
  const state = new AutomodState();
  const now = Date.now();
  // Event 15 minutes old — would be pruned with 10-min keep, but not with 30-min seed keep
  const oldEvent = {
    guild_id: 'g1',
    channel_id: 'ch1',
    user_id: 'spammer',
    created_at: now - 15 * 60 * 1000,
  } as never;
  state.seedMessages([oldEvent]);
  // Should still be present after seed (30-min keep window)
  const timestamps = state.recordMessage('g1', 'ch1', 'spammer', now);
  assert.equal(timestamps.length, 2); // seeded event + current
});

test('AutomodState.seedMessages: events older than 30 min are pruned', () => {
  const state = new AutomodState();
  const now = Date.now();
  const oldEvent = {
    guild_id: 'g1',
    channel_id: 'ch1',
    user_id: 'spammer',
    created_at: now - 31 * 60 * 1000,
  } as never;
  state.seedMessages([oldEvent]);
  const timestamps = state.recordMessage('g1', 'ch1', 'spammer', now);
  assert.equal(timestamps.length, 1); // only current message, old was pruned
});

// ── Restart resilience regression (require-in-ESM fix) ──────────────

test('bootstrapAutomodState: seeds anti-spam messages from automod_events after restart', () => {
  const { db, cache } = openDatabase(':memory:');
  const ctx = { db, cache } as AppContext;
  // Simulate spam activity recorded before a restart.
  recordAutomodEvent(ctx, 'g1', 'ch1', 'spammer');
  recordAutomodEvent(ctx, 'g1', 'ch1', 'spammer');
  // Restart: fresh in-memory state bootstrapped from the DB.
  const state = new AutomodState();
  bootstrapAutomodState(state, ctx, 'g1');
  // The next message must see the seeded timestamps, proving the anti-spam
  // window survived the restart. Regression: require() is undefined in ESM,
  // so the old code silently skipped seeding and this returned 1.
  const timestamps = state.recordMessage('g1', 'ch1', 'spammer', Date.now());
  assert.equal(timestamps.length, 3); // 2 seeded + 1 new
  db.close();
});

// ── Stale-key cleanup regression (security audit T67/T68) ───────────

type StateInternals = { messageTimestamps: Map<string, number[]>; joinTimestamps: Map<string, number[]> };
const internals = (s: AutomodState) => s as unknown as StateInternals;

test('AutomodState.recordMessage: sweep deletes stale keys whose timestamps aged out', () => {
  const state = new AutomodState();
  const base = 1_000_000;
  state.recordMessage('g1', 'ch1', 'u1', base);
  state.recordMessage('g1', 'ch1', 'u2', base);
  assert.equal(internals(state).messageTimestamps.size, 2);
  // 31 minutes later: sweep runs (interval elapsed), u2's key is older than the
  // 30-min retention window and must be removed; u1 is refreshed by this call.
  state.recordMessage('g1', 'ch1', 'u1', base + 31 * 60 * 1000);
  const keys = [...internals(state).messageTimestamps.keys()];
  assert.deepEqual(keys, ['g1:ch1:u1']);
});

test('AutomodState.seedMessages: stale events prune to empty and delete the key', () => {
  const state = new AutomodState();
  const stale = {
    guild_id: 'g1',
    channel_id: 'ch1',
    user_id: 'spammer',
    created_at: Date.now() - 31 * 60 * 1000,
  } as never;
  state.seedMessages([stale]);
  assert.equal(internals(state).messageTimestamps.size, 0);
});

test('AutomodState.recordJoin: sweep deletes stale guild join keys', () => {
  const state = new AutomodState();
  const base = 1_000_000;
  state.recordJoin('g1', base);
  state.recordJoin('g2', base);
  assert.equal(internals(state).joinTimestamps.size, 2);
  // Join retention is 1 minute; 2 minutes later g1 is stale and must be swept.
  state.recordJoin('g2', base + 2 * 60 * 1000);
  const keys = [...internals(state).joinTimestamps.keys()];
  assert.deepEqual(keys, ['g2']);
});
