import test from 'node:test';
import assert from 'node:assert/strict';
import { formatDuration, escapeMarkdown, truncate, discordTimestamp } from '../lib/format.js';

test('formatDuration: zero and negative values', () => {
  assert.equal(formatDuration(0), '0 s');
  assert.equal(formatDuration(-5), '0 s');
  assert.equal(formatDuration(Number.NaN), '0 s');
});

test('formatDuration: single unit', () => {
  assert.equal(formatDuration(1_000), '1 s');
  assert.equal(formatDuration(60_000), '1 min');
  assert.equal(formatDuration(3_600_000), '1 h');
  assert.equal(formatDuration(86_400_000), '1 j');
});

test('formatDuration: two units max', () => {
  assert.equal(formatDuration(3_660_000), '1 h 1 min');
  assert.equal(formatDuration(90_000), '1 min 30 s');
  assert.equal(formatDuration(86_400_000 + 3_600_000 + 60_000), '1 j 1 h');
});

test('formatDuration: sub-second values', () => {
  assert.equal(formatDuration(999), '0 s');
});

test('escapeMarkdown escapes discord special characters', () => {
  assert.equal(escapeMarkdown('hello *world*'), 'hello \\*world\\*');
  assert.equal(escapeMarkdown('`code` __bold__ |quote| >text'), '\\`code\\` \\_\\_bold\\_\\_ \\|quote\\| \\>text');
  assert.equal(escapeMarkdown('plain text'), 'plain text');
});

test('escapeMarkdown also escapes link and mention syntax', () => {
  assert.equal(escapeMarkdown('[click](https://evil.example)'), '\\[click\\](https://evil.example)');
  assert.equal(escapeMarkdown('<@123456789012345678>'), '\\<@123456789012345678\\>');
  assert.equal(escapeMarkdown('@everyone'), '@everyone');
});

test('escapeMarkdown escapes backslashes and flattens newlines', () => {
  assert.equal(escapeMarkdown('a\\b'), 'a\\\\b');
  assert.equal(escapeMarkdown('ligne 1\nligne 2\r\nligne 3'), 'ligne 1 ligne 2 ligne 3');
});

test('truncate keeps short text and cuts long text', () => {
  assert.equal(truncate('abc', 10), 'abc');
  assert.equal(truncate('abcdef', 3), 'ab…');
  assert.equal(truncate('abcdef', 6), 'abcdef');
});

test('truncate never splits a surrogate pair', () => {
  const withEmoji = 'a😀b';
  const cut = truncate(withEmoji, 3);
  assert.equal(cut, 'a…');
  assert.ok(!/[\uD800-\uDFFF]/.test(cut));
  assert.equal(truncate('😀😀', 2), '…');
  assert.equal(truncate('abc', 0), '');
});

test('discordTimestamp renders unix seconds with style', () => {
  const date = new Date(1_765_922_400_000);
  assert.equal(discordTimestamp(date), '<t:1765922400:f>');
  assert.equal(discordTimestamp(date, 'R'), '<t:1765922400:R>');
});