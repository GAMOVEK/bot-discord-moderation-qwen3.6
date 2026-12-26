import test from 'node:test';
import assert from 'node:assert/strict';
import { AutomodState, bootstrapAutomodState } from '../src/lib/automodState.js';
import { openDatabase, type DB } from '../src/db/index.js';
import { recordAutomodEvent } from '../src/db/automodEvents.js';
import type { AppContext } from '../src/context.js';
import type { CaseRow } from '../src/db/cases.js';

test('AutomodState.seedJoins: stores historical timestamp without pruning', () => {
  const state = new AutomodState();
  state.seedJoins('g1', 1_000_000, 60_000);
  // No pruning yet — recordJoin handles pruning
  assert.equal(state.recordJoin('g1', 1_000_000).length, 2);
});

test('AutomodState.bootstrap: no automod cases → nothing seeded', () => {
  const state = new AutomodState();
  const seeded = state.bootstrap([]);
  assert.strictEqual(seeded, false);
});

test('AutomodState.bootstrap: seeds join timestamps from automod_ban case', () => {
  const state = new AutomodState();
  const now = Date.now();
  const cases: CaseRow[] = [
    { id: 1, guild_id: 'g1', type: 'automod_ban', user_id: 'u1', moderator_id: 'mod1', reason: null, duration_s: null, created_at: now - 10_000 },
  ];
  const seeded = state.bootstrap(cases);
  assert.strictEqual(seeded, true);
  // Seeded timestamp should be present when a new join arrives
  const joins = state.recordJoin('g1', now);
  assert.equal(joins.length, 2);
});

test('AutomodState.bootstrap: multiple cases seed multiple joins', () => {
  const state = new AutomodState();
  const now = Date.now();
  const cases: CaseRow[] = [
    { id: 1, guild_id: 'g1', type: 'automod_kick', user_id: 'u1', moderator_id: 'mod1', reason: null, duration_s: null, created_at: now - 5_000 },
    { id: 2, guild_id: 'g1', type: 'automod_timeout', user_id: 'u2', moderator_id: 'mod1', reason: null, duration_s: null, created_at: now - 8_000 },
    { id: 3, guild_id: 'g1', type: 'automod_ban', user_id: 'u3', moderator_id: 'mod1', reason: null, duration_s: null, created_at: now - 1_000 },
  ];
  const seeded = state.bootstrap(cases);
  assert.strictEqual(seeded, true);
  const joins = state.recordJoin('g1', now);
  assert.equal(joins.length, 4); // 3 seeded + 1 current
});

test('AutomodState.bootstrap: ignores non-automod cases', () => {
  const state = new AutomodState();
  const now = Date.now();
  const cases: CaseRow[] = [
    { id: 1, guild_id: 'g1', type: 'warn', user_id: 'u1', moderator_id: 'mod1', reason: null, duration_s: null, created_at: now - 1_000 },
    { id: 2, guild_id: 'g1', type: 'ban', user_id: 'u2', moderator_id: 'mod1', reason: null, duration_s: null, created_at: now - 1_000 },
    { id: 3, guild_id: 'g1', type: 'automod_ban', user_id: 'u3', moderator_id: 'mod1', reason: null, duration_s: null, created_at: now - 1_000 },
  ];
  const seeded = state.bootstrap(cases);
  assert.strictEqual(seeded, true);
  const joins = state.recordJoin('g1', now);
  assert.equal(joins.length, 2); // only automod_ban case seeded
});

test('AutomodState.bootstrap: prunes old cases beyond BOOTSTRAP_LOOKBACK_MS', () => {
  const state = new AutomodState();
  const now = Date.now();
  const cases: CaseRow[] = [
    { id: 1, guild_id: 'g1', type: 'automod_ban', user_id: 'u1', moderator_id: 'mod1', reason: null, duration_s: null, created_at: now - 31 * 60 * 1000 }, // too old
    { id: 2, guild_id: 'g1', type: 'automod_kick', user_id: 'u2', moderator_id: 'mod1', reason: null, duration_s: null, created_at: now - 10_000 }, // recent
  ];
  const seeded = state.bootstrap(cases);
  assert.strictEqual(seeded, true);
  const joins = state.recordJoin('g1', now);
  assert.equal(joins.length, 2); // only the recent case
});

test('AutomodState: seeded state contributes to raid detection', () => {
  const state = new AutomodState();
  const now = Date.now();
  // Seed 3 past automod bans from 5 seconds ago
  const cases: CaseRow[] = [
    { id: 1, guild_id: 'g1', type: 'automod_ban', user_id: 'u1', moderator_id: 'mod1', reason: null, duration_s: null, created_at: now - 5_000 },
    { id: 2, guild_id: 'g1', type: 'automod_ban', user_id: 'u2', moderator_id: 'mod1', reason: null, duration_s: null, created_at: now - 4_000 },
    { id: 3, guild_id: 'g1', type: 'automod_ban', user_id: 'u3', moderator_id: 'mod1', reason: null, duration_s: null, created_at: now - 3_000 },
  ];
  state.bootstrap(cases);
  // Now 3 joins arrive rapidly (threshold = 2, meaning > 2 triggers)
  state.recordJoin('g1', now - 2_000);
  state.recordJoin('g1', now - 1_000);
  const joins = state.recordJoin('g1', now);
  // 3 seeded + 3 real = 6 total joins, well above threshold of 2
  assert.ok(joins.length > 2);
});

test('bootstrapAutomodState: seeds from mock DB', () => {
  const now = Date.now();
  const mockCases: CaseRow[] = [
    { id: 1, guild_id: 'g1', type: 'automod_kick', user_id: 'u1', moderator_id: 'mod1', reason: null, duration_s: null, created_at: now - 5_000 },
  ];
  const mockDb = {
    prepare: (_sql: string) => ({
      all: () => mockCases,
    }),
  } as unknown as DB;
  const ctx = { db: mockDb, cache: {} } as AppContext;
  const state = new AutomodState();
  const seeded = bootstrapAutomodState(state, ctx, 'g1');
  assert.strictEqual(seeded, true);
  const joins = state.recordJoin('g1', now);
  assert.equal(joins.length, 2);
});

test('bootstrapAutomodState: returns false when no automod cases found', () => {
  const mockDb = {
    prepare: (_sql: string) => ({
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
