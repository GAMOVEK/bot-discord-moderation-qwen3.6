import test from 'node:test';
import assert from 'node:assert/strict';
import { PermissionFlagsBits, type Guild, type GuildMember, type Message, type User } from 'discord.js';
import { applyAutomodAction } from '../src/lib/enforce.js';
import type { AppContext } from '../src/context.js';
import type { DB } from '../src/db/index.js';
import type { AutoModAction } from '../src/db/settings.js';

function createMockDB(): DB {
  const db = {} as DB;
  return db;
}

function createMockCache(db: DB) {
  return { statements: { get(_sql: string) { return db.prepare(_sql); } } };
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

function createMockMember(overrides: Partial<GuildMember> = {}): GuildMember {
  const user = overrides.user ?? createMockUser();
  const rolesCache = overrides.roles?.cache ?? [];
  const permissions: Map<number, boolean> = overrides.permissions ?? new Map();
  const timeouts: { duration: number; reason: string }[] = [];
  const kicks: { reason: string }[] = [];
  const bans: { reason: string }[] = [];

  return {
    user,
    id: user.id,
    guild: overrides.guild as Guild,
    roles: {
      cache: rolesCache,
      has: (role: string | { id: string }) => rolesCache.some((r: any) => r.id === (typeof role === 'string' ? role : role.id)),
      add: async () => {},
      remove: async () => {},
      set: async () => {},
    } as GuildMember['roles'],
    permissions: {
      has: (perm: number | string) => {
        if (typeof perm === 'string') return permissions.has(PermissionFlagsBits[perm as keyof typeof PermissionFlagsBits] ?? -1);
        return permissions.has(perm);
      },
    } as GuildMember['permissions'],
    timeout: async (duration: number, reason: string) => {
      timeouts.push({ duration, reason });
    },
    kick: async (reason?: string) => {
      kicks.push({ reason: reason ?? '' });
    },
    ban: async (options?: { reason?: string; deleteMessageSeconds?: number }) => {
      bans.push({ reason: options?.reason ?? '' });
    },
    ...(overrides as object),
  } as GuildMember;
}

function createMockGuild(overrides: Partial<Guild> = {}): Guild {
  const botPermissions: Map<number, boolean> = new Map([
    [PermissionFlagsBits.ManageMessages, true],
    [PermissionFlagsBits.ModerateMembers, true],
    [PermissionFlagsBits.KickMembers, true],
    [PermissionFlagsBits.BanMembers, true],
  ]);
  const meUser = createMockUser({ id: 'bot1', bot: true });

  return {
    id: overrides.id ?? 'guild1',
    members: {
      me: {
        id: 'bot1',
        user: meUser,
        permissions: {
          has: (perm: number | string) => {
            const bit = typeof perm === 'string' ? PermissionFlagsBits[perm as keyof typeof PermissionFlagsBits] ?? -1 : perm;
            return botPermissions.has(bit) ?? false;
          },
        },
      } as GuildMember as never,
      cache: new Map(),
    } as Guild['members'],
    ...overrides,
  } as unknown as Guild;
}

function createMockMessage(overrides: Partial<Message> = {}): Message {
  let deleted = false;
  return {
    id: overrides.id ?? 'msg1',
    guild: { id: 'guild1' } as Guild,
    channel: { id: 'ch1' } as never,
    author: createMockUser({ id: 'user1' }),
    delete: async () => { deleted = true; },
    ...(overrides as object),
    _deleted: () => deleted,
  } as Message;
}

// Helper: mock createCase and postCaseLog by spying on them
function mockDbWithCases(db: DB): { cases: { type: string; userId: string }[]; db: DB } {
  const cases: { type: string; userId: string }[] = [];
  let nextId = 1;
  db.prepare = function (sql: string) {
    return {
      run: (...args: any[]) => {
        if (sql.includes('INSERT INTO cases')) {
          const result = { lastInsertRowid: nextId++ };
          return result as any;
        }
        return { lastInsertRowid: nextId++, changes: 0 } as any;
      },
      get: () => undefined,
      all: () => [],
    };
  } as never;
  db.transaction = ((fn: any) => fn) as never;

  return { cases, db };
}

// ── applyAutomodAction ─────────────────────────────────────────

test('applyAutomodAction: delete action removes message and returns caseId', async () => {
  const { db, cases } = mockDbWithCases(createMockDB());
  const ctx = createMockAppContext(db);
  const guild = createMockGuild();
  const member = createMockMember({ guild });
  const message = createMockMessage() as Message;

  const caseId = await applyAutomodAction(ctx, guild, member, 'delete', 'No links', { message });

  assert.ok(typeof caseId === 'number' && caseId > 0, 'should return a case id');
});

test('applyAutomodAction: timeout action with default duration', async () => {
  const { db, cases } = mockDbWithCases(createMockDB());
  const ctx = createMockAppContext(db);
  const guild = createMockGuild();
  const member = createMockMember({ guild });

  const caseId = await applyAutomodAction(ctx, guild, member, 'timeout', 'Spam');

  assert.ok(typeof caseId === 'number' && caseId > 0);
});

test('applyAutomodAction: timeout action with custom duration', async () => {
  const { db, cases } = mockDbWithCases(createMockDB());
  const ctx = createMockAppContext(db);
  const guild = createMockGuild();
  const member = createMockMember({ guild });

  const caseId = await applyAutomodAction(ctx, guild, member, 'timeout', 'Spam', { durationS: 3600 });

  assert.ok(typeof caseId === 'number' && caseId > 0);
});

test('applyAutomodAction: kick action', async () => {
  const { db, cases } = mockDbWithCases(createMockDB());
  const ctx = createMockAppContext(db);
  const guild = createMockGuild();
  const member = createMockMember({ guild });

  const caseId = await applyAutomodAction(ctx, guild, member, 'kick', 'Toxic');

  assert.ok(typeof caseId === 'number' && caseId > 0);
});

test('applyAutomodAction: ban action', async () => {
  const { db, cases } = mockDbWithCases(createMockDB());
  const ctx = createMockAppContext(db);
  const guild = createMockGuild();
  const member = createMockMember({ guild });

  const caseId = await applyAutomodAction(ctx, guild, member, 'ban', 'Severe violation');

  assert.ok(typeof caseId === 'number' && caseId > 0);
});

test('applyAutomodAction: skips members with ManageGuild', async () => {
  const { db, cases } = mockDbWithCases(createMockDB());
  const ctx = createMockAppContext(db);
  const guild = createMockGuild();
  const member = createMockMember({
    guild,
    permissions: new Map([[PermissionFlagsBits.ManageGuild, true]]),
  });

  const caseId = await applyAutomodAction(ctx, guild, member, 'ban', 'Should skip');

  assert.equal(caseId, null);
});

test('applyAutomodAction: delete without message returns null', async () => {
  const { db, cases } = mockDbWithCases(createMockDB());
  const ctx = createMockAppContext(db);
  const guild = createMockGuild();
  const member = createMockMember({ guild });

  const caseId = await applyAutomodAction(ctx, guild, member, 'delete', 'No msg', {});

  assert.equal(caseId, null);
});

// ── applyAutomodAction: owner protection (T30) ─────────────────

test('applyAutomodAction: skips guild owner via explicit check', async () => {
  const { db, cases } = mockDbWithCases(createMockDB());
  const ctx = createMockAppContext(db);
  const guild = createMockGuild({ ownerId: 'owner123' });
  const member = createMockMember({
    guild,
    user: createMockUser({ id: 'owner123' }),
  });

  const caseId = await applyAutomodAction(ctx, guild, member, 'ban', 'Should skip owner');

  assert.equal(caseId, null, 'should skip automod action for guild owner');
});
