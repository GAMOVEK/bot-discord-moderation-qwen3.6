import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldTriggerSpam, shouldTriggerRaid, pruneTimestamps, containsLink, countMentions } from '../src/lib/automod.js';
import { AutomodState } from '../src/lib/automodState.js';

// ── Benchmark: automod rules (T52) ─────────────────────────────────

test('benchmark: shouldTriggerSpam latency under load', () => {
  const timestamps = Array.from({ length: 1000 }, (_, i) => Date.now() - i * 1000);
  const now = Date.now();
  const iterations = 100_000;

  const start = performance.now();
  for (let i = 0; i < iterations; i++) {
    shouldTriggerSpam(timestamps, now, 10, 50);
  }
  const elapsed = performance.now() - start;
  const perCallMs = elapsed / iterations;

  // Hot-path rule evaluation should be sub-microsecond
  assert.ok(perCallMs < 0.01, `shouldTriggerSpam should be < 0.01ms/call, got ${perCallMs.toFixed(4)}ms`);
  console.log(`shouldTriggerSpam: ${perCallMs.toFixed(4)}ms/call (${iterations} calls in ${elapsed.toFixed(1)}ms)`);
});

test('benchmark: shouldTriggerRaid latency under load', () => {
  const joinTimestamps = Array.from({ length: 100 }, (_, i) => Date.now() - i * 500);
  const now = Date.now();
  const iterations = 100_000;

  const start = performance.now();
  for (let i = 0; i < iterations; i++) {
    shouldTriggerRaid(joinTimestamps, now, 60_000, 10);
  }
  const elapsed = performance.now() - start;
  const perCallMs = elapsed / iterations;

  assert.ok(perCallMs < 0.01, `shouldTriggerRaid should be < 0.01ms/call, got ${perCallMs.toFixed(4)}ms`);
  console.log(`shouldTriggerRaid: ${perCallMs.toFixed(4)}ms/call (${iterations} calls in ${elapsed.toFixed(1)}ms)`);
});

test('benchmark: pruneTimestamps latency under load', () => {
  const timestamps = Array.from({ length: 1000 }, (_, i) => Date.now() - i * 1000);
  const now = Date.now();
  const iterations = 1_000_000;

  const start = performance.now();
  for (let i = 0; i < iterations; i++) {
    pruneTimestamps(timestamps, now, 600_000);
  }
  const elapsed = performance.now() - start;
  const perCallMs = elapsed / iterations;

  assert.ok(perCallMs < 0.005, `pruneTimestamps should be < 0.005ms/call, got ${perCallMs.toFixed(4)}ms`);
  console.log(`pruneTimestamps: ${perCallMs.toFixed(4)}ms/call (${iterations} calls in ${elapsed.toFixed(1)}ms)`);
});

test('benchmark: containsLink latency under load', () => {
  const iterations = 1_000_000;
  const text = 'Hello https://example.com world';

  const start = performance.now();
  for (let i = 0; i < iterations; i++) {
    containsLink(text);
  }
  const elapsed = performance.now() - start;
  const perCallMs = elapsed / iterations;

  assert.ok(perCallMs < 0.01, `containsLink should be < 0.01ms/call, got ${perCallMs.toFixed(4)}ms`);
  console.log(`containsLink: ${perCallMs.toFixed(4)}ms/call (${iterations} calls in ${elapsed.toFixed(1)}ms)`);
});

test('benchmark: countMentions latency under load', () => {
  const iterations = 1_000_000;

  const start = performance.now();
  for (let i = 0; i < iterations; i++) {
    countMentions(3, 2, false);
  }
  const elapsed = performance.now() - start;
  const perCallMs = elapsed / iterations;

  assert.ok(perCallMs < 0.002, `countMentions should be < 0.002ms/call, got ${perCallMs.toFixed(4)}ms`);
  console.log(`countMentions: ${perCallMs.toFixed(4)}ms/call (${iterations} calls in ${elapsed.toFixed(1)}ms)`);
});

// ── Benchmark: AutomodState operations (T52) ───────────────────────

test('benchmark: AutomodState.recordMessage latency', () => {
  const state = new AutomodState();
  const now = Date.now();
  const iterations = 100_000;

  const start = performance.now();
  for (let i = 0; i < iterations; i++) {
    state.recordMessage('g1', 'ch1', 'u1', now + i);
  }
  const elapsed = performance.now() - start;
  const perCallMs = elapsed / iterations;

  assert.ok(perCallMs < 1.0, `recordMessage should be < 1.0ms/call, got ${perCallMs.toFixed(4)}ms`);
  console.log(`recordMessage: ${perCallMs.toFixed(4)}ms/call (${iterations} calls in ${elapsed.toFixed(1)}ms)`);
});

test('benchmark: AutomodState.isDuplicateMessage latency', () => {
  const state = new AutomodState();
  const now = Date.now();
  const iterations = 100_000;

  state.recordAction('msg1', now);
  state.recordAction('msg2', now);
  state.recordAction('msg3', now);

  const ids = ['msg1', 'msg2', 'msg3'];
  const start = performance.now();
  for (let i = 0; i < iterations; i++) {
    state.isDuplicateMessage(ids[i % 3], now + 1000);
  }
  const elapsed = performance.now() - start;
  const perCallMs = elapsed / iterations;

  assert.ok(perCallMs < 0.01, `isDuplicateMessage should be < 0.01ms/call, got ${perCallMs.toFixed(4)}ms`);
  console.log(`isDuplicateMessage: ${perCallMs.toFixed(4)}ms/call (${iterations} calls in ${elapsed.toFixed(1)}ms)`);
});
