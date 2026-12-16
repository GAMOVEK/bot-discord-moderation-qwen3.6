import test from 'node:test';
import assert from 'node:assert/strict';
import { SpamGuard, SpamGuardRegistry } from '../lib/automod.js';

const options = { windowMs: 5_000, maxMessages: 5 };

test('SpamGuard triggers on the maxMessages-th message inside the window', () => {
  const guard = new SpamGuard(options);
  assert.equal(guard.record(0), false);
  assert.equal(guard.record(100), false);
  assert.equal(guard.record(200), false);
  assert.equal(guard.record(300), false);
  assert.equal(guard.record(400), true);
});

test('SpamGuard resets the window after triggering', () => {
  const guard = new SpamGuard(options);
  for (let i = 0; i < 5; i++) guard.record(i * 100);
  assert.equal(guard.record(500), false);
  assert.equal(guard.record(600), false);
  assert.equal(guard.record(700), false);
  assert.equal(guard.record(800), false);
  assert.equal(guard.record(900), true);
});

test('SpamGuard slides the window: old messages expire', () => {
  const guard = new SpamGuard(options);
  guard.record(0);
  guard.record(100);
  guard.record(200);
  guard.record(300);
  // First four messages are now outside the 5 s window; only this one counts.
  assert.equal(guard.record(options.windowMs + 400), false);
  assert.equal(guard.record(options.windowMs + 500), false);
});

test('SpamGuard boundary: message exactly at the window edge is expired', () => {
  const guard = new SpamGuard({ windowMs: 1_000, maxMessages: 2 });
  guard.record(0);
  assert.equal(guard.record(1_000), false); // 0 is exactly windowMs old -> expired
  assert.equal(guard.record(1_001), true);
});

test('SpamGuardRegistry reuses one guard per key', () => {
  const registry = new SpamGuardRegistry(options);
  const first = registry.get('guild:user', 0);
  const same = registry.get('guild:user', 100);
  const other = registry.get('guild2:user', 100);
  assert.equal(first, same);
  assert.notEqual(first, other);
});

test('SpamGuardRegistry prunes idle guards after 10 windows', () => {
  const registry = new SpamGuardRegistry(options);
  const before = registry.get('guild:user', 0);
  const after = registry.get('guild:user', options.windowMs * 10 + PRUNE_TRIGGER);
  assert.notEqual(before, after);
});

// Larger than PRUNE_INTERVAL_MS (60 s) so the idle check actually runs.
const PRUNE_TRIGGER = 61_000;