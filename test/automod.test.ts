import test from 'node:test';
import assert from 'node:assert/strict';
import {
  containsLink,
  countMentions,
  exceedsLimit,
  pruneTimestamps,
  shouldTriggerRaid,
  shouldTriggerSpam,
} from '../src/lib/automod.js';
import { AutomodState } from '../src/lib/automodState.js';

// ── containsLink ──────────────────────────────────────────────

test('containsLink: http(s) URLs and www. prefixes', () => {
  assert.equal(containsLink('see https://example.com/page'), true);
  assert.equal(containsLink('visit www.example.com'), true);
  assert.equal(containsLink('no links here'), false);
});

test('containsLink: edge cases', () => {
  assert.equal(containsLink('http://localhost:3000'), true);
  assert.equal(containsLink('https://sub.domain.co.uk/path?q=1'), true);
  assert.equal(containsLink('www.test.org'), true);
  assert.equal(containsLink('check out this https://short.link/x'), true);
  assert.equal(containsLink('just text with no url'), false);
  assert.equal(containsLink(''), false);
});

// ── countMentions ─────────────────────────────────────────────

test('countMentions: users + roles + everyone', () => {
  assert.equal(countMentions(2, 1, false), 3);
  assert.equal(countMentions(0, 0, true), 1);
  assert.equal(countMentions(0, 0, false), 0);
});

test('countMentions: only user mentions', () => {
  assert.equal(countMentions(5, 0, false), 5);
});

test('countMentions: only role mentions', () => {
  assert.equal(countMentions(0, 3, false), 3);
});

test('countMentions: everyone + users + roles combined', () => {
  assert.equal(countMentions(2, 2, true), 5);
});

// ── exceedsLimit ──────────────────────────────────────────────

test('exceedsLimit: strictly greater than max', () => {
  assert.equal(exceedsLimit(6, 5), true);
  assert.equal(exceedsLimit(5, 5), false);
  assert.equal(exceedsLimit(4, 5), false);
});

test('exceedsLimit: max of 0', () => {
  assert.equal(exceedsLimit(1, 0), true);
  assert.equal(exceedsLimit(0, 0), false);
});

// ── shouldTriggerSpam ─────────────────────────────────────────

test('shouldTriggerSpam: more than max timestamps inside the window', () => {
  const now = 1_000_000;
  assert.equal(shouldTriggerSpam([now - 1000, now - 2000, now - 3000], now, 10, 2), true);
  assert.equal(shouldTriggerSpam([now - 1000, now - 2000], now, 10, 2), false);
  assert.equal(shouldTriggerSpam([now - 20_000, now - 15_000], now, 10, 0), false);
});

test('shouldTriggerSpam: timestamps at window boundary', () => {
  const now = 1_000_000;
  const windowS = 10;
  // Exactly at cutoff (now - 10000) should NOT be included (strictly > cutoff)
  // only 1 timestamp inside window, max=0 → 1 > 0 → true
  assert.equal(shouldTriggerSpam([now - 10_000, now - 9_000], now, windowS, 0), true);
  // Both at or before cutoff → 0 inside → false
  assert.equal(shouldTriggerSpam([now - 10_000], now, windowS, 0), false);
  // Just inside cutoff
  assert.equal(shouldTriggerSpam([now - 10_000 + 1, now - 9_000], now, windowS, 0), true);
});

test('shouldTriggerSpam: empty timestamps', () => {
  const now = 1_000_000;
  assert.equal(shouldTriggerSpam([], now, 10, 0), false);
});

test('shouldTriggerSpam: all timestamps outside window', () => {
  const now = 1_000_000;
  assert.equal(shouldTriggerSpam([now - 20_000, now - 30_000], now, 10, 5), false);
});

// ── shouldTriggerRaid ─────────────────────────────────────────

test('shouldTriggerRaid: more than maxJoins inside the window', () => {
  const now = 100_000;
  assert.equal(shouldTriggerRaid([now - 1000, now - 2000, now - 3000], now, 60_000, 2), true);
  assert.equal(shouldTriggerRaid([now - 1000, now - 2000], now, 60_000, 2), false);
  assert.equal(shouldTriggerRaid([now - 70_000], now, 60_000, 0), false);
});

test('shouldTriggerRaid: empty timestamps', () => {
  const now = 100_000;
  assert.equal(shouldTriggerRaid([], now, 60_000, 0), false);
});

test('shouldTriggerRaid: timestamps outside window', () => {
  const now = 100_000;
  assert.equal(shouldTriggerRaid([now - 120_000, now - 200_000], now, 60_000, 10), false);
});

// ── pruneTimestamps ──────────────────────────────────────────

test('pruneTimestamps: drops timestamps older than keepMs', () => {
  const now = 100_000;
  assert.deepEqual(pruneTimestamps([now - 5000, now - 70_000], now, 60_000), [now - 5000]);
  assert.deepEqual(pruneTimestamps([], now, 60_000), []);
});

test('pruneTimestamps: keeps all recent timestamps', () => {
  const now = 100_000;
  const result = pruneTimestamps([now - 1000, now - 2000, now - 3000], now, 60_000);
  assert.equal(result.length, 3);
});

test('pruneTimestamps: drops all old timestamps', () => {
  const now = 100_000;
  assert.deepEqual(pruneTimestamps([now - 100_000, now - 200_000], now, 60_000), []);
});

// ── AutomodState ─────────────────────────────────────────────

test('AutomodState.recordMessage: per-user timestamps, pruned', () => {
  const state = new AutomodState();
  const now = 1_000_000;
  state.recordMessage('g', 'c', 'u', now - 5000);
  const result = state.recordMessage('g', 'c', 'u', now);
  assert.equal(result.length, 2);
  assert.equal(state.recordMessage('g', 'c', 'other', now).length, 1);
});

test('AutomodState.recordJoin: per-guild join timestamps', () => {
  const state = new AutomodState();
  const now = 1_000_000;
  state.recordJoin('g1', now - 1000);
  assert.equal(state.recordJoin('g1', now).length, 2);
  assert.equal(state.recordJoin('g2', now).length, 1);
});

test('AutomodState.recordMessage: different channels are independent', () => {
  const state = new AutomodState();
  const now = 1_000_000;
  state.recordMessage('g', 'c1', 'u', now);
  assert.equal(state.recordMessage('g', 'c2', 'u', now).length, 1);
});

test('AutomodState.recordMessage: prunes old timestamps beyond MESSAGE_KEEP_MS', () => {
  const state = new AutomodState();
  const now = 1_000_000;
  state.recordMessage('g', 'c', 'u', now - 2_000_000); // beyond 30 min
  state.recordMessage('g', 'c', 'u', now - 1000);       // recent
  const result = state.recordMessage('g', 'c', 'u', now);
  assert.equal(result.length, 2);
  assert.ok(result.every((t) => now - t < 2_000_000));
});

test('AutomodState.recordJoin: prunes join timestamps beyond 1 minute', () => {
  const state = new AutomodState();
  const now = 1_000_000;
  state.recordJoin('g', now - 61_000);  // beyond 60s join keep
  state.recordJoin('g', now);
  const result = state.recordJoin('g', now + 1000);
  assert.ok(result.every((t) => (now + 1000) - t <= 60_000));
});
