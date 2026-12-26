import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EmbedBuilder,
  type Guild,
  type GuildChannel,
  type GuildMember,
  type User,
} from 'discord.js';
import {
  postCaseLog,
  postJoinLog,
  postLeaveLog,
  postMessageDeleteLog,
  postMessageEditLog,
} from '../src/lib/modlog.js';
import type { AppContext } from '../src/context.js';
import type { DB } from '../src/db/index.js';

// ── Helpers ─────────────────────────────────────────────────

function createMockDB(): DB {
  return {} as DB;
}

function createMockCache(db: DB) {
  return { statements: { get(_sql: string) { return db.prepare(_sql); } } };
}

function createMockAppContext(db: DB): AppContext {
  return { db, cache: createMockCache(db) };
}

function createMockUser(overrides: Partial<User> = {}): User {
  return {
    id: overrides.id ?? 'user1',
    bot: false,
    tag: overrides.tag ?? 'user1#0001',
    username: overrides.username ?? 'user1',
    discriminator: overrides.discriminator ?? '0001',
    avatar: overrides.avatar ?? null,
    banner: overrides.banner ?? null,
    accentColor: overrides.accentColor ?? null,
    createdTimestamp: overrides.createdTimestamp ?? Date.now(),
    displayAvatarURL: overrides.displayAvatarURL ?? null,
    toString: overrides.toString ?? (() => `<@user1>`),
    ...overrides,
  } as User;
}

interface MockGuildOptions {
  id?: string;
  modlogChannelId?: string;
  messageLogChannelId?: string;
  channelSendError?: Error;
  channelNotSendable?: boolean;
}

function createMockGuild(opts: MockGuildOptions = {}): Guild {
  const sentEmbeds: any[][] = [];
  const channels = new Map<string, any>();

  if (opts.modlogChannelId) {
    channels.set(opts.modlogChannelId, {
      id: opts.modlogChannelId,
      isSendable: () => !opts.channelNotSendable,
      send: async ({ embeds }: { embeds: any[] }) => {
        if (opts.channelSendError) throw opts.channelSendError;
        sentEmbeds.push(embeds);
      },
    });
  }

  if (opts.messageLogChannelId) {
    channels.set(opts.messageLogChannelId, {
      id: opts.messageLogChannelId,
      isSendable: () => !opts.channelNotSendable,
      send: async ({ embeds }: { embeds: any[] }) => {
        if (opts.channelSendError) throw opts.channelSendError;
        sentEmbeds.push(embeds);
      },
    });
  }

  const guild = {
    id: opts.id ?? 'guild1',
    members: {
      me: { id: 'bot1', user: createMockUser({ id: 'bot1', bot: true }) } as GuildMember,
      cache: new Map(),
    } as Guild['members'],
    channels: {
      fetch: async (id: string) => channels.get(id) ?? null,
      cache: channels,
    } as Guild['channels'],
  } as unknown as Guild;

  return guild;
}

function createMockMember(overrides: Partial<GuildMember> = {}): GuildMember {
  const user = overrides.user ?? createMockUser();
  return {
    id: overrides.id ?? user.id,
    user,
    displayName: overrides.displayName ?? user.username,
    guild: overrides.guild,
    ...overrides,
  } as GuildMember;
}

/**
 * Build a mock DB with cases and settings support.
 * Returns { db, cases, settings }.
 */
function setupMockDB(guildId = 'guild1') {
  const cases: Array<{
    id: number;
    guild_id: string;
    type: string;
    user_id: string;
    moderator_id: string;
    channel_id: string | null;
    reason: string | null;
    duration_s: number | null;
    created_at: number;
  }> = [];

  const settings = new Map<string, Record<string, any>>();

  const db = createMockDB();
  db.prepare = function (sql: string) {
    const trimmed = sql.trim().toUpperCase();

    if (trimmed.includes('INSERT OR IGNORE INTO GUILD_SETTINGS')) {
      return {
        run: (..._args: any[]) => ({ lastInsertRowid: 1, changes: 0 }),
        get: (..._args: any[]) => {
          const gid = _args[0];
          return settings.get(String(gid)) ?? null;
        },
        all: () => [],
      };
    }

    if (trimmed.includes('SELECT') && trimmed.includes('FROM GUILD_SETTINGS')) {
      return {
        get: (...args: any[]) => settings.get(String(args[0])) ?? null,
        run: () => ({ lastInsertRowid: 0, changes: 0 }),
        all: () => [],
      };
    }

    if (trimmed.includes('SELECT') && trimmed.includes('FROM CASES')) {
      return {
        get: (...args: any[]) => {
          const [gid, id] = args;
          return cases.find(c => c.guild_id === gid && c.id === id) ?? null;
        },
        run: () => ({ lastInsertRowid: 0, changes: 0 }),
        all: () => [],
      };
    }

    if (trimmed.includes('INSERT INTO CASES')) {
      const [gid, type, userId, modId, chId, reason, durationS] = args;
      const row = {
        id: cases.length + 1,
        guild_id: gid,
        type,
        user_id: userId,
        moderator_id: modId,
        channel_id: chId ?? null,
        reason: reason ?? null,
        duration_s: durationS ?? null,
        created_at: Date.now(),
      };
      cases.push(row);
      return {
        run: (..._args: any[]) => ({ lastInsertRowid: row.id, changes: 1 }),
        get: () => row,
        all: () => [],
      };
    }

    return {
      run: () => ({ lastInsertRowid: 0, changes: 0 }),
      get: () => null,
      all: () => [],
    };
  } as never;

  db.transaction = ((fn: any) => fn) as never;

  return { db, cases, settings };
}

function getSentEmbeds(guild: Guild): any[][] {
  const ch = guild.channels as any;
  const modlogCh = ch.cache.get(ch.cache.keys().next().value);
  return modlogCh?._sentEmbeds ?? [];
}

// We need access to sent embeds, so let's refactor createMockGuild slightly
// to expose them via a property.
function createTrackingGuild(opts: MockGuildOptions = {}): Guild & { _sentEmbeds: any[][] } {
  const sentEmbeds: any[][] = [];
  const channels = new Map<string, any>();

  if (opts.modlogChannelId) {
    channels.set(opts.modlogChannelId, {
      id: opts.modlogChannelId,
      isSendable: () => !opts.channelNotSendable,
      send: async ({ embeds }: { embeds: any[] }) => {
        if (opts.channelSendError) throw opts.channelSendError;
        sentEmbeds.push(embeds);
      },
    });
  }

  if (opts.messageLogChannelId) {
    channels.set(opts.messageLogChannelId, {
      id: opts.messageLogChannelId,
      isSendable: () => !opts.channelNotSendable,
      send: async ({ embeds }: { embeds: any[] }) => {
        if (opts.channelSendError) throw opts.channelSendError;
        sentEmbeds.push(embeds);
      },
    });
  }

  const guild = {
    id: opts.id ?? 'guild1',
    _sentEmbeds: sentEmbeds,
    members: {
      me: { id: 'bot1', user: createMockUser({ id: 'bot1', bot: true }) } as GuildMember,
      cache: new Map(),
    } as Guild['members'],
    channels: {
      fetch: async (id: string) => channels.get(id) ?? null,
      cache: channels,
    } as Guild['channels'],
  } as unknown as Guild & { _sentEmbeds: any[][] };

  return guild;
}

// ── postCaseLog ───────────────────────────────────────────────

test('postCaseLog: sends embed when modlog channel configured', async () => {
  const { db, cases, settings } = setupMockDB();
  cases.push({
    id: 1, guild_id: 'guild1', type: 'ban', user_id: 'user1',
    moderator_id: 'mod1', channel_id: null, reason: 'Toxic behavior',
    duration_s: null, created_at: Date.now(),
  });
  settings.set('guild1', {
    guild_id: 'guild1', modlog_channel_id: 'modlog-ch',
    message_log_enabled: 0, message_log_channel_id: null,
    automod_enabled: 0, anti_spam_enabled: 0, anti_spam_max: 5,
    anti_spam_window_s: 10, anti_spam_action: 'timeout',
    anti_spam_duration_s: 600, anti_links_enabled: 0,
    anti_links_action: 'delete', anti_mentions_enabled: 0,
    anti_mentions_max: 10, anti_mentions_action: 'delete',
    anti_raid_enabled: 0, anti_raid_joins_per_min: 10,
    anti_raid_action: 'kick',
  });

  const ctx = createMockAppContext(db);
  const guild = createTrackingGuild({ modlogChannelId: 'modlog-ch' });

  await postCaseLog(ctx, guild, 1);

  assert.equal(guild._sentEmbeds.length, 1, 'should send exactly one embed');
  const embedData = guild._sentEmbeds[0][0].toJSON();
  assert.equal(embedData.title, 'Case #1: ban');
});

test('postCaseLog: embed contains user, moderator, and reason fields', async () => {
  const { db, cases, settings } = setupMockDB();
  cases.push({
    id: 42, guild_id: 'guild1', type: 'timeout', user_id: 'user2',
    moderator_id: 'mod2', channel_id: null, reason: 'Spam',
    duration_s: 600, created_at: Date.now(),
  });
  settings.set('guild1', {
    guild_id: 'guild1', modlog_channel_id: 'modlog-ch',
    message_log_enabled: 0, message_log_channel_id: null,
    automod_enabled: 0, anti_spam_enabled: 0, anti_spam_max: 5,
    anti_spam_window_s: 10, anti_spam_action: 'timeout',
    anti_spam_duration_s: 600, anti_links_enabled: 0,
    anti_links_action: 'delete', anti_mentions_enabled: 0,
    anti_mentions_max: 10, anti_mentions_action: 'delete',
    anti_raid_enabled: 0, anti_raid_joins_per_min: 10,
    anti_raid_action: 'kick',
  });

  const ctx = createMockAppContext(db);
  const guild = createTrackingGuild({ modlogChannelId: 'modlog-ch' });

  await postCaseLog(ctx, guild, 42);

  assert.equal(guild._sentEmbeds.length, 1);
  const embedData = guild._sentEmbeds[0][0].toJSON();
  const fields = embedData.fields as Array<{ name: string; value: string }>;

  assert.ok(fields.some(f => f.name === 'User' && f.value === '<@user2>'), 'should have User field');
  assert.ok(fields.some(f => f.name === 'Moderator' && f.value === '<@mod2>'), 'should have Moderator field');
  assert.ok(fields.some(f => f.name === 'Reason' && f.value === 'Spam'), 'should have Reason field');
  assert.ok(fields.some(f => f.name === 'Duration' && f.value === '10m'), 'should have Duration field with 10m');
});

test('postCaseLog: includes duration when present', async () => {
  const { db, cases, settings } = setupMockDB();
  cases.push({
    id: 3, guild_id: 'guild1', type: 'mute', user_id: 'user3',
    moderator_id: 'mod3', channel_id: null, reason: 'Repeated warnings',
    duration_s: 3600, created_at: Date.now(),
  });
  settings.set('guild1', {
    guild_id: 'guild1', modlog_channel_id: 'modlog-ch',
    message_log_enabled: 0, message_log_channel_id: null,
    automod_enabled: 0, anti_spam_enabled: 0, anti_spam_max: 5,
    anti_spam_window_s: 10, anti_spam_action: 'timeout',
    anti_spam_duration_s: 600, anti_links_enabled: 0,
    anti_links_action: 'delete', anti_mentions_enabled: 0,
    anti_mentions_max: 10, anti_mentions_action: 'delete',
    anti_raid_enabled: 0, anti_raid_joins_per_min: 10,
    anti_raid_action: 'kick',
  });

  const ctx = createMockAppContext(db);
  const guild = createTrackingGuild({ modlogChannelId: 'modlog-ch' });

  await postCaseLog(ctx, guild, 3);

  assert.equal(guild._sentEmbeds.length, 1);
  const embedData = guild._sentEmbeds[0][0].toJSON();
  const fields = embedData.fields as Array<{ name: string; value: string }>;
  assert.ok(fields.some(f => f.name === 'Duration' && f.value === '1h'), 'duration 3600s should format as 1h');
});

test('postCaseLog: no Duration field when duration_s is null', async () => {
  const { db, cases, settings } = setupMockDB();
  cases.push({
    id: 5, guild_id: 'guild1', type: 'warn', user_id: 'user1',
    moderator_id: 'mod1', channel_id: null, reason: 'Test',
    duration_s: null, created_at: Date.now(),
  });
  settings.set('guild1', {
    guild_id: 'guild1', modlog_channel_id: 'modlog-ch',
    message_log_enabled: 0, message_log_channel_id: null,
    automod_enabled: 0, anti_spam_enabled: 0, anti_spam_max: 5,
    anti_spam_window_s: 10, anti_spam_action: 'timeout',
    anti_spam_duration_s: 600, anti_links_enabled: 0,
    anti_links_action: 'delete', anti_mentions_enabled: 0,
    anti_mentions_max: 10, anti_mentions_action: 'delete',
    anti_raid_enabled: 0, anti_raid_joins_per_min: 10,
    anti_raid_action: 'kick',
  });

  const ctx = createMockAppContext(db);
  const guild = createTrackingGuild({ modlogChannelId: 'modlog-ch' });

  await postCaseLog(ctx, guild, 5);

  assert.equal(guild._sentEmbeds.length, 1);
  const embedData = guild._sentEmbeds[0][0].toJSON();
  const fields = embedData.fields as Array<{ name: string; value: string }>;
  assert.ok(!fields.some(f => f.name === 'Duration'), 'should not have Duration field when null');
});

test('postCaseLog: skips when modlog channel not configured', async () => {
  const { db, cases } = setupMockDB();
  cases.push({
    id: 1, guild_id: 'guild1', type: 'warn', user_id: 'user1',
    moderator_id: 'mod1', channel_id: null, reason: 'Test',
    duration_s: null, created_at: Date.now(),
  });
  // No settings set -> modlog_channel_id will be undefined/null

  const ctx = createMockAppContext(db);
  const guild = createTrackingGuild({});

  await postCaseLog(ctx, guild, 1);

  assert.equal(guild._sentEmbeds.length, 0, 'should not send anything when no modlog channel');
});

test('postCaseLog: skips when channel not fetchable', async () => {
  const { db, cases, settings } = setupMockDB();
  cases.push({
    id: 1, guild_id: 'guild1', type: 'warn', user_id: 'user1',
    moderator_id: 'mod1', channel_id: null, reason: 'Test',
    duration_s: null, created_at: Date.now(),
  });
  settings.set('guild1', {
    guild_id: 'guild1', modlog_channel_id: 'nonexistent-ch',
    message_log_enabled: 0, message_log_channel_id: null,
    automod_enabled: 0, anti_spam_enabled: 0, anti_spam_max: 5,
    anti_spam_window_s: 10, anti_spam_action: 'timeout',
    anti_spam_duration_s: 600, anti_links_enabled: 0,
    anti_links_action: 'delete', anti_mentions_enabled: 0,
    anti_mentions_max: 10, anti_mentions_action: 'delete',
    anti_raid_enabled: 0, anti_raid_joins_per_min: 10,
    anti_raid_action: 'kick',
  });

  const ctx = createMockAppContext(db);
  const guild = createTrackingGuild({}); // no channel in cache

  await postCaseLog(ctx, guild, 1);

  assert.equal(guild._sentEmbeds.length, 0, 'should not send when channel not fetchable');
});

test('postCaseLog: skips when channel is not sendable', async () => {
  const { db, cases, settings } = setupMockDB();
  cases.push({
    id: 1, guild_id: 'guild1', type: 'warn', user_id: 'user1',
    moderator_id: 'mod1', channel_id: null, reason: 'Test',
    duration_s: null, created_at: Date.now(),
  });
  settings.set('guild1', {
    guild_id: 'guild1', modlog_channel_id: 'modlog-ch',
    message_log_enabled: 0, message_log_channel_id: null,
    automod_enabled: 0, anti_spam_enabled: 0, anti_spam_max: 5,
    anti_spam_window_s: 10, anti_spam_action: 'timeout',
    anti_spam_duration_s: 600, anti_links_enabled: 0,
    anti_links_action: 'delete', anti_mentions_enabled: 0,
    anti_mentions_max: 10, anti_mentions_action: 'delete',
    anti_raid_enabled: 0, anti_raid_joins_per_min: 10,
    anti_raid_action: 'kick',
  });

  const ctx = createMockAppContext(db);
  const guild = createTrackingGuild({ modlogChannelId: 'modlog-ch', channelNotSendable: true });

  await postCaseLog(ctx, guild, 1);

  assert.equal(guild._sentEmbeds.length, 0, 'should not send when channel not sendable');
});

test('postCaseLog: returns silently when case not found', async () => {
  const { db, settings } = setupMockDB();
  settings.set('guild1', {
    guild_id: 'guild1', modlog_channel_id: 'modlog-ch',
    message_log_enabled: 0, message_log_channel_id: null,
    automod_enabled: 0, anti_spam_enabled: 0, anti_spam_max: 5,
    anti_spam_window_s: 10, anti_spam_action: 'timeout',
    anti_spam_duration_s: 600, anti_links_enabled: 0,
    anti_links_action: 'delete', anti_mentions_enabled: 0,
    anti_mentions_max: 10, anti_mentions_action: 'delete',
    anti_raid_enabled: 0, anti_raid_joins_per_min: 10,
    anti_raid_action: 'kick',
  });

  const ctx = createMockAppContext(db);
  const guild = createTrackingGuild({ modlogChannelId: 'modlog-ch' });

  await postCaseLog(ctx, guild, 999);

  assert.equal(guild._sentEmbeds.length, 0, 'should not send when case not found');
});

test('postCaseLog: never throws on send failure', async () => {
  const { db, cases, settings } = setupMockDB();
  cases.push({
    id: 1, guild_id: 'guild1', type: 'warn', user_id: 'user1',
    moderator_id: 'mod1', channel_id: null, reason: 'Test',
    duration_s: null, created_at: Date.now(),
  });
  settings.set('guild1', {
    guild_id: 'guild1', modlog_channel_id: 'modlog-ch',
    message_log_enabled: 0, message_log_channel_id: null,
    automod_enabled: 0, anti_spam_enabled: 0, anti_spam_max: 5,
    anti_spam_window_s: 10, anti_spam_action: 'timeout',
    anti_spam_duration_s: 600, anti_links_enabled: 0,
    anti_links_action: 'delete', anti_mentions_enabled: 0,
    anti_mentions_max: 10, anti_mentions_action: 'delete',
    anti_raid_enabled: 0, anti_raid_joins_per_min: 10,
    anti_raid_action: 'kick',
  });

  const ctx = createMockAppContext(db);
  const guild = createTrackingGuild({
    modlogChannelId: 'modlog-ch',
    channelSendError: new Error('Network failure'),
  });

  // Should not throw
  await postCaseLog(ctx, guild, 1);
  assert.equal(guild._sentEmbeds.length, 0, 'embed was not sent due to error');
});

// ── postJoinLog ───────────────────────────────────────────────

test('postJoinLog: sends embed when modlog channel configured', async () => {
  const { db, settings } = setupMockDB();
  settings.set('guild1', {
    guild_id: 'guild1', modlog_channel_id: 'modlog-ch',
    message_log_enabled: 0, message_log_channel_id: null,
    automod_enabled: 0, anti_spam_enabled: 0, anti_spam_max: 5,
    anti_spam_window_s: 10, anti_spam_action: 'timeout',
    anti_spam_duration_s: 600, anti_links_enabled: 0,
    anti_links_action: 'delete', anti_mentions_enabled: 0,
    anti_mentions_max: 10, anti_mentions_action: 'delete',
    anti_raid_enabled: 0, anti_raid_joins_per_min: 10,
    anti_raid_action: 'kick',
  });

  const ctx = createMockAppContext(db);
  const guild = createTrackingGuild({ modlogChannelId: 'modlog-ch' });
  const member = createMockMember({ guild, displayName: 'TestUser' });

  await postJoinLog(ctx, guild, member);

  assert.equal(guild._sentEmbeds.length, 1, 'should send exactly one embed');
  const embedData = guild._sentEmbeds[0][0].toJSON();
  assert.equal(embedData.title, 'Member joined');
  assert.ok(embedData.description?.includes('<@user1>'), 'description should mention user');
  assert.ok(embedData.description?.includes('TestUser'), 'description should include displayName');
});

test('postJoinLog: skips when no modlog channel', async () => {
  const { db } = setupMockDB();
  // No settings -> modlog_channel_id null

  const ctx = createMockAppContext(db);
  const guild = createTrackingGuild({});
  const member = createMockMember({ guild });

  await postJoinLog(ctx, guild, member);

  assert.equal(guild._sentEmbeds.length, 0, 'should not send when no modlog channel');
});

test('postJoinLog: never throws on send failure', async () => {
  const { db, settings } = setupMockDB();
  settings.set('guild1', {
    guild_id: 'guild1', modlog_channel_id: 'modlog-ch',
    message_log_enabled: 0, message_log_channel_id: null,
    automod_enabled: 0, anti_spam_enabled: 0, anti_spam_max: 5,
    anti_spam_window_s: 10, anti_spam_action: 'timeout',
    anti_spam_duration_s: 600, anti_links_enabled: 0,
    anti_links_action: 'delete', anti_mentions_enabled: 0,
    anti_mentions_max: 10, anti_mentions_action: 'delete',
    anti_raid_enabled: 0, anti_raid_joins_per_min: 10,
    anti_raid_action: 'kick',
  });

  const ctx = createMockAppContext(db);
  const guild = createTrackingGuild({
    modlogChannelId: 'modlog-ch',
    channelSendError: new Error('API error'),
  });
  const member = createMockMember({ guild });

  await postJoinLog(ctx, guild, member);
  assert.equal(guild._sentEmbeds.length, 0);
});

// ── postLeaveLog ──────────────────────────────────────────────

test('postLeaveLog: sends embed when modlog channel configured', async () => {
  const { db, settings } = setupMockDB();
  settings.set('guild1', {
    guild_id: 'guild1', modlog_channel_id: 'modlog-ch',
    message_log_enabled: 0, message_log_channel_id: null,
    automod_enabled: 0, anti_spam_enabled: 0, anti_spam_max: 5,
    anti_spam_window_s: 10, anti_spam_action: 'timeout',
    anti_spam_duration_s: 600, anti_links_enabled: 0,
    anti_links_action: 'delete', anti_mentions_enabled: 0,
    anti_mentions_max: 10, anti_mentions_action: 'delete',
    anti_raid_enabled: 0, anti_raid_joins_per_min: 10,
    anti_raid_action: 'kick',
  });

  const ctx = createMockAppContext(db);
  const guild = createTrackingGuild({ modlogChannelId: 'modlog-ch' });
  const member = createMockMember({ guild, displayName: 'LeavingUser' });

  await postLeaveLog(ctx, guild, member);

  assert.equal(guild._sentEmbeds.length, 1, 'should send exactly one embed');
  const embedData = guild._sentEmbeds[0][0].toJSON();
  assert.equal(embedData.title, 'Member left');
  assert.ok(embedData.description?.includes('<@user1>'), 'description should mention user');
});

test('postLeaveLog: skips when no modlog channel', async () => {
  const { db } = setupMockDB();

  const ctx = createMockAppContext(db);
  const guild = createTrackingGuild({});
  const member = createMockMember({ guild });

  await postLeaveLog(ctx, guild, member);

  assert.equal(guild._sentEmbeds.length, 0, 'should not send when no modlog channel');
});

test('postLeaveLog: never throws on send failure', async () => {
  const { db, settings } = setupMockDB();
  settings.set('guild1', {
    guild_id: 'guild1', modlog_channel_id: 'modlog-ch',
    message_log_enabled: 0, message_log_channel_id: null,
    automod_enabled: 0, anti_spam_enabled: 0, anti_spam_max: 5,
    anti_spam_window_s: 10, anti_spam_action: 'timeout',
    anti_spam_duration_s: 600, anti_links_enabled: 0,
    anti_links_action: 'delete', anti_mentions_enabled: 0,
    anti_mentions_max: 10, anti_mentions_action: 'delete',
    anti_raid_enabled: 0, anti_raid_joins_per_min: 10,
    anti_raid_action: 'kick',
  });

  const ctx = createMockAppContext(db);
  const guild = createTrackingGuild({
    modlogChannelId: 'modlog-ch',
    channelSendError: new Error('Discord down'),
  });
  const member = createMockMember({ guild });

  await postLeaveLog(ctx, guild, member);
  assert.equal(guild._sentEmbeds.length, 0);
});

// ── Message log helpers ─────────────────────────────────────

function createMockMessage(overrides: Record<string, any> = {}): any {
  return {
    partial: false,
    id: 'msg1',
    channelId: 'chan1',
    content: 'hello world',
    author: { id: 'user1', username: 'user1', bot: false },
    url: null,
    fetch: async () => {
      throw new Error('not implemented');
    },
    ...overrides,
  };
}

function setMessageLogSettings(
  settings: Map<string, Record<string, any>>,
  overrides: Partial<Record<string, any>> = {},
): void {
  settings.set('guild1', {
    guild_id: 'guild1',
    modlog_channel_id: null,
    message_log_enabled: 1,
    message_log_channel_id: 'msglog-ch',
    automod_enabled: 0, anti_spam_enabled: 0, anti_spam_max: 5,
    anti_spam_window_s: 10, anti_spam_action: 'timeout',
    anti_spam_duration_s: 600, anti_links_enabled: 0,
    anti_links_action: 'delete', anti_mentions_enabled: 0,
    anti_mentions_max: 10, anti_mentions_action: 'delete',
    anti_raid_enabled: 0, anti_raid_joins_per_min: 10,
    anti_raid_action: 'kick',
    ...overrides,
  });
}

// ── postMessageDeleteLog ────────────────────────────────────

test('postMessageDeleteLog: sends red embed with author, channel and content', async () => {
  const { db, settings } = setupMockDB();
  setMessageLogSettings(settings);

  const ctx = createMockAppContext(db);
  const guild = createTrackingGuild({ messageLogChannelId: 'msglog-ch' });
  const message = createMockMessage({ author: { id: 'user42' }, content: 'bad words', channelId: 'chan7' });

  await postMessageDeleteLog(ctx, guild, message);

  assert.equal(guild._sentEmbeds.length, 1, 'should send exactly one embed');
  const embed = guild._sentEmbeds[0][0].toJSON();
  assert.equal(embed.title, 'Message deleted');
  assert.equal(embed.color, 0xed4245);
  const fields: Array<{ name: string; value: string }> = embed.fields;
  assert.equal(fields.find(f => f.name === 'Author')?.value, '<@user42>');
  assert.equal(fields.find(f => f.name === 'Channel')?.value, '<#chan7>');
  assert.equal(fields.find(f => f.name === 'Content')?.value, 'bad words');
});

test('postMessageDeleteLog: escapes mentions in content', async () => {
  const { db, settings } = setupMockDB();
  setMessageLogSettings(settings);

  const ctx = createMockAppContext(db);
  const guild = createTrackingGuild({ messageLogChannelId: 'msglog-ch' });
  const message = createMockMessage({ content: 'hey <@123> and <#456> and <@&789>' });

  await postMessageDeleteLog(ctx, guild, message);

  assert.equal(guild._sentEmbeds.length, 1);
  const embed = guild._sentEmbeds[0][0].toJSON();
  const content = embed.fields.find((f: { name: string }) => f.name === 'Content').value;
  assert.equal(content, 'hey [123] and [456] and [789]');
});

test('postMessageDeleteLog: fetches full message when partial', async () => {
  const { db, settings } = setupMockDB();
  setMessageLogSettings(settings);

  const ctx = createMockAppContext(db);
  const guild = createTrackingGuild({ messageLogChannelId: 'msglog-ch' });
  const partial = {
    partial: true,
    channelId: 'chan1',
    author: { id: 'user1' },
    fetch: async () => createMockMessage({ partial: false, content: 'recovered content' }),
  };

  await postMessageDeleteLog(ctx, guild, partial);

  assert.equal(guild._sentEmbeds.length, 1);
  const embed = guild._sentEmbeds[0][0].toJSON();
  const content = embed.fields.find((f: { name: string }) => f.name === 'Content').value;
  assert.equal(content, 'recovered content');
});

test('postMessageDeleteLog: shows placeholder when partial fetch fails', async () => {
  const { db, settings } = setupMockDB();
  setMessageLogSettings(settings);

  const ctx = createMockAppContext(db);
  const guild = createTrackingGuild({ messageLogChannelId: 'msglog-ch' });
  const partial = {
    partial: true,
    channelId: 'chan1',
    author: { id: 'user1' },
    fetch: async () => {
      throw new Error('Unknown Message');
    },
  };

  await postMessageDeleteLog(ctx, guild, partial);

  assert.equal(guild._sentEmbeds.length, 1);
  const embed = guild._sentEmbeds[0][0].toJSON();
  const content = embed.fields.find((f: { name: string }) => f.name === 'Content').value;
  assert.equal(content, '[Content unavailable]');
});

test('postMessageDeleteLog: skips when message log disabled', async () => {
  const { db, settings } = setupMockDB();
  setMessageLogSettings(settings, { message_log_enabled: 0 });

  const ctx = createMockAppContext(db);
  const guild = createTrackingGuild({ messageLogChannelId: 'msglog-ch' });

  await postMessageDeleteLog(ctx, guild, createMockMessage());

  assert.equal(guild._sentEmbeds.length, 0, 'should not send when disabled');
});

test('postMessageDeleteLog: skips when no message log channel', async () => {
  const { db, settings } = setupMockDB();
  setMessageLogSettings(settings, { message_log_channel_id: null });

  const ctx = createMockAppContext(db);
  const guild = createTrackingGuild({ messageLogChannelId: 'msglog-ch' });

  await postMessageDeleteLog(ctx, guild, createMockMessage());

  assert.equal(guild._sentEmbeds.length, 0, 'should not send when channel unset');
});

test('postMessageDeleteLog: never throws on send failure', async () => {
  const { db, settings } = setupMockDB();
  setMessageLogSettings(settings);

  const ctx = createMockAppContext(db);
  const guild = createTrackingGuild({
    messageLogChannelId: 'msglog-ch',
    channelSendError: new Error('Discord down'),
  });

  await postMessageDeleteLog(ctx, guild, createMockMessage());
  assert.equal(guild._sentEmbeds.length, 0);
});

// ── postMessageEditLog ──────────────────────────────────────

test('postMessageEditLog: sends yellow embed with before/after', async () => {
  const { db, settings } = setupMockDB();
  setMessageLogSettings(settings);

  const ctx = createMockAppContext(db);
  const guild = createTrackingGuild({ messageLogChannelId: 'msglog-ch' });
  const oldMessage = createMockMessage({ content: 'original text', channelId: 'chan3' });
  const newMessage = createMockMessage({ content: 'edited text', channelId: 'chan3', author: { id: 'user5' } });

  await postMessageEditLog(ctx, guild, oldMessage, newMessage);

  assert.equal(guild._sentEmbeds.length, 1, 'should send exactly one embed');
  const embed = guild._sentEmbeds[0][0].toJSON();
  assert.equal(embed.title, 'Message edited');
  assert.equal(embed.color, 0xfee75c);
  const fields: Array<{ name: string; value: string }> = embed.fields;
  assert.equal(fields.find(f => f.name === 'Author')?.value, '<@user5>');
  assert.equal(fields.find(f => f.name === 'Channel')?.value, '<#chan3>');
  assert.equal(fields.find(f => f.name === 'Before')?.value, 'original text');
  assert.equal(fields.find(f => f.name === 'After')?.value, 'edited text');
});

test('postMessageEditLog: skips when content unchanged', async () => {
  const { db, settings } = setupMockDB();
  setMessageLogSettings(settings);

  const ctx = createMockAppContext(db);
  const guild = createTrackingGuild({ messageLogChannelId: 'msglog-ch' });
  const message = createMockMessage({ content: 'same content' });

  await postMessageEditLog(ctx, guild, message, createMockMessage({ content: 'same content' }));

  assert.equal(guild._sentEmbeds.length, 0, 'should not send when content unchanged');
});

test('postMessageEditLog: adds jump link when url present', async () => {
  const { db, settings } = setupMockDB();
  setMessageLogSettings(settings);

  const ctx = createMockAppContext(db);
  const guild = createTrackingGuild({ messageLogChannelId: 'msglog-ch' });
  const oldMessage = createMockMessage({ content: 'before' });
  const newMessage = createMockMessage({ content: 'after', url: 'https://discord.com/channels/g/c/m' });

  await postMessageEditLog(ctx, guild, oldMessage, newMessage);

  assert.equal(guild._sentEmbeds.length, 1);
  const embed = guild._sentEmbeds[0][0].toJSON();
  const jump = embed.fields.find((f: { name: string }) => f.name === 'Jump to message');
  assert.ok(jump, 'should have jump field');
  assert.ok(jump.value.includes('https://discord.com/channels/g/c/m'));
});

test('postMessageEditLog: skips when message log disabled', async () => {
  const { db, settings } = setupMockDB();
  setMessageLogSettings(settings, { message_log_enabled: 0 });

  const ctx = createMockAppContext(db);
  const guild = createTrackingGuild({ messageLogChannelId: 'msglog-ch' });

  await postMessageEditLog(ctx, guild, createMockMessage({ content: 'a' }), createMockMessage({ content: 'b' }));

  assert.equal(guild._sentEmbeds.length, 0, 'should not send when disabled');
});

test('postMessageEditLog: skips when no message log channel', async () => {
  const { db, settings } = setupMockDB();
  setMessageLogSettings(settings, { message_log_channel_id: null });

  const ctx = createMockAppContext(db);
  const guild = createTrackingGuild({ messageLogChannelId: 'msglog-ch' });

  await postMessageEditLog(ctx, guild, createMockMessage({ content: 'a' }), createMockMessage({ content: 'b' }));

  assert.equal(guild._sentEmbeds.length, 0, 'should not send when channel unset');
});

test('postMessageEditLog: never throws on send failure', async () => {
  const { db, settings } = setupMockDB();
  setMessageLogSettings(settings);

  const ctx = createMockAppContext(db);
  const guild = createTrackingGuild({
    messageLogChannelId: 'msglog-ch',
    channelSendError: new Error('Discord down'),
  });

  await postMessageEditLog(ctx, guild, createMockMessage({ content: 'a' }), createMockMessage({ content: 'b' }));
  assert.equal(guild._sentEmbeds.length, 0);
});

// ── postMessageEditLog: partial-message regression (T74) ───

test('postMessageEditLog: partial newMessage is fetched and logged with recovered content and url', async () => {
  const { db, settings } = setupMockDB();
  setMessageLogSettings(settings);

  const ctx = createMockAppContext(db);
  const guild = createTrackingGuild({ messageLogChannelId: 'msglog-ch' });
  const oldMessage = createMockMessage({ content: 'original text', channelId: 'chan3' });
  const newMessage = createMockMessage({
    partial: true,
    content: null,
    url: null,
    fetch: async () =>
      createMockMessage({
        content: 'recovered edited text',
        channelId: 'chan3',
        author: { id: 'user5' },
        url: 'https://discord.com/channels/g1/c3/msg9',
      }),
  });

  await postMessageEditLog(ctx, guild, oldMessage, newMessage);

  assert.equal(guild._sentEmbeds.length, 1, 'should send embed after recovering newMessage');
  const embed = guild._sentEmbeds[0][0].toJSON();
  const fields: Array<{ name: string; value: string }> = embed.fields;
  assert.equal(fields.find(f => f.name === 'Before')?.value, 'original text');
  assert.equal(fields.find(f => f.name === 'After')?.value, 'recovered edited text');
  const jump = fields.find(f => f.name === 'Jump to message');
  assert.ok(jump, 'should use url from the fetched message');
  assert.ok(jump.value.includes('https://discord.com/channels/g1/c3/msg9'));
});

test('postMessageEditLog: skips when partial newMessage fetch fails', async () => {
  const { db, settings } = setupMockDB();
  setMessageLogSettings(settings);

  const ctx = createMockAppContext(db);
  const guild = createTrackingGuild({ messageLogChannelId: 'msglog-ch' });
  const oldMessage = createMockMessage({ content: 'original text' });
  const newMessage = createMockMessage({
    partial: true,
    content: null,
    fetch: async () => { throw new Error('Unknown Message'); },
  });

  await postMessageEditLog(ctx, guild, oldMessage, newMessage);

  assert.equal(guild._sentEmbeds.length, 0, 'should skip when newMessage cannot be verified');
});

test('postMessageEditLog: still logs with placeholder when partial oldMessage fetch fails', async () => {
  const { db, settings } = setupMockDB();
  setMessageLogSettings(settings);

  const ctx = createMockAppContext(db);
  const guild = createTrackingGuild({ messageLogChannelId: 'msglog-ch' });
  const oldMessage = createMockMessage({
    partial: true,
    content: null,
    fetch: async () => { throw new Error('Unknown Message'); },
  });
  const newMessage = createMockMessage({ content: 'edited text' });

  await postMessageEditLog(ctx, guild, oldMessage, newMessage);

  assert.equal(guild._sentEmbeds.length, 1, 'should still log when only oldMessage is unrecoverable');
  const embed = guild._sentEmbeds[0][0].toJSON();
  const fields: Array<{ name: string; value: string }> = embed.fields;
  assert.equal(fields.find(f => f.name === 'Before')?.value, '[Content unavailable]');
  assert.equal(fields.find(f => f.name === 'After')?.value, 'edited text');
});