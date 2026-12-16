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

test('containsLink: http(s) URLs and www. prefixes', () => {
  assert.equal(containsLink('see https://example.com/page'), true);
  assert.equal(containsLink('visit www.example.com'), true);
  assert.equal(containsLink('no links here'), false);
});

test('countMentions: users + roles + everyone', () => {
  assert.equal(countMentions(2, 1, false), 3);
  assert.equal(countMentions(0, 0, true), 1);
  assert.equal(countMentions(0, 0, false), 0);
});

test('exceedsLimit: strictly greater than max', () => {
  assert.equal(exceedsLimit(6, 5), true);
  assert.equal(exceedsLimit(5, 5), false);
  assert.equal(exceedsLimit(4, 5), false);
});

test('shouldTriggerSpam: more than max timestamps inside the window', () => {
  const now = 1_000_000;
  assert.equal(shouldTriggerSpam([now - 1000, now - 2000, now - 3000], now, 10, 2), true);
  assert.equal(shouldTriggerSpam([now - 1000, now - 2000], now, 10, 2), false);
  assert.equal(shouldTriggerSpam([now - 20_000, now - 15_000], now, 10, 0), false);
});

test('shouldTriggerRaid: more than maxJoins inside the window', () => {
  const now = 100_000;
  assert.equal(shouldTriggerRaid([now - 1000, now - 2000, now - 3000], now, 60_000, 2), true);
  assert.equal(shouldTriggerRaid([now - 1000, now - 2000], now, 60_000, 2), false);
  assert.equal(shouldTriggerRaid([now - 70_000], now, 60_000, 0), false);
});

test('pruneTimestamps: drops timestamps older than keepMs', () => {
  const now = 100_000;
  assert.deepEqual(pruneTimestamps([now - 5000, now - 70_000], now, 60_000), [now - 5000]);
  assert.deepEqual(pruneTimestamps([], now, 60_000), []);
});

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