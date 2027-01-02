import test from 'node:test';
import assert from 'node:assert/strict';
import { LIMITS, loadConfig } from '../config.js';

const ENV_KEYS = [
  'DISCORD_TOKEN',
  'GUILD_ID',
  'DB_PATH',
  'AUTOMOD_WINDOW_MS',
  'AUTOMOD_MAX_MESSAGES',
  'AUTOMOD_TIMEOUT_MS',
] as const;

function withEnv(overrides: Record<string, string | undefined>, fn: () => void): void {
  const previous = new Map<string, string | undefined>();
  for (const key of ENV_KEYS) {
    previous.set(key, process.env[key]);
    delete process.env[key];
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    fn();
  } finally {
    for (const key of ENV_KEYS) {
      const value = previous.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('loadConfig requires DISCORD_TOKEN', () => {
  withEnv({}, () => {
    assert.throws(() => loadConfig(), /DISCORD_TOKEN is required/);
  });
});

test('loadConfig uses defaults and accepts a valid GUILD_ID', () => {
  withEnv({ DISCORD_TOKEN: ' test-token ', GUILD_ID: '123456789012345678' }, () => {
    const config = loadConfig();
    assert.equal(config.token, 'test-token');
    assert.equal(config.guildId, '123456789012345678');
    assert.equal(config.dbPath, 'data/modbot.db');
    assert.deepEqual(config.automod, { windowMs: 5_000, maxMessages: 5, timeoutMs: 600_000 });
  });
});

test('loadConfig rejects malformed positive integers', () => {
  for (const raw of ['5abc', '1.5', '0', '-1', '+5']) {
    withEnv({ DISCORD_TOKEN: 'x', AUTOMOD_WINDOW_MS: raw }, () => {
      assert.throws(() => loadConfig(), /Invalid AUTOMOD_WINDOW_MS/);
    });
  }
});

test('loadConfig rejects invalid GUILD_ID values', () => {
  withEnv({ DISCORD_TOKEN: 'x', GUILD_ID: 'not-a-snowflake' }, () => {
    assert.throws(() => loadConfig(), /Invalid GUILD_ID/);
  });
});

test('loadConfig clamps the automod timeout to the Discord maximum', () => {
  withEnv({ DISCORD_TOKEN: 'x', AUTOMOD_TIMEOUT_MS: String(LIMITS.maxAutomodTimeoutMs + 1) }, () => {
    assert.equal(loadConfig().automod.timeoutMs, LIMITS.maxAutomodTimeoutMs);
  });
});
