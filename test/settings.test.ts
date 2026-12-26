import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {
  AUTOMOD_ACTIONS,
  getSettings,
  updateSettings,
  type GuildSettings,
  type SettingsPatch,
} from '../src/db/settings.js';

function createTestCtx() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE guild_settings (
      guild_id TEXT PRIMARY KEY,
      modlog_channel_id TEXT,
      message_log_enabled INTEGER NOT NULL DEFAULT 0,
      message_log_channel_id TEXT,
      automod_enabled INTEGER NOT NULL DEFAULT 0,
      anti_spam_enabled INTEGER NOT NULL DEFAULT 0,
      anti_spam_max INTEGER NOT NULL DEFAULT 5,
      anti_spam_window_s INTEGER NOT NULL DEFAULT 10,
      anti_spam_action TEXT NOT NULL DEFAULT 'timeout',
      anti_spam_duration_s INTEGER NOT NULL DEFAULT 600,
      anti_links_enabled INTEGER NOT NULL DEFAULT 0,
      anti_links_action TEXT NOT NULL DEFAULT 'delete',
      anti_mentions_enabled INTEGER NOT NULL DEFAULT 0,
      anti_mentions_max INTEGER NOT NULL DEFAULT 10,
      anti_mentions_action TEXT NOT NULL DEFAULT 'delete',
      anti_raid_enabled INTEGER NOT NULL DEFAULT 0,
      anti_raid_joins_per_min INTEGER NOT NULL DEFAULT 10,
      anti_raid_action TEXT NOT NULL DEFAULT 'kick'
    );
  `);
  const cache = {
    statements: {
      get(sql: string) {
        return db.prepare(sql);
      },
    },
  };
  return { db, cache };
}

function ensureRow(ctx: { db: Database.Database }, guildId: string): void {
  ctx.db.prepare(
    'INSERT OR IGNORE INTO guild_settings (guild_id) VALUES (?)',
  ).run(guildId);
}

// getSettings calls ensureRow internally, so we just need the schema.

test('getSettings: returns defaults for a new guild', () => {
  const ctx = createTestCtx();
  ensureRow(ctx, 'g1');
  const settings = getSettings(ctx, 'g1');
  assert.equal(settings.guildId, 'g1');
  assert.equal(settings.modlogChannelId, null);
  assert.equal(settings.messageLogEnabled, false);
  assert.equal(settings.messageLogChannelId, null);
  assert.equal(settings.automodEnabled, false);
  assert.equal(settings.antiSpam.enabled, false);
  assert.equal(settings.antiSpam.max, 5);
  assert.equal(settings.antiSpam.windowS, 10);
  assert.equal(settings.antiSpam.action, 'timeout');
  assert.equal(settings.antiSpam.durationS, 600);
  assert.equal(settings.antiLinks.enabled, false);
  assert.equal(settings.antiLinks.action, 'delete');
  assert.equal(settings.antiMentions.enabled, false);
  assert.equal(settings.antiMentions.max, 10);
  assert.equal(settings.antiMentions.action, 'delete');
  assert.equal(settings.antiRaid.enabled, false);
  assert.equal(settings.antiRaid.joinsPerMin, 10);
  assert.equal(settings.antiRaid.action, 'kick');
});

test('getSettings: auto-creates row for unknown guild', () => {
  const ctx = createTestCtx();
  const settings = getSettings(ctx, 'unknown');
  assert.equal(settings.guildId, 'unknown');
  assert.equal(settings.automodEnabled, false);
});

test('updateSettings: set modlog channel', () => {
  const ctx = createTestCtx();
  ensureRow(ctx, 'g1');
  updateSettings(ctx, 'g1', { modlogChannelId: 'ch123' });
  const settings = getSettings(ctx, 'g1');
  assert.equal(settings?.modlogChannelId, 'ch123');
});

test('updateSettings: set message log channel', () => {
  const ctx = createTestCtx();
  ensureRow(ctx, 'g1');
  updateSettings(ctx, 'g1', { messageLogChannelId: 'chlog' });
  const settings = getSettings(ctx, 'g1');
  assert.equal(settings?.messageLogChannelId, 'chlog');
  // Other fields untouched
  assert.equal(settings?.messageLogEnabled, false);
});

test('updateSettings: enable message log toggle', () => {
  const ctx = createTestCtx();
  ensureRow(ctx, 'g1');
  updateSettings(ctx, 'g1', { messageLogEnabled: true });
  const settings = getSettings(ctx, 'g1');
  assert.equal(settings?.messageLogEnabled, true);
  assert.equal(settings?.messageLogChannelId, null);
});

test('updateSettings: message log roundtrip keeps both fields', () => {
  const ctx = createTestCtx();
  ensureRow(ctx, 'g1');
  updateSettings(ctx, 'g1', { messageLogEnabled: true, messageLogChannelId: 'chlog' });
  const settings = getSettings(ctx, 'g1');
  assert.equal(settings?.messageLogEnabled, true);
  assert.equal(settings?.messageLogChannelId, 'chlog');
  // Clear channel to null
  const updated = updateSettings(ctx, 'g1', { messageLogChannelId: null });
  assert.equal(updated?.messageLogEnabled, true);
  assert.equal(updated?.messageLogChannelId, null);
});

test('updateSettings: enable automod', () => {
  const ctx = createTestCtx();
  ensureRow(ctx, 'g1');
  updateSettings(ctx, 'g1', { automodEnabled: true });
  const settings = getSettings(ctx, 'g1');
  assert.equal(settings?.automodEnabled, true);
});

test('updateSettings: patch anti-spam', () => {
  const ctx = createTestCtx();
  ensureRow(ctx, 'g1');
  updateSettings(ctx, 'g1', { antiSpam: { enabled: true, max: 10, windowS: 20, action: 'ban', durationS: 3600 } });
  const settings = getSettings(ctx, 'g1');
  assert.equal(settings?.antiSpam.enabled, true);
  assert.equal(settings?.antiSpam.max, 10);
  assert.equal(settings?.antiSpam.windowS, 20);
  assert.equal(settings?.antiSpam.action, 'ban');
  assert.equal(settings?.antiSpam.durationS, 3600);
});

test('updateSettings: patch anti-links action', () => {
  const ctx = createTestCtx();
  ensureRow(ctx, 'g1');
  updateSettings(ctx, 'g1', { antiLinks: { enabled: true, action: 'timeout' } });
  const settings = getSettings(ctx, 'g1');
  assert.equal(settings?.antiLinks.enabled, true);
  assert.equal(settings?.antiLinks.action, 'timeout');
});

test('updateSettings: patch anti-mentions', () => {
  const ctx = createTestCtx();
  ensureRow(ctx, 'g1');
  updateSettings(ctx, 'g1', { antiMentions: { enabled: true, max: 5, action: 'kick' } });
  const settings = getSettings(ctx, 'g1');
  assert.equal(settings?.antiMentions.enabled, true);
  assert.equal(settings?.antiMentions.max, 5);
  assert.equal(settings?.antiMentions.action, 'kick');
});

test('updateSettings: patch anti-raid', () => {
  const ctx = createTestCtx();
  ensureRow(ctx, 'g1');
  updateSettings(ctx, 'g1', { antiRaid: { enabled: true, joinsPerMin: 5, action: 'ban' } });
  const settings = getSettings(ctx, 'g1');
  assert.equal(settings?.antiRaid.enabled, true);
  assert.equal(settings?.antiRaid.joinsPerMin, 5);
  assert.equal(settings?.antiRaid.action, 'ban');
});

test('updateSettings: disable a rule preserves other settings', () => {
  const ctx = createTestCtx();
  ensureRow(ctx, 'g1');
  updateSettings(ctx, 'g1', {
    antiSpam: { enabled: true, max: 10, action: 'timeout' },
    antiLinks: { enabled: true },
  });
  updateSettings(ctx, 'g1', { antiLinks: { enabled: false } });
  const settings = getSettings(ctx, 'g1');
  assert.equal(settings?.antiSpam.enabled, true);
  assert.equal(settings?.antiSpam.max, 10);
  assert.equal(settings?.antiLinks.enabled, false);
});

test('AUTOMOD_ACTIONS: contains all four actions', () => {
  assert.deepEqual(AUTOMOD_ACTIONS, ['delete', 'timeout', 'kick', 'ban']);
  assert.equal(AUTOMOD_ACTIONS.length, 4);
});

test('updateSettings: guild-scoped isolation', () => {
  const ctx = createTestCtx();
  ensureRow(ctx, 'g1');
  ensureRow(ctx, 'g2');
  updateSettings(ctx, 'g1', { automodEnabled: true });
  const s1 = getSettings(ctx, 'g1');
  const s2 = getSettings(ctx, 'g2');
  assert.equal(s1?.automodEnabled, true);
  assert.equal(s2?.automodEnabled, false);
});

test('getSettings + updateSettings: partial anti-spam patch preserves defaults', () => {
  const ctx = createTestCtx();
  ensureRow(ctx, 'g1');
  updateSettings(ctx, 'g1', { antiSpam: { enabled: true, action: 'ban' } });
  const settings = getSettings(ctx, 'g1');
  assert.equal(settings?.antiSpam.enabled, true);
  assert.equal(settings?.antiSpam.action, 'ban');
  // Defaults preserved for unchanged fields
  assert.equal(settings?.antiSpam.max, 5);
  assert.equal(settings?.antiSpam.windowS, 10);
  assert.equal(settings?.antiSpam.durationS, 600);
});

test('updateSettings: disable anti-spam keeps other anti-spam fields', () => {
  const ctx = createTestCtx();
  ensureRow(ctx, 'g1');
  updateSettings(ctx, 'g1', { antiSpam: { enabled: true, max: 15, windowS: 25, action: 'timeout', durationS: 1800 } });
  updateSettings(ctx, 'g1', { antiSpam: { enabled: false } });
  const settings = getSettings(ctx, 'g1');
  assert.equal(settings?.antiSpam.enabled, false);
  assert.equal(settings?.antiSpam.max, 15);
  assert.equal(settings?.antiSpam.windowS, 25);
  assert.equal(settings?.antiSpam.action, 'timeout');
  assert.equal(settings?.antiSpam.durationS, 1800);
});
