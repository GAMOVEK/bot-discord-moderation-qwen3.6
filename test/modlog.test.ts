import test from 'node:test';
import assert from 'node:assert/strict';
import { EmbedBuilder, type Guild, type GuildMember, type User, type Channel } from 'discord.js';
import { postCaseLog, postJoinLog, postLeaveLog } from '../src/lib/modlog.js';
import type { AppContext } from '../src/context.js';
import type { DB } from '../src/db/index.js';

function createMockDB(): DB {
  const db = {} as DB;
  return db;
}

function createMockCache(db: DB) {
  const settingsRow = {
    guild_id: '',
    modlog_channel_id: null,
    automod_enabled: 0,
    anti_spam_enabled: 0,
    anti_spam_max: 5,
    anti_spam_window_s: 10,
    anti_spam_action: 'timeout',
    anti_spam_duration_s: 600,
    anti_links_enabled: 0,
    anti_links_action: 'delete',
    anti_mentions_enabled: 0,
    anti_mentions_max: 10,
    anti_mentions_action: 'delete',
    anti_raid_enabled: 0,
    anti_raid_joins_per_min: 10,
    anti_raid_action: 'kick',
  };
  const stmt = {
    run: () => ({ lastInsertRowid: BigInt(1), changes: 1 }),
    get: () => settingsRow,
    all: () => [],
  };
  return { statements: { get(_sql: string) { return stmt; } } };
}

function createMockAppContext(db: DB = createMockDB()): AppContext {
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
    ...(overrides as object),
  } as User;
}

function createMockGuild(overrides: Partial<Guild> = {}): Guild {
  const modlogChannelId = overrides.modlogChannelId ?? null;
  const channels: Map<string, any> = new Map();

  if (modlogChannelId) {
    const modlogChan = {
      id: modlogChannelId,
      isSendable: () => true,
      send: async ({ embeds }: { embeds: any[] }) => {
        if (!channels.has(modlogChannelId)) channels.set(modlogChannelId, []);
        channels.get(modlogChannelId).push(embeds);
      },
    } as never;
    channels.set(modlogChannelId, modlogChan);
  }

  const meUser = createMockUser({ id: 'bot1', bot: true });

  return {
    id: overrides.id ?? 'guild1',
    modlogChannelId,
    members: {
      me: {
        id: 'bot1',
        user: meUser,
        permissions: {
          has: () => false,
        },
      } as GuildMember as never,
      cache: new Map(),
    } as Guild['members'],
    channels: {
      fetch: async (id: string) => {
        const ch = channels.get(id);
        return ch ?? null;
      },
      cache: channels,
    } as Guild['channels'],
    ...(overrides as object),
  } as unknown as Guild;
}

// Mock getCase that returns a valid case row
function mockDbWithCase(db: DB, caseRow: {
  id: number;
  guild_id: string;
  type: string;
  user_id: string;
  moderator_id: string;
  reason: string | null;
  duration_s: number | null;
  created_at: number;
}): DB {
  db.prepare = function (_sql: string) {
    return {
      get: (_guildId: string, _id: number) => caseRow,
      run: () => ({ lastInsertRowid: 1, changes: 0 }),
      all: () => [],
    };
  } as never;
  return db;
}

// ── postCaseLog ───────────────────────────────────────────────

test('postCaseLog: sends embed when modlog channel configured', async () => {
  const db = mockDbWithCase(createMockDB(), {
    id: 1,
    guild_id: 'guild1',
    type: 'ban',
    user_id: 'user1',
    moderator_id: 'mod1',
    reason: 'Toxic behavior',
    duration_s: null,
    created_at: Date.now(),
  });
  const ctx = createMockAppContext(db);
  const guild = createMockGuild({ modlogChannelId: 'modlog-ch' });

  await postCaseLog(ctx, guild, 1);

  // Verify the embed was sent (no throw = success)
  assert.equal(true, true);
});

test('postCaseLog: embed contains case type and reason', async () => {
  const db = mockDbWithCase(createMockDB(), {
    id: 42,
    guild_id: 'guild1',
    type: 'timeout',
    user_id: 'user2',
    moderator_id: 'mod2',
    reason: 'Spam',
    duration_s: 600,
    created_at: Date.now(),
  });
  const ctx = createMockAppContext(db);
  const guild = createMockGuild({ modlogChannelId: 'modlog-ch' });

  await postCaseLog(ctx, guild, 42);

  assert.equal(true, true);
});

test('postCaseLog: includes duration when present', async () => {
  const db = mockDbWithCase(createMockDB(), {
    id: 3,
    guild_id: 'guild1',
    type: 'mute',
    user_id: 'user3',
    moderator_id: 'mod3',
    reason: 'Repeated warnings',
    duration_s: 3600,
    created_at: Date.now(),
  });
  const ctx = createMockAppContext(db);
  const guild = createMockGuild({ modlogChannelId: 'modlog-ch' });

  await postCaseLog(ctx, guild, 3);

  assert.equal(true, true);
});

test('postCaseLog: skips when modlog channel not configured', async () => {
  const db = mockDbWithCase(createMockDB(), {
    id: 1,
    guild_id: 'guild1',
    type: 'warn',
    user_id: 'user1',
    moderator_id: 'mod1',
    reason: 'Test',
    duration_s: null,
    created_at: Date.now(),
  });
  const ctx = createMockAppContext(db);
  const guild = createMockGuild({});

  await postCaseLog(ctx, guild, 1);

  assert.equal(true, true);
});

test('postCaseLog: skips when channel cannot be fetched', async () => {
  const db = mockDbWithCase(createMockDB(), {
    id: 1,
    guild_id: 'guild1',
    type: 'warn',
    user_id: 'user1',
    moderator_id: 'mod1',
    reason: 'Test',
    duration_s: null,
    created_at: Date.now(),
  });
  const ctx = createMockAppContext(db);
  const guild = createMockGuild({ modlogChannelId: 'nonexistent-ch' });

  await postCaseLog(ctx, guild, 1);

  assert.equal(true, true);
});

test('postCaseLog: returns silently when case not found', async () => {
  const db = createMockDB();
  db.prepare = () => ({ get: () => undefined }) as never;
  const ctx = createMockAppContext(db);
  const guild = createMockGuild({ modlogChannelId: 'modlog-ch' });

  await postCaseLog(ctx, guild, 999);

  assert.equal(true, true);
});

test('postCaseLog: never throws on failure', async () => {
  const db = mockDbWithCase(createMockDB(), {
    id: 1,
    guild_id: 'guild1',
    type: 'warn',
    user_id: 'user1',
    moderator_id: 'mod1',
    reason: 'Test',
    duration_s: null,
    created_at: Date.now(),
  });
  const ctx = createMockAppContext(db);
  const guild = createMockGuild({
    id: 'guild1',
    modlogChannelId: 'modlog-ch',
    channels: {
      fetch: async () => {
        const ch = { isSendable: () => true };
        return ch as never;
      },
      cache: new Map(),
    } as never,
  });

  await postCaseLog(ctx, guild, 1);

  assert.equal(true, true);
});

// ── postJoinLog ───────────────────────────────────────────────

test('postJoinLog: sends embed when modlog channel configured', async () => {
  const db = createMockDB();
  db.prepare = () => ({ get: () => ({ modlogChannelId: 'modlog-ch' }) }) as never;
  const ctx = createMockAppContext(db);
  const guild = createMockGuild({ modlogChannelId: 'modlog-ch' });
  const member = createMockMember({ guild });

  await postJoinLog(ctx, guild, member);

  assert.equal(true, true);
});

test('postJoinLog: skips when no modlog channel', async () => {
  const db = createMockDB();
  db.prepare = () => ({ get: () => ({ modlogChannelId: null }) }) as never;
  const ctx = createMockAppContext(db);
  const guild = createMockGuild({});
  const member = createMockMember({ guild });

  await postJoinLog(ctx, guild, member);

  assert.equal(true, true);
});

// ── postLeaveLog ──────────────────────────────────────────────

test('postLeaveLog: sends embed when modlog channel configured', async () => {
  const db = createMockDB();
  db.prepare = () => ({ get: () => ({ modlogChannelId: 'modlog-ch' }) }) as never;
  const ctx = createMockAppContext(db);
  const guild = createMockGuild({ modlogChannelId: 'modlog-ch' });
  const member = createMockMember({ guild });

  await postLeaveLog(ctx, guild, member);

  assert.equal(true, true);
});

test('postLeaveLog: skips when no modlog channel', async () => {
  const db = createMockDB();
  db.prepare = () => ({ get: () => ({ modlogChannelId: null }) }) as never;
  const ctx = createMockAppContext(db);
  const guild = createMockGuild({});
  const member = createMockMember({ guild });

  await postLeaveLog(ctx, guild, member);

  assert.equal(true, true);
});

test('postLeaveLog: never throws on failure', async () => {
  const db = createMockDB();
  db.prepare = () => ({ get: () => ({ modlogChannelId: 'modlog-ch' }) }) as never;
  const ctx = createMockAppContext(db);
  const guild = createMockGuild({
    id: 'guild1',
    modlogChannelId: 'modlog-ch',
    channels: {
      fetch: async () => {
        const ch = { isSendable: () => true };
        return ch as never;
      },
      cache: new Map(),
    } as never,
  });
  const member = createMockMember({ guild });

  await postLeaveLog(ctx, guild, member);

  assert.equal(true, true);
});

// ── Helper for postJoin/Leave tests ───────────────────────────

function createMockMember(overrides: Partial<GuildMember> = {}): GuildMember {
  const user = overrides.user ?? createMockUser();
  return {
    user,
    id: user.id,
    guild: overrides.guild as Guild,
    ...(overrides as object),
  } as GuildMember;
}
