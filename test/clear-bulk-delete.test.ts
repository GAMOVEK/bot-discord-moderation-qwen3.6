import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

// ── bulkDelete edge cases (T51) ────────────────────────────────────
// Discord API: bulkDelete throws for messages older than 14 days.
// The clear command catches this error and returns a user-friendly message.

test('clear command: bulkDelete error for old messages is caught', () => {
  const code = readFileSync(join(__dirname, '..', 'src', 'commands', 'moderation', 'clear.ts'), 'utf8');
  assert.ok(code.includes('bulkDelete'));
  assert.ok(code.includes('Could not delete messages'));
  assert.ok(code.includes('14'));
  assert.ok(code.includes('catch'));
  assert.ok(code.includes('followUp') || code.includes('reply'));
});

test('clear command: defers reply before bulkDelete (prevents timeout)', () => {
  const code = readFileSync(join(__dirname, '..', 'src', 'commands', 'moderation', 'clear.ts'), 'utf8');
  // deferReply must come before bulkDelete to avoid interaction timeout
  const deferIdx = code.indexOf('deferReply');
  const bulkIdx = code.indexOf('bulkDelete');
  assert.ok(deferIdx > 0, 'clear command should call deferReply');
  assert.ok(bulkIdx > deferIdx, 'deferReply should come before bulkDelete');
});

test('clear command: amount capped at 100 by SlashCommandBuilder', () => {
  const code = readFileSync(join(__dirname, '..', 'src', 'commands', 'moderation', 'clear.ts'), 'utf8');
  assert.ok(code.includes('setMaxValue(100)'));
  assert.ok(code.includes('setMinValue(1)'));
});

test('clear command: records case after successful bulkDelete', () => {
  const code = readFileSync(join(__dirname, '..', 'src', 'commands', 'moderation', 'clear.ts'), 'utf8');
  assert.ok(code.includes('createCase'));
  assert.ok(code.includes("type: 'clear'") || code.includes('type: "clear"'));
  assert.ok(code.includes('postCaseLog'));
});

test('clear command: checks bot permissions before bulkDelete', () => {
  const code = readFileSync(join(__dirname, '..', 'src', 'commands', 'moderation', 'clear.ts'), 'utf8');
  assert.ok(code.includes("checkBotPermissions"));
  assert.ok(code.includes("ManageMessages"));
  assert.ok(code.includes("ReadMessageHistory"));
});

test('clear command: guild-only context set', () => {
  const code = readFileSync(join(__dirname, '..', 'src', 'commands', 'moderation', 'clear.ts'), 'utf8');
  assert.ok(code.includes('InteractionContextType.Guild'));
  assert.ok(code.includes('inCachedGuild'));
});
