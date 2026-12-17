import test from 'node:test';
import assert from 'node:assert/strict';
import { AutomodState } from '../src/lib/automodState.js';

test('AutomodState.recordMessage: per-user timestamps, pruned', () => {
  const state = new AutomodState();
  const now = 1_000_000;
  state.recordMessage('g', 'c', 'u', now - 5000);
  const result = state.recordMessage('g', 'c', 'u', now);
  assert.equal(result.length, 2);
  assert.equal(state.recordMessage('g', 'c', 'other', now).length, 1);
});

test('AutomodState.recordMessage: different channels are independent', () => {
  const state = new AutomodState();
  const now = 1_000_000;
  state.recordMessage('g', 'c1', 'u', now);
  assert.equal(state.recordMessage('g', 'c2', 'u', now).length, 1);
});

test('AutomodState.recordJoin: per-guild join timestamps', () => {
  const state = new AutomodState();
  const now = 1_000_000;
  state.recordJoin('g1', now - 1000);
  assert.equal(state.recordJoin('g1', now).length, 2);
  assert.equal(state.recordJoin('g2', now).length, 1);
});

test('AutomodState.recordMessage: prunes old timestamps beyond MESSAGE_KEEP_MS', () => {
  const state = new AutomodState();
  const now = 1_000_000;
  // MESSAGE_KEEP_MS = 10 min = 600_000 ms
  state.recordMessage('g', 'c', 'u', now - 601_000); // too old
  state.recordMessage('g', 'c', 'u', now - 1000);     // recent
  const result = state.recordMessage('g', 'c', 'u', now);
  assert.equal(result.length, 2);
  // The old timestamp should have been pruned
  assert.ok(result.every((t) => now - t < 601_000));
});

test('AutomodState.recordJoin: prunes join timestamps beyond 1 minute', () => {
  const state = new AutomodState();
  const now = 1_000_000;
  state.recordJoin('g', now - 61_000);  // beyond 60s join keep
  state.recordJoin('g', now);
  const result = state.recordJoin('g', now + 1000);
  // Only the recent joins should remain
  assert.ok(result.every((t) => (now + 1000) - t <= 60_000));
});
