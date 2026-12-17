import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_TIMEOUT_SECONDS, formatDuration, parseDuration } from '../src/lib/duration.js';

test('parseDuration: single units', () => {
  assert.equal(parseDuration('30s'), 30);
  assert.equal(parseDuration('10m'), 600);
  assert.equal(parseDuration('2h'), 7200);
  assert.equal(parseDuration('1d'), 86400);
  assert.equal(parseDuration('1w'), 604800);
});

test('parseDuration: combinations, case and whitespace', () => {
  assert.equal(parseDuration('1h30m'), 5400);
  assert.equal(parseDuration('2D 4H'), 2 * 86400 + 4 * 3600);
});

test('parseDuration: invalid input returns null', () => {
  assert.equal(parseDuration(''), null);
  assert.equal(parseDuration('abc'), null);
  assert.equal(parseDuration('0s'), null);
  assert.equal(parseDuration('10x'), null);
  assert.equal(parseDuration('10 20'), null);
  assert.equal(parseDuration('1s2x'), null);
});

test('MAX_TIMEOUT_SECONDS is 28 days', () => {
  assert.equal(MAX_TIMEOUT_SECONDS, 28 * 86400);
});

test('formatDuration: breaks into w/d/h/m/s parts', () => {
  assert.equal(formatDuration(5400), '1h 30m');
  assert.equal(formatDuration(60), '1m');
  assert.equal(formatDuration(30), '30s');
  assert.equal(formatDuration(90061), '1d 1h 1m 1s');
  assert.equal(formatDuration(0), '0s');
});

test('formatDuration: weeks output', () => {
  assert.equal(formatDuration(604800), '1w');
  assert.equal(formatDuration(604800 + 86400), '1w 1d');
});

test('parseDuration: large valid durations', () => {
  assert.equal(parseDuration('1w2d3h4m5s'), 1 * 604800 + 2 * 86400 + 3 * 3600 + 4 * 60 + 5);
  assert.equal(parseDuration('28d'), MAX_TIMEOUT_SECONDS);
});
