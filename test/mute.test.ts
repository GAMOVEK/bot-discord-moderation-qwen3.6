import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ChannelType,
  PermissionFlagsBits,
  type Guild,
  type GuildMember,
  type Role,
} from 'discord.js';
import {
  findMutedRole,
  ensureMutedRole,
  applyMute,
  removeMute,
  hasDangerousPermissions,
  verifyMuteOverwrite,
  verifyRestoreComplete,
  applyMuteOverwriteToChannel,
  cleanupMutedMemberOnLeave,
  MUTE_CHANNEL_TYPES,
  MUTE_OVERWRITE,
  MUTED_ROLE_NAME,
} from '../src/lib/mute.js';
import { ensureSchema } from '../src/db/index.js';
import { reconcileGuildMutedMembers } from '../src/lib/muteReconcile.js';

const REQUIRED_DENIES = [
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.SendMessagesInThreads,
  PermissionFlagsBits.AddReactions,
  PermissionFlagsBits.Speak,
  PermissionFlagsBits.Connect,
];

/** Maps the MUTE_OVERWRITE option names to their PermissionFlagsBits values. */
const MUTE_BITS: Record<string, bigint> = {
  SendMessages: PermissionFlagsBits.SendMessages,
  SendMessagesInThreads: PermissionFlagsBits.SendMessagesInThreads,
  AddReactions: PermissionFlagsBits.AddReactions,
  Speak: PermissionFlagsBits.Speak,
  Connect: PermissionFlagsBits.Connect,
};

function makePermissions(dangerousFlags: readonly bigint[] = []): unknown {
  const set = new Set(dangerousFlags);
  return { has: (bit: bigint) => set.has(bit) };
}

function makeRole(overrides: Partial<Role> = {}): Role {
  const isBotRole = overrides.name === 'Bot';
  const pos = (overrides.position as number) ?? (isBotRole ? 2 : 1);
  return {
    name: overrides.name ?? 'Default',
    id: overrides.id ?? 'role1',
    permissions: overrides.permissions ?? makePermissions([]),
    position: pos,
    ...(overrides as object),
    comparePositionTo: (other: { position: number }) => pos - (other.position ?? 0),
  } as Role;
}

/** In-memory DB with the snapshot and muted-member tables, matching schema v8 (migration 7 tables plus the v8 status column). */
function makeTestDb(): Database.Database {
  const db = new Database(':memory:');
  db.exec(
    'CREATE TABLE mute_overwrite_snapshots (guild_id TEXT NOT NULL, channel_id TEXT NOT NULL, overwrite_json TEXT NOT NULL, PRIMARY KEY (guild_id, channel_id)); CREATE TABLE muted_members (guild_id TEXT NOT NULL, user_id TEXT NOT NULL, muted_at INTEGER NOT NULL, status TEXT, PRIMARY KEY (guild_id, user_id));',
  );
  return db;
}

/** File-based temp DB for migration/restart tests, with a cleanup callback. */
function makeTempDb(): { db: Database.Database; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'mute-reconcile-'));
  const db = new Database(join(dir, 'test.db'));
  return {
    db,
    cleanup: () => {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function insertSnapshot(db: Database.Database, guildId: string, channelId: string, allow: string, deny: string): void {
  db.prepare('INSERT OR IGNORE INTO mute_overwrite_snapshots (guild_id, channel_id, overwrite_json) VALUES (?, ?, ?)').run(
    guildId,
    channelId,
    JSON.stringify({ allow, deny }),
  );
}

function getSnapshot(db: Database.Database, guildId: string, channelId: string): { allow: string; deny: string } | undefined {
  const row = db
    .prepare('SELECT overwrite_json FROM mute_overwrite_snapshots WHERE guild_id = ? AND channel_id = ?')
    .get(guildId, channelId) as { overwrite_json: string } | undefined;
  return row ? (JSON.parse(row.overwrite_json) as { allow: string; deny: string }) : undefined;
}

interface MockBitfield {
  bitfield: bigint;
  has: (bit: bigint) => boolean;
}

function makeBitfield(value: bigint): MockBitfield {
  return { bitfield: value, has: (bit: bigint) => (value & bit) !== 0n };
}

interface OverwriteCall {
  op: string;
  id: string;
}

/**
 * Mock of a discord.js PermissionOverwrites manager that tracks allow/deny
 * bitfields so snapshot/restore behavior can be asserted. create/edit apply
 * PermissionOverwriteOptions (true=allow, false=deny, null=clear) to the
 * mute-related bits.
 */
function makeOverwritesMock(roleId: string) {
  const state = new Map<string, { allow: bigint; deny: bigint }>();
  const calls: OverwriteCall[] = [];

  function applyOptions(id: string, options: Record<string, boolean | null>): void {
    const entry = state.get(id) ?? { allow: 0n, deny: 0n };
    for (const [name, value] of Object.entries(options)) {
      const bit = MUTE_BITS[name];
      if (bit === undefined) continue;
      if (value === true) {
        entry.allow |= bit;
        entry.deny &= ~bit;
      } else if (value === false) {
        entry.deny |= bit;
        entry.allow &= ~bit;
      } else {
        entry.allow &= ~bit;
        entry.deny &= ~bit;
      }
    }
    state.set(id, entry);
  }

  function entryFor(id: string) {
    const s = state.get(id);
    if (!s) return undefined;
    return { id, allow: makeBitfield(s.allow), deny: makeBitfield(s.deny) };
  }

  return {
    cache: {
      has: (id: string) => state.has(id),
      get: (id: string) => entryFor(id),
    },
    calls,
    create: async (id: string, options: Record<string, boolean | null> = {}) => {
      calls.push({ op: 'create', id });
      applyOptions(id, options);
    },
    edit: async (id: string, options: Record<string, boolean | null> = {}) => {
      calls.push({ op: 'edit', id });
      applyOptions(id, options);
    },
    delete: async (id: string) => {
      calls.push({ op: 'delete', id });
      state.delete(id);
    },
    /** Test helper: force the raw allow/deny state of an overwrite entry. */
    set: (id: string, allow: bigint, deny: bigint) => {
      state.set(id, { allow, deny });
    },
    /** Test helper: read the raw state of an overwrite entry. */
    get: (id: string) => state.get(id),
  };
}

let channelCounter = 0;

function makeChannel(type: number, overwrites?: ReturnType<typeof makeOverwritesMock>, id?: string) {
  const ow = overwrites ?? makeOverwritesMock('muted-id');
  const channelId = id ?? `ch-${channelCounter++}`;
  return { id: channelId, name: `channel-${channelId}`, type, permissionOverwrites: ow };
}

function makeGuild(
  overrides: {
    id?: string;
    roles?: Role[];
    channels?: ReturnType<typeof makeChannel>[];
    me?: GuildMember;
    /** Members returned by members.fetch() during reconciliation tests. */
    memberList?: { id: string; roleIds: string[] }[];
    /** When set, members.fetch() rejects with this error. */
    fetchError?: Error;
  } = {},
): Guild {
  const roles = overrides.roles ?? [];
  const channels = overrides.channels ?? [];
  const everyoneRole = makeRole({ name: '@everyone', id: 'everyone' });
  const botRole = makeRole({ name: 'Bot', id: 'bot-role' });
  roles.push(botRole);
  return {
    id: overrides.id ?? 'guild1',
    roles: {
      cache: roles,
      everyone: everyoneRole,
      create: async function (opts: { name: string; permissions: any; reason: string }): Promise<Role> {
        const newRole = makeRole({ name: opts.name, permissions: opts.permissions || [] });
        roles.push(newRole);
        return newRole;
      },
      me: botRole,
      highest: botRole,
    } as unknown as Guild['roles'],
    members: {
      me: overrides.me ?? ({ roles: { highest: botRole } } as GuildMember),
      ...(overrides.fetchError !== undefined || overrides.memberList !== undefined
        ? {
            fetch: async () => {
              if (overrides.fetchError) throw overrides.fetchError;
              return (overrides.memberList ?? []).map((m) => ({
                id: m.id,
                roles: { cache: { has: (roleId: string) => m.roleIds.includes(roleId) } },
              }));
            },
          }
        : {}),
    },
    channels: {
      cache: new Map(channels.map((ch) => [ch.id, ch])),
    } as Guild['channels'],
  } as unknown as Guild;
}

function makeMember(roleIds: string[] = [], id: string = 'test-user') {
  const added: string[] = [];
  const removed: string[] = [];
  const ids = new Set(roleIds);
  return {
    added,
    removed,
    member: {
      id,
      roles: {
        cache: { has: (id: string) => ids.has(id) },
        add: async (role: { id: string }) => {
          added.push(role.id);
          ids.add(role.id);
        },
        remove: async (role: { id: string }) => {
          removed.push(role.id);
          ids.delete(role.id);
        },
      },
    } as unknown as GuildMember,
  };
}

// ── findMutedRole ─────────────────────────────────────────────

test('findMutedRole: finds role by name', () => {
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const otherRole = makeRole({ name: 'Other', id: 'other-id' });
  const guild = makeGuild({ roles: [otherRole, mutedRole] });
  const found = findMutedRole(guild);
  assert.equal(found?.id, 'muted-id');
});

test('findMutedRole: returns undefined when role missing', () => {
  const guild = makeGuild({ roles: [makeRole({ name: 'Admin' })] });
  assert.equal(findMutedRole(guild), undefined);
});

test('findMutedRole: handles empty role cache', () => {
  const guild = makeGuild({ roles: [] });
  assert.equal(findMutedRole(guild), undefined);
});

// ── ensureMutedRole ───────────────────────────────────────────

test('ensureMutedRole: returns existing role if found', async () => {
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'existing-id' });
  const guild = makeGuild({ roles: [mutedRole] });
  const result = await ensureMutedRole(guild);
  assert.equal(result.id, 'existing-id');
});

test('ensureMutedRole: creates role when missing', async () => {
  const guild = makeGuild({ roles: [] });
  const result = await ensureMutedRole(guild);
  assert.equal(result.name, MUTED_ROLE_NAME);
  assert.equal(result.permissions?.toArray?.()?.length ?? 0, 0);
  assert.ok((guild.roles.cache as Role[]).some((r) => r.name === MUTED_ROLE_NAME));
});

test('ensureMutedRole: refuses preexisting Muted role with dangerous permissions', async () => {
  const dangerous = makeRole({
    name: MUTED_ROLE_NAME,
    id: 'dangerous-id',
    permissions: makePermissions([PermissionFlagsBits.Administrator]),
  });
  const guild = makeGuild({ roles: [dangerous] });
  await assert.rejects(() => ensureMutedRole(guild), /dangerous permissions/);
});

test('ensureMutedRole: accepts preexisting Muted role with benign permissions', async () => {
  const benign = makeRole({
    name: MUTED_ROLE_NAME,
    id: 'benign-id',
    permissions: makePermissions([PermissionFlagsBits.ViewChannel]),
  });
  const guild = makeGuild({ roles: [benign] });
  const result = await ensureMutedRole(guild);
  assert.equal(result.id, 'benign-id');
});

// ── hasDangerousPermissions ───────────────────────────────────

test('hasDangerousPermissions: true when permissions are null (fail-closed)', () => {
  const role = makeRole({ permissions: null });
  assert.equal(hasDangerousPermissions(role), true);
});

test('hasDangerousPermissions: true for Administrator', () => {
  const role = makeRole({ permissions: makePermissions([PermissionFlagsBits.Administrator]) });
  assert.equal(hasDangerousPermissions(role), true);
});

test('hasDangerousPermissions: true for each dangerous flag', () => {
  const dangerous = [
    PermissionFlagsBits.ManageGuild,
    PermissionFlagsBits.ManageRoles,
    PermissionFlagsBits.ManageChannels,
    PermissionFlagsBits.ManageMessages,
    PermissionFlagsBits.ManageWebhooks,
    PermissionFlagsBits.ManageNicknames,
    PermissionFlagsBits.BanMembers,
    PermissionFlagsBits.KickMembers,
    PermissionFlagsBits.ModerateMembers,
    PermissionFlagsBits.PrioritySpeaker,
    PermissionFlagsBits.ManageThreads,
    PermissionFlagsBits.MentionEveryone,
  ];
  for (const flag of dangerous) {
    const role = makeRole({ permissions: makePermissions([flag]) });
    assert.equal(hasDangerousPermissions(role), true, `flag ${flag} not detected`);
  }
});

test('hasDangerousPermissions: false for benign permissions only', () => {
  const role = makeRole({
    permissions: makePermissions([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]),
  });
  assert.equal(hasDangerousPermissions(role), false);
});

// ── MUTE_OVERWRITE ────────────────────────────────────────────

test('MUTE_OVERWRITE: denies SendMessages and SendMessagesInThreads', () => {
  assert.equal(MUTE_OVERWRITE.SendMessages, false);
  assert.equal(MUTE_OVERWRITE.SendMessagesInThreads, false);
});

test('MUTE_OVERWRITE: denies AddReactions, Speak and Connect', () => {
  assert.equal(MUTE_OVERWRITE.AddReactions, false);
  assert.equal(MUTE_OVERWRITE.Speak, false);
  assert.equal(MUTE_OVERWRITE.Connect, false);
});

// ── MUTE_CHANNEL_TYPES ────────────────────────────────────────

test('MUTE_CHANNEL_TYPES: includes all channel types', () => {
  assert.ok(MUTE_CHANNEL_TYPES.includes(ChannelType.GuildText));
  assert.ok(MUTE_CHANNEL_TYPES.includes(ChannelType.GuildVoice));
  assert.ok(MUTE_CHANNEL_TYPES.includes(ChannelType.GuildStageVoice));
  assert.ok(MUTE_CHANNEL_TYPES.includes(ChannelType.GuildAnnouncement));
});

test('MUTE_CHANNEL_TYPES: includes Forum and Media channel types', () => {
  assert.ok(MUTE_CHANNEL_TYPES.includes(ChannelType.GuildForum));
  assert.ok(MUTE_CHANNEL_TYPES.includes(ChannelType.GuildMedia));
});

test('MUTE_CHANNEL_TYPES: excludes non-muted channel types', () => {
  assert.ok(!MUTE_CHANNEL_TYPES.includes(ChannelType.GuildAnnouncementThread));
  assert.ok(!MUTE_CHANNEL_TYPES.includes(ChannelType.GuildDM));
  assert.ok(!MUTE_CHANNEL_TYPES.includes(ChannelType.GuildCategory));
});

test('MUTE_CHANNEL_TYPES: length is 6', () => {
  assert.equal(MUTE_CHANNEL_TYPES.length, 6);
});

// ── verifyMuteOverwrite ───────────────────────────────────────

test('verifyMuteOverwrite: passes when all required denies are present', () => {
  const cache = new Map([['r1', { deny: { has: () => true } }]]);
  assert.doesNotThrow(() => verifyMuteOverwrite(cache, 'r1'));
});

test('verifyMuteOverwrite: throws when a required deny is missing', () => {
  const cache = new Map([
    ['r1', { deny: { has: (bit: bigint) => bit !== PermissionFlagsBits.SendMessagesInThreads } }],
  ]);
  assert.throws(() => verifyMuteOverwrite(cache, 'r1'), /does not deny/);
});

test('verifyMuteOverwrite: throws when cache entry is absent', () => {
  const cache = new Map<string, never>();
  assert.throws(() => verifyMuteOverwrite(cache, 'r1'), /could not be verified: no cache entry/);
});

test('verifyMuteOverwrite: throws when deny is missing or not a function', () => {
  const cache = new Map<string, { deny?: unknown }>([
    ['r1', {}],
    ['r2', { deny: 'not-a-function' }],
    ['r3', { deny: { has: 'nope' } }],
  ]);
  for (const id of ['r1', 'r2', 'r3']) {
    assert.throws(
      () => verifyMuteOverwrite(cache as never, id),
      /could not be verified: deny permissions unavailable/,
      `id ${id} did not throw`,
    );
  }
});

test('verifyMuteOverwrite: includes channel context in error messages', () => {
  const empty = new Map<string, never>();
  assert.throws(
    () => verifyMuteOverwrite(empty, 'r1', 'general-chat'),
    (err: Error) =>
      err.message.includes('on channel general-chat') &&
      err.message.includes('role r1'),
  );
  const partial = new Map([
    ['r1', { deny: { has: (bit: bigint) => bit !== PermissionFlagsBits.Connect } }],
  ]);
  assert.throws(
    () => verifyMuteOverwrite(partial, 'r1', 'voice-lobby'),
    (err: Error) => err.message.includes('on channel voice-lobby') && err.message.includes('does not deny'),
  );
});

// ── verifyRestoreComplete ─────────────────────────────────────

test('verifyRestoreComplete: passes when the cache entry is gone', () => {
  // A missing entry means the overwrite no longer exists, so there is
  // nothing left to verify and the restore counts as complete.
  const cache = new Map<string, never>();
  assert.doesNotThrow(() => verifyRestoreComplete(cache, 'r1'));
});

test('verifyRestoreComplete: passes when the entry exists and denies no mute bits', () => {
  const cache = new Map([['r1', { deny: { has: () => false } }]]);
  assert.doesNotThrow(() => verifyRestoreComplete(cache, 'r1'));
});

test('verifyRestoreComplete: throws when mute deny bits are still present', () => {
  const stillDenied = new Set<bigint>([
    PermissionFlagsBits.SendMessages,
    PermissionFlagsBits.Connect,
  ]);
  const cache = new Map([['r1', { deny: { has: (bit: bigint) => stillDenied.has(bit) } }]]);
  assert.throws(() => verifyRestoreComplete(cache, 'r1'), /did not clear 2 mute permission\(s\)/);
});

test('verifyRestoreComplete: throws when deny permissions are unavailable', () => {
  const cache = new Map([
    ['r1', {}],
    ['r2', { deny: 'not-a-function' }],
    ['r3', { deny: { has: 'nope' } }],
  ]);
  for (const id of ['r1', 'r2', 'r3']) {
    assert.throws(
      () => verifyRestoreComplete(cache as never, id),
      /could not be verified: deny permissions unavailable/,
      `id ${id} did not throw`,
    );
  }
});

test('verifyRestoreComplete: includes channel context in error messages', () => {
  const cache = new Map([
    ['r1', { deny: { has: (bit: bigint) => bit === PermissionFlagsBits.SendMessages } }],
  ]);
  assert.throws(
    () => verifyRestoreComplete(cache, 'r1', 'voice-lobby'),
    (err: Error) =>
      err.message.includes('on channel voice-lobby') &&
      err.message.includes('role r1') &&
      err.message.includes('did not clear'),
  );
});

// ── applyMute / removeMute ────────────────────────────────────

test('applyMute: adds role and applies overwrites on text and forum channels', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const textOw = makeOverwritesMock('muted-id');
  const forumOw = makeOverwritesMock('muted-id');
  const channels = [
    makeChannel(ChannelType.GuildText, textOw),
    makeChannel(ChannelType.GuildForum, forumOw),
    makeChannel(ChannelType.GuildCategory),
  ];
  const guild = makeGuild({ roles: [mutedRole], channels });
  const { member, added } = makeMember();
  await applyMute(db, guild, member, 'spamming');
  assert.deepEqual(added, ['muted-id']);
  assert.equal(textOw.calls.length, 1);
  assert.equal(textOw.calls[0].op, 'create');
  assert.equal(forumOw.calls.length, 1);
  assert.equal(forumOw.calls[0].op, 'create');
});

test('applyMute: edits existing overwrite instead of creating', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  await ow.create('muted-id');
  ow.calls.length = 0;
  const guild = makeGuild({ roles: [mutedRole], channels: [makeChannel(ChannelType.GuildText, ow)] });
  const { member } = makeMember();
  await applyMute(db, guild, member, null);
  assert.deepEqual(ow.calls, [{ op: 'edit', id: 'muted-id' }]);
});

test('applyMute: does not re-add role when member already has it', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const guild = makeGuild({ roles: [mutedRole], channels: [] });
  const { member, added } = makeMember(['muted-id']);
  await applyMute(db, guild, member, null);
  assert.deepEqual(added, []);
});

test('applyMute: processes more than one batch of channels', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const channels = Array.from({ length: 120 }, () => makeChannel(ChannelType.GuildText));
  const guild = makeGuild({ roles: [mutedRole], channels });
  const { member } = makeMember();
  await applyMute(db, guild, member, null);
  for (const ch of channels) {
    assert.equal((ch as { permissionOverwrites: { calls: unknown[] } }).permissionOverwrites.calls.length, 1);
  }
});

test('applyMute: throws aggregated error when a channel fails verification', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const badOw = {
    cache: {
      has: (id: string) => false,
      get: (id: string) => undefined,
    },
    calls: [] as { op: string }[],
    create: async () => {
      badOw.calls.push({ op: 'create' });
    },
    edit: async () => {
      badOw.calls.push({ op: 'edit' });
    },
  };
  const brokenChannel = {
    id: 'broken-ch',
    type: ChannelType.GuildText,
    name: 'broken',
    permissionOverwrites: badOw,
  };
  const guild = makeGuild({ roles: [mutedRole], channels: [brokenChannel as never] });
  const { member } = makeMember();
  await assert.rejects(
    () => applyMute(db, guild, member, null),
    (err: Error) =>
      err.message.includes('Mute was not fully applied') &&
      err.message.includes('broken') &&
      err.message.includes('no cache entry'),
  );
  assert.equal(badOw.calls.length, 1);
});

test('applyMute: snapshots the pre-mute overwrite state per channel', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const ch = makeChannel(ChannelType.GuildText, ow);
  // Pre-mute state: Speak already denied by a moderator, nothing allowed.
  ow.set('muted-id', 0n, PermissionFlagsBits.Speak);
  const guild = makeGuild({ roles: [mutedRole], channels: [ch] });
  const { member } = makeMember();
  await applyMute(db, guild, member, null);
  const snapshot = getSnapshot(db, 'guild1', ch.id);
  assert.deepEqual(snapshot, { allow: '0', deny: PermissionFlagsBits.Speak.toString() });
});

test('applyMute: writes zeroed snapshots when no overwrite existed before', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ch = makeChannel(ChannelType.GuildText);
  const guild = makeGuild({ roles: [mutedRole], channels: [ch] });
  const { member } = makeMember();
  await applyMute(db, guild, member, null);
  assert.deepEqual(getSnapshot(db, 'guild1', ch.id), { allow: '0', deny: '0' });
});

test('applyMute: keeps the earliest snapshot on re-mute (INSERT OR IGNORE)', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const ch = makeChannel(ChannelType.GuildText, ow);
  const guild = makeGuild({ roles: [mutedRole], channels: [ch] });
  const { member } = makeMember();
  insertSnapshot(db, 'guild1', ch.id, '42', '99');
  await applyMute(db, guild, member, null);
  assert.deepEqual(getSnapshot(db, 'guild1', ch.id), { allow: '42', deny: '99' });
});

test('applyMute: rolls back already-applied channels when a later channel fails', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const goodOw = makeOverwritesMock('muted-id');
  // Pre-existing moderator overwrite on the good channel: only Speak denied.
  goodOw.set('muted-id', 0n, PermissionFlagsBits.Speak);
  const goodCh = makeChannel(ChannelType.GuildText, goodOw, 'good-ch');
  const badOw = {
    cache: { has: () => false, get: () => undefined },
    create: async () => {},
    edit: async () => {},
  };
  const badCh = { id: 'bad-ch', name: 'bad', type: ChannelType.GuildText, permissionOverwrites: badOw };
  const guild = makeGuild({ roles: [mutedRole], channels: [goodCh as never, badCh as never] });
  const { member, removed } = makeMember([], 'user-x');
  await assert.rejects(() => applyMute(db, guild, member, null), /rolled back/);
  // The good channel is restored to its exact pre-mute state (Speak denied,
  // not blindly deleted), proving rollback uses the captured priors.
  assert.deepEqual(goodOw.get('muted-id'), { allow: 0n, deny: PermissionFlagsBits.Speak });
  assert.deepEqual(getSnapshot(db, 'guild1', 'good-ch'), { allow: '0', deny: PermissionFlagsBits.Speak.toString() });
  // Role removed from the member and the muted_members row cleaned up.
  assert.ok(removed.includes('muted-id'));
  const count = (db.prepare('SELECT COUNT(*) AS n FROM muted_members').get() as { n: number }).n;
  assert.equal(count, 0);
});

test('applyMute: rolls back a channel whose write succeeded but cache verification lagged', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  // Discord API state: the source of truth the bot writes through, kept
  // separate from the cache view so a lagging cache cannot hide a mutation.
  const apiState = new Map<string, { allow: bigint; deny: bigint }>();
  // Pre-mute moderator overwrite: only Speak denied.
  apiState.set('muted-id', { allow: 0n, deny: PermissionFlagsBits.Speak });
  const calls: { op: string; id: string }[] = [];

  function applyOptions(id: string, options: Record<string, boolean | null>): void {
    const entry = apiState.get(id) ?? { allow: 0n, deny: 0n };
    for (const [name, value] of Object.entries(options)) {
      const bit = MUTE_BITS[name];
      if (bit === undefined) continue;
      if (value === true) {
        entry.allow |= bit;
        entry.deny &= ~bit;
      } else if (value === false) {
        entry.deny |= bit;
        entry.allow &= ~bit;
      } else {
        entry.allow &= ~bit;
        entry.deny &= ~bit;
      }
    }
    apiState.set(id, entry);
  }

  // Cache-lag simulation: the first cache read after a successful write
  // returns stale data (no entry here), as if the local cache had not caught
  // up with the API mutation yet. Later reads see the updated state, so the
  // rollback path can observe and restore the mutated overwrite.
  let writesDone = 0;
  let postWriteReads = 0;
  const ow = {
    cache: {
      has: (id: string) => apiState.has(id),
      get: (id: string) => {
        if (writesDone > 0) {
          postWriteReads += 1;
          if (postWriteReads === 1) return undefined; // lagging during verify
        }
        const s = apiState.get(id);
        return s ? { id, allow: makeBitfield(s.allow), deny: makeBitfield(s.deny) } : undefined;
      },
    },
    calls,
    create: async (id: string, options: Record<string, boolean | null> = {}) => {
      calls.push({ op: 'create', id });
      applyOptions(id, options);
      writesDone += 1;
    },
    edit: async (id: string, options: Record<string, boolean | null> = {}) => {
      calls.push({ op: 'edit', id });
      applyOptions(id, options);
      writesDone += 1;
    },
    delete: async (id: string) => {
      calls.push({ op: 'delete', id });
      apiState.delete(id);
      writesDone += 1;
    },
  };
  const ch = { id: 'lag-ch', name: 'lag-channel', type: ChannelType.GuildText, permissionOverwrites: ow };
  const guild = makeGuild({ roles: [mutedRole], channels: [ch as never] });
  const { member, removed } = makeMember([], 'user-y');
  await assert.rejects(
    () => applyMute(db, guild, member, null),
    (err: Error) =>
      err.message.includes('Mute was not fully applied') &&
      err.message.includes('lag-channel') &&
      err.message.includes('no cache entry'),
  );
  // First edit = the mute write (succeeded in the API), second edit = the
  // rollback restore. Under the old succeeded-only rollback this channel was
  // skipped and only one call would be present.
  assert.deepEqual(
    calls.map((c) => c.op),
    ['edit', 'edit'],
  );
  // Final API state: the moderator's Speak deny survives, every mute deny bit
  // written by the failed-verification mute is gone.
  assert.deepEqual(apiState.get('muted-id'), { allow: 0n, deny: PermissionFlagsBits.Speak });
  assert.ok(removed.includes('muted-id'));
  const count = (db.prepare('SELECT COUNT(*) AS n FROM muted_members').get() as { n: number }).n;
  assert.equal(count, 0);
});

test('removeMute: removes role and deletes overwrites when no snapshot exists', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  await ow.create('muted-id', MUTE_OVERWRITE);
  ow.calls.length = 0;
  const guild = makeGuild({ roles: [mutedRole], channels: [makeChannel(ChannelType.GuildText, ow)] });
  const { member, removed } = makeMember(['muted-id']);
  await removeMute(db, guild, member, 'appeal accepted');
  assert.deepEqual(removed, ['muted-id']);
  assert.deepEqual(ow.calls, [{ op: 'delete', id: 'muted-id' }]);
});

test('removeMute: no-op when Muted role does not exist', async () => {
  const db = makeTestDb();
  const guild = makeGuild({ roles: [] });
  const { member } = makeMember();
  await assert.doesNotReject(() => removeMute(db, guild, member, null));
});

test('removeMute: restores pre-mute denied bits and clears mute-only denies', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const ch = makeChannel(ChannelType.GuildText, ow);
  // Pre-mute: Speak denied by a moderator.
  ow.set('muted-id', 0n, PermissionFlagsBits.Speak);
  const guild = makeGuild({ roles: [mutedRole], channels: [ch] });
  const { member, removed } = makeMember();
  await applyMute(db, guild, member, null);
  ow.calls.length = 0;
  await removeMute(db, guild, member, 'unmute');
  assert.deepEqual(removed, ['muted-id']);
  assert.deepEqual(ow.calls, [{ op: 'edit', id: 'muted-id' }]);
  const final = ow.get('muted-id');
  assert.ok(final);
  assert.equal(final.deny & PermissionFlagsBits.Speak, PermissionFlagsBits.Speak);
  assert.equal(final.deny & ~PermissionFlagsBits.Speak, 0n);
  assert.equal(final.allow, 0n);
  // Snapshot row is kept so a later re-mute reuses the same pre-mute state.
  assert.deepEqual(getSnapshot(db, 'guild1', ch.id), { allow: '0', deny: PermissionFlagsBits.Speak.toString() });
});

test('removeMute: deletes the overwrite when the restored state would be empty', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const ch = makeChannel(ChannelType.GuildText, ow);
  const guild = makeGuild({ roles: [mutedRole], channels: [ch] });
  const { member } = makeMember();
  await applyMute(db, guild, member, null);
  ow.calls.length = 0;
  await removeMute(db, guild, member, null);
  assert.deepEqual(ow.calls, [{ op: 'delete', id: 'muted-id' }]);
  assert.equal(ow.get('muted-id'), undefined);
});

test('removeMute: keeps permission bits outside the mute mask untouched', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const ch = makeChannel(ChannelType.GuildText, ow);
  // Pre-mute: ViewChannel allowed by a moderator.
  ow.set('muted-id', PermissionFlagsBits.ViewChannel, 0n);
  const guild = makeGuild({ roles: [mutedRole], channels: [ch] });
  const { member } = makeMember();
  await applyMute(db, guild, member, null);
  await removeMute(db, guild, member, null);
  const final = ow.get('muted-id');
  assert.ok(final);
  assert.equal(final.allow & PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ViewChannel);
  assert.equal(final.deny, 0n);
});

test('removeMute: deletes orphan snapshot rows for channels that no longer exist', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const ch = makeChannel(ChannelType.GuildText, ow);
  const guild = makeGuild({ roles: [mutedRole], channels: [ch] });
  insertSnapshot(db, 'guild1', 'ghost-channel', '0', '0');
  insertSnapshot(db, 'guild1', ch.id, '0', '0');
  const { member } = makeMember();
  await removeMute(db, guild, member, null);
  assert.equal(getSnapshot(db, 'guild1', 'ghost-channel'), undefined);
  assert.notEqual(getSnapshot(db, 'guild1', ch.id), undefined);
});

test('removeMute: orphan cleanup does not touch other guilds rows', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const guild = makeGuild({ roles: [mutedRole], channels: [] });
  insertSnapshot(db, 'guild2', 'ghost-channel', '0', '0');
  const { member } = makeMember();
  await removeMute(db, guild, member, null);
  assert.notEqual(getSnapshot(db, 'guild2', 'ghost-channel'), undefined);
});

test('applyMute/removeMute: overwrites stay until the last muted member is unmuted', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const ch = makeChannel(ChannelType.GuildText, ow);
  const guild = makeGuild({ roles: [mutedRole], channels: [ch] });
  const alice = makeMember([], 'user-alice');
  const bob = makeMember([], 'user-bob');
  await applyMute(db, guild, alice.member, 'spam');
  await applyMute(db, guild, bob.member, 'spam');
  const tracked = (db.prepare('SELECT COUNT(*) AS n FROM muted_members').get() as { n: number }).n;
  assert.equal(tracked, 2);
  // Unmuting Alice must NOT restore the overwrites: Bob is still muted.
  await removeMute(db, guild, alice.member, null);
  assert.ok(alice.removed.includes('muted-id'));
  const afterAlice = ow.get('muted-id');
  assert.ok(afterAlice);
  for (const bit of Object.values(MUTE_BITS)) {
    assert.equal(afterAlice.deny & bit, bit);
  }
  // Unmuting Bob (last muted member) restores the pre-mute state.
  await removeMute(db, guild, bob.member, null);
  assert.ok(bob.removed.includes('muted-id'));
  assert.equal(ow.get('muted-id'), undefined);
});

// ── applyMuteOverwriteToChannel ───────────────────────────────

test('applyMuteOverwriteToChannel: creates and verifies overwrite on new channel', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const guild = makeGuild({ roles: [mutedRole] });
  const channel = { type: ChannelType.GuildText, guild, name: 'new-channel', permissionOverwrites: ow };
  await applyMuteOverwriteToChannel(db, channel as never);
  assert.deepEqual(ow.calls, [{ op: 'create', id: 'muted-id' }]);
});

test('applyMuteOverwriteToChannel: skips non-mutable channel types', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const guild = makeGuild({ roles: [mutedRole] });
  const channel = { type: ChannelType.GuildCategory, guild, name: 'cat', permissionOverwrites: ow };
  await applyMuteOverwriteToChannel(db, channel as never);
  assert.deepEqual(ow.calls, []);
});

test('applyMuteOverwriteToChannel: throws when verification fails', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = {
    cache: { has: () => false, get: () => undefined },
    create: async () => {},
    edit: async () => {},
  };
  const guild = makeGuild({ roles: [mutedRole] });
  const channel = { type: ChannelType.GuildText, guild, name: 'ghost', permissionOverwrites: ow };
  await assert.rejects(
    () => applyMuteOverwriteToChannel(db, channel as never),
    /on channel ghost.*could not be verified: no cache entry/,
  );
});

test('applyMuteOverwriteToChannel: snapshots the pre-existing overwrite before enforcing', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  // A moderator-set overwrite already exists on this channel.
  ow.set('muted-id', 0n, PermissionFlagsBits.Speak);
  const guild = makeGuild({ roles: [mutedRole] });
  const channel = { ...makeChannel(ChannelType.GuildText, ow), guild };
  await applyMuteOverwriteToChannel(db, channel as never);
  // The pre-existing state is captured, not lost.
  assert.deepEqual(getSnapshot(db, 'guild1', channel.id), {
    allow: '0',
    deny: PermissionFlagsBits.Speak.toString(),
  });
  // The mute overwrite was still applied on top of it.
  const state = ow.get('muted-id');
  assert.ok(state);
  for (const bit of Object.values(MUTE_BITS)) {
    assert.equal(state.deny & bit, bit);
  }
});

test('applyMuteOverwriteToChannel: keeps the earliest snapshot (INSERT OR IGNORE)', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const guild = makeGuild({ roles: [mutedRole] });
  const channel = { ...makeChannel(ChannelType.GuildText, ow), guild };
  insertSnapshot(db, 'guild1', channel.id, '7', '8');
  await applyMuteOverwriteToChannel(db, channel as never);
  assert.deepEqual(getSnapshot(db, 'guild1', channel.id), { allow: '7', deny: '8' });
});

// ── three-state muted_members tracking (defect D) ────────────

test('applyMute: tracks the muted member with status active', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const guild = makeGuild({ roles: [mutedRole], channels: [makeChannel(ChannelType.GuildText)] });
  const { member } = makeMember([], 'user-track');
  await applyMute(db, guild, member, 'spam');
  const row = db
    .prepare('SELECT status, muted_at FROM muted_members WHERE guild_id = ? AND user_id = ?')
    .get('guild1', 'user-track') as { status: string | null; muted_at: number } | undefined;
  assert.ok(row);
  assert.equal(row.status, 'active');
  assert.ok(row.muted_at > 0);
});

test('applyMute: refreshes stale tracking rows (NULL or rollback_failed) back to active', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const guild = makeGuild({ roles: [mutedRole] });
  // A pre-v8 row (NULL status) and a row left behind by a partially failed
  // rollback must both be refreshed by the upsert, not skipped by it.
  db.prepare(
    "INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('guild1', 'user-legacy', 1, NULL)",
  ).run();
  db.prepare(
    "INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('guild1', 'user-stuck', 2, 'rollback_failed')",
  ).run();
  const legacy = makeMember([], 'user-legacy');
  await applyMute(db, guild, legacy.member, null);
  const stuck = makeMember([], 'user-stuck');
  await applyMute(db, guild, stuck.member, null);
  const rows = db
    .prepare("SELECT user_id, status FROM muted_members WHERE guild_id = 'guild1' ORDER BY user_id")
    .all() as { user_id: string; status: string | null }[];
  assert.deepEqual(rows, [
    { user_id: 'user-legacy', status: 'active' },
    { user_id: 'user-stuck', status: 'active' },
  ]);
});

test('applyMute: full rollback deletes the tracking row', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const badOw = {
    cache: { has: () => false, get: () => undefined },
    create: async () => {},
    edit: async () => {},
  };
  const badCh = { id: 'bad-ch', name: 'bad', type: ChannelType.GuildText, permissionOverwrites: badOw };
  const guild = makeGuild({ roles: [mutedRole], channels: [badCh as never] });
  const { member, removed } = makeMember([], 'user-full');
  await assert.rejects(
    () => applyMute(db, guild, member, null),
    (err: Error) =>
      err.message.includes('Mute was not fully applied') &&
      err.message.includes('was rolled back') &&
      !err.message.includes('PARTIALLY'),
  );
  // A fully reconciled rollback leaves no tracking row behind.
  const count = (db.prepare('SELECT COUNT(*) AS n FROM muted_members').get() as { n: number }).n;
  assert.equal(count, 0);
  assert.ok(removed.includes('muted-id'));
});

test('applyMute: partial rollback keeps the row as rollback_failed', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  // Both the mute write and the rollback restore route through `edit`
  // (a pre-existing overwrite exists), and `edit` always fails here: the
  // final channel state stays unknown, so the row must survive as
  // 'rollback_failed' instead of being deleted.
  const stuckOw = {
    cache: {
      has: () => true,
      get: () => ({
        allow: makeBitfield(PermissionFlagsBits.ViewChannel),
        deny: makeBitfield(0n),
      }),
    },
    create: async () => {
      throw new Error('boom');
    },
    edit: async () => {
      throw new Error('boom');
    },
    delete: async () => {
      throw new Error('boom');
    },
  };
  const stuckCh = { id: 'stuck-ch', name: 'stuck', type: ChannelType.GuildText, permissionOverwrites: stuckOw };
  const guild = makeGuild({ roles: [mutedRole], channels: [stuckCh as never] });
  const { member, removed } = makeMember([], 'user-partial');
  await assert.rejects(
    () => applyMute(db, guild, member, null),
    (err: Error) =>
      err.message.includes('only PARTIALLY rolled back') &&
      err.message.includes('stuck') &&
      err.message.includes('rollback issues'),
  );
  const row = db
    .prepare('SELECT status FROM muted_members WHERE guild_id = ? AND user_id = ?')
    .get('guild1', 'user-partial') as { status: string | null } | undefined;
  assert.ok(row);
  assert.equal(row.status, 'rollback_failed');
  // The role was re-removed from the member even though the channel restore failed.
  assert.ok(removed.includes('muted-id'));
});

test('applyMute: rollback whose restore silently no-ops ends as rollback_failed', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  // The mute edit fails, then the rollback restore resolves WITHOUT throwing
  // (delete no-ops) while the cached overwrite still carries the mute deny
  // bit: the API "succeeds" but the real state never changes. Before the
  // failed edit the cache reports zero deny bits, so the pre-mute snapshot is
  // empty and the rollback routes through delete. verifyRestoreComplete must
  // catch the silent no-op and keep the row as 'rollback_failed'.
  let nooped = false;
  const silentOw = {
    cache: {
      has: () => true,
      get: () =>
        nooped
          ? {
              allow: makeBitfield(0n),
              deny: makeBitfield(PermissionFlagsBits.SendMessages),
            }
          : {
              allow: makeBitfield(0n),
              deny: makeBitfield(0n),
            },
    },
    create: async () => {
      throw new Error('boom');
    },
    edit: async () => {
      nooped = true;
      throw new Error('boom');
    },
    delete: async () => {},
  };
  const silentCh = { id: 'silent-ch', name: 'silent', type: ChannelType.GuildText, permissionOverwrites: silentOw };
  const guild = makeGuild({ roles: [mutedRole], channels: [silentCh as never] });
  const { member, removed } = makeMember([], 'user-silent-rollback');
  await assert.rejects(
    () => applyMute(db, guild, member, null),
    (err: Error) =>
      err.message.includes('only PARTIALLY rolled back') &&
      err.message.includes('rollback issues'),
  );
  const row = db
    .prepare('SELECT status FROM muted_members WHERE guild_id = ? AND user_id = ?')
    .get('guild1', 'user-silent-rollback') as { status: string | null } | undefined;
  assert.ok(row);
  assert.equal(row.status, 'rollback_failed');
  // The role was re-removed from the member even though the restore no-oped.
  assert.ok(removed.includes('muted-id'));
});

test('applyMute: roles.add failure deletes the intent row and mutates nothing', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const guild = makeGuild({ roles: [mutedRole], channels: [makeChannel(ChannelType.GuildText, ow)] });
  const { member, added } = makeMember([], 'user-addfail');
  let statusDuringAdd: string | null | undefined;
  member.roles.add = async () => {
    // The intent row must already exist (status 'mutating') when the role
    // add is attempted — that ordering is the defect-C fix.
    const row = db
      .prepare('SELECT status FROM muted_members WHERE guild_id = ? AND user_id = ?')
      .get('guild1', 'user-addfail') as { status: string | null } | undefined;
    statusDuringAdd = row?.status;
    throw new Error('Missing Permissions');
  };
  await assert.rejects(() => applyMute(db, guild, member, null), (err: Error) =>
    err.message.includes('Missing Permissions'),
  );
  assert.equal(statusDuringAdd, 'mutating');
  const row = db
    .prepare('SELECT * FROM muted_members WHERE guild_id = ? AND user_id = ?')
    .get('guild1', 'user-addfail');
  assert.equal(row, undefined);
  assert.deepEqual(added, []);
  assert.deepEqual(ow.calls, []);
});

test('applyMute: roles.add failure restores a pre-existing tracking row', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const guild = makeGuild({ roles: [mutedRole], channels: [makeChannel(ChannelType.GuildText, ow)] });
  // A previous mute ended in a partial rollback: the row tracks an unknown
  // real state and must survive a failed re-mute attempt unchanged.
  db.prepare(
    "INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('guild1', 'user-retry', 777, 'rollback_failed')",
  ).run();
  const { member } = makeMember([], 'user-retry');
  member.roles.add = async () => {
    throw new Error('Missing Permissions');
  };
  await assert.rejects(() => applyMute(db, guild, member, null), (err: Error) =>
    err.message.includes('Missing Permissions'),
  );
  const row = db
    .prepare('SELECT status, muted_at FROM muted_members WHERE guild_id = ? AND user_id = ?')
    .get('guild1', 'user-retry') as { status: string | null; muted_at: number } | undefined;
  assert.ok(row);
  assert.equal(row.status, 'rollback_failed');
  assert.equal(row.muted_at, 777);
  assert.deepEqual(ow.calls, []);
});

test('applyMute: SQLite insert failure aborts before any Discord mutation', async () => {
  const db = makeTestDb();
  db.exec(
    "CREATE TRIGGER fail_muted_insert BEFORE INSERT ON muted_members BEGIN SELECT RAISE(ABORT, 'injected insert failure'); END;",
  );
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const guild = makeGuild({ roles: [mutedRole], channels: [makeChannel(ChannelType.GuildText, ow)] });
  const { member, added } = makeMember([], 'user-sqlfail');
  await assert.rejects(() => applyMute(db, guild, member, null), (err: Error) =>
    err.message.includes('injected insert failure'),
  );
  // The intent row is written first, so a SQLite failure here means the
  // role add and every channel write were never reached.
  assert.deepEqual(added, []);
  assert.deepEqual(ow.calls, []);
});

test('applyMute: unexpected failure after the role add leaves an identifiable mutating row', async () => {
  const db = makeTestDb();
  db.exec(
    "CREATE TRIGGER fail_snapshot BEFORE INSERT ON mute_overwrite_snapshots BEGIN SELECT RAISE(ABORT, 'injected snapshot failure'); END;",
  );
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const guild = makeGuild({ roles: [mutedRole], channels: [makeChannel(ChannelType.GuildText, ow)] });
  const { member, added } = makeMember([], 'user-crash');
  await assert.rejects(() => applyMute(db, guild, member, null), (err: Error) =>
    err.message.includes('injected snapshot failure'),
  );
  // The role was added before the crash: reconciliation must be able to
  // find this half-finished mute via the 'mutating' row.
  const row = db
    .prepare('SELECT status FROM muted_members WHERE guild_id = ? AND user_id = ?')
    .get('guild1', 'user-crash') as { status: string | null } | undefined;
  assert.ok(row);
  assert.equal(row.status, 'mutating');
  assert.ok(added.includes('muted-id'));
  assert.deepEqual(ow.calls, []);
});

test('removeMute: keeps overwrites while a rollback_failed row remains', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const ch = makeChannel(ChannelType.GuildText, ow);
  const guild = makeGuild({ roles: [mutedRole], channels: [ch] });
  // An earlier mute ended in a partial rollback: the final channel state is
  // unknown, so the guild still counts as unresolved.
  db.prepare(
    "INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('guild1', 'user-stuck', 1, 'rollback_failed')",
  ).run();
  const { member } = makeMember([], 'user-fresh');
  await applyMute(db, guild, member, null);
  const before = ow.get('muted-id');
  assert.ok(before);
  assert.equal(before.deny & PermissionFlagsBits.SendMessages, PermissionFlagsBits.SendMessages);
  await removeMute(db, guild, member, null);
  // Only the stuck row remains, so the global overwrite restore must NOT
  // run: the deny bits stay in place for the unresolved mute.
  const remaining = (
    db.prepare("SELECT COUNT(*) AS n FROM muted_members WHERE guild_id = 'guild1'").get() as { n: number }
  ).n;
  assert.equal(remaining, 1);
  const after = ow.get('muted-id');
  assert.ok(after);
  assert.equal(after.deny & PermissionFlagsBits.SendMessages, PermissionFlagsBits.SendMessages);
});

// V14 Defect A (T97): unmute failures must leave an identifiable 'restoring'
// / 'restore_failed' row instead of silently losing the tracking state.

test('removeMute: status is set to restoring before the role removal', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const guild = makeGuild({ roles: [mutedRole], channels: [makeChannel(ChannelType.GuildText, ow)] });
  db.prepare(
    "INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('guild1', 'user-order', 1, 'active')",
  ).run();
  const { member } = makeMember(['muted-id'], 'user-order');
  let statusDuringRemove: string | null | undefined;
  member.roles.remove = async () => {
    // The unmute intent must already be persisted ('restoring') when the
    // role removal is attempted — that ordering is the defect-A fix.
    const row = db
      .prepare('SELECT status FROM muted_members WHERE guild_id = ? AND user_id = ?')
      .get('guild1', 'user-order') as { status: string | null } | undefined;
    statusDuringRemove = row?.status;
    throw new Error('Missing Permissions');
  };
  await assert.rejects(() => removeMute(db, guild, member, null), (err: Error) =>
    err.message.includes('Missing Permissions'),
  );
  assert.equal(statusDuringRemove, 'restoring');
  const row = db
    .prepare('SELECT status FROM muted_members WHERE guild_id = ? AND user_id = ?')
    .get('guild1', 'user-order') as { status: string | null } | undefined;
  assert.ok(row);
  assert.equal(row.status, 'restore_failed');
  assert.deepEqual(ow.calls, []);
});

test('removeMute: roles.remove failure keeps the row as restore_failed', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const guild = makeGuild({ roles: [mutedRole], channels: [makeChannel(ChannelType.GuildText, ow)] });
  db.prepare(
    "INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('guild1', 'user-removefail', 1, 'active')",
  ).run();
  const { member, removed } = makeMember(['muted-id'], 'user-removefail');
  member.roles.remove = async () => {
    throw new Error('injected remove failure');
  };
  await assert.rejects(() => removeMute(db, guild, member, null), (err: Error) =>
    err.message.includes('injected remove failure'),
  );
  assert.deepEqual(removed, []);
  // The row must survive as 'restore_failed': deleting it here would
  // silently lose the unmute in progress.
  const row = db
    .prepare('SELECT status FROM muted_members WHERE guild_id = ? AND user_id = ?')
    .get('guild1', 'user-removefail') as { status: string | null } | undefined;
  assert.ok(row);
  assert.equal(row.status, 'restore_failed');
  assert.deepEqual(ow.calls, []);
});

test('removeMute: overwrite restore failure keeps the row as restore_failed', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  // The restore routes through `edit` (the pre-mute snapshot is non-empty)
  // and `edit` always fails here, so the final channel state stays unknown.
  const stuckOw = {
    cache: {
      has: () => true,
      get: () => ({
        allow: makeBitfield(PermissionFlagsBits.SendMessages),
        deny: makeBitfield(0n),
      }),
    },
    create: async () => {
      throw new Error('boom');
    },
    edit: async () => {
      throw new Error('boom');
    },
    delete: async () => {
      throw new Error('boom');
    },
  };
  const stuckCh = { id: 'stuck-ch', name: 'stuck', type: ChannelType.GuildText, permissionOverwrites: stuckOw };
  const guild = makeGuild({ roles: [mutedRole], channels: [stuckCh as never] });
  db.prepare(
    "INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('guild1', 'user-restorefail', 1, 'active')",
  ).run();
  insertSnapshot(db, 'guild1', 'stuck-ch', '0', PermissionFlagsBits.SendMessages.toString());
  const { member, removed } = makeMember(['muted-id'], 'user-restorefail');
  await assert.rejects(() => removeMute(db, guild, member, null), (err: Error) =>
    err.message.includes('boom'),
  );
  // The role removal succeeded, but the overwrite restore failed: the row
  // must survive as 'restore_failed' so reconciliation can retry it.
  assert.ok(removed.includes('muted-id'));
  const row = db
    .prepare('SELECT status FROM muted_members WHERE guild_id = ? AND user_id = ?')
    .get('guild1', 'user-restorefail') as { status: string | null } | undefined;
  assert.ok(row);
  assert.equal(row.status, 'restore_failed');
  const snapshot = getSnapshot(db, 'guild1', 'stuck-ch');
  assert.ok(snapshot);
  assert.equal(snapshot.deny, PermissionFlagsBits.SendMessages.toString());
});

test('removeMute: overwrite restore that silently no-ops ends as restore_failed', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  // cache.get always reports every mute deny bit while edit/delete resolve
  // without throwing: the API "succeeds" but the overwrites never change.
  // verifyRestoreComplete must catch the silent no-op and keep the row.
  const allMuteDenies = REQUIRED_DENIES.reduce((acc, flag) => acc | flag, 0n);
  const silentOw = {
    cache: {
      has: () => true,
      get: () => ({
        allow: makeBitfield(0n),
        deny: makeBitfield(allMuteDenies),
      }),
    },
    create: async () => {},
    edit: async () => {},
    delete: async () => {},
  };
  const silentCh = { id: 'silent-ch', name: 'silent', type: ChannelType.GuildText, permissionOverwrites: silentOw };
  const guild = makeGuild({ roles: [mutedRole], channels: [silentCh as never] });
  db.prepare(
    "INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('guild1', 'user-silent-noop', 1, 'active')",
  ).run();
  insertSnapshot(db, 'guild1', 'silent-ch', '0', '0');
  const { member, removed } = makeMember(['muted-id'], 'user-silent-noop');
  await assert.rejects(() => removeMute(db, guild, member, null), /did not clear 5 mute permission\(s\)/);
  // The role removal succeeded, but the silent no-op restore was detected:
  // the row must survive as 'restore_failed' so reconciliation can retry it.
  assert.ok(removed.includes('muted-id'));
  const row = db
    .prepare('SELECT status FROM muted_members WHERE guild_id = ? AND user_id = ?')
    .get('guild1', 'user-silent-noop') as { status: string | null } | undefined;
  assert.ok(row);
  assert.equal(row.status, 'restore_failed');
  // Unmute never writes snapshots: the pre-mute snapshot is untouched.
  const snapshot = getSnapshot(db, 'guild1', 'silent-ch');
  assert.ok(snapshot);
  assert.equal(snapshot.deny, '0');
});

test('removeMute: untracked member failure leaves no tracking row', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const guild = makeGuild({ roles: [mutedRole], channels: [makeChannel(ChannelType.GuildText, ow)] });
  // No muted_members row: this member predates tracking, so there is no
  // state to protect and a failure must not synthesize one.
  const { member } = makeMember(['muted-id'], 'user-untracked');
  member.roles.remove = async () => {
    throw new Error('injected remove failure');
  };
  await assert.rejects(() => removeMute(db, guild, member, null), (err: Error) =>
    err.message.includes('injected remove failure'),
  );
  const count = (db.prepare('SELECT COUNT(*) AS n FROM muted_members').get() as { n: number }).n;
  assert.equal(count, 0);
  assert.deepEqual(ow.calls, []);
});

// V15 Defaut A (T106): removeMute doit etre idempotent, reprenable apres
// restore_failed, resilient a une panne SQLite de nettoyage, preservant les
// snapshots apres succes, et fonctionnel pour un membre non suivi.

test('removeMute: double call on an already-unmuted member is a safe no-op', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const guild = makeGuild({ roles: [mutedRole], channels: [makeChannel(ChannelType.GuildText, ow)] });
  const { member, removed } = makeMember([], 'user-double');
  // First call: no tracking row, no role, no overwrite — nothing to do.
  await removeMute(db, guild, member, null);
  // Second call must behave identically: no synthesized row, no Discord write.
  await removeMute(db, guild, member, null);
  const count = (db.prepare('SELECT COUNT(*) AS n FROM muted_members').get() as { n: number }).n;
  assert.equal(count, 0);
  assert.deepEqual(removed, []);
  assert.deepEqual(ow.calls, []);
});

test('removeMute: retry after restore_failed completes the unmute and cleans up', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const ch = makeChannel(ChannelType.GuildText, ow);
  const guild = makeGuild({ roles: [mutedRole], channels: [ch] });
  const { member, removed } = makeMember(['muted-id'], 'user-retry');
  await applyMute(db, guild, member, null);
  // Simulate a previous unmute attempt that failed mid-way.
  db.prepare(
    "UPDATE muted_members SET status = 'restore_failed' WHERE guild_id = 'guild1' AND user_id = 'user-retry'",
  ).run();
  let failRemove = true;
  const realRemove = member.roles.remove;
  member.roles.remove = async (role, reason) => {
    if (failRemove) throw new Error('injected retry failure');
    return realRemove(role, reason);
  };
  await assert.rejects(() => removeMute(db, guild, member, null), (err: Error) =>
    err.message.includes('injected retry failure'),
  );
  let row = db
    .prepare('SELECT status FROM muted_members WHERE guild_id = ? AND user_id = ?')
    .get('guild1', 'user-retry') as { status: string | null } | undefined;
  assert.ok(row);
  assert.equal(row.status, 'restore_failed');
  // The role removal works again: the retry must now complete fully.
  failRemove = false;
  await removeMute(db, guild, member, null);
  row = db
    .prepare('SELECT status FROM muted_members WHERE guild_id = ? AND user_id = ?')
    .get('guild1', 'user-retry') as { status: string | null } | undefined;
  assert.equal(row, undefined);
  assert.ok(removed.includes('muted-id'));
  // The pre-mute snapshot was empty, so the overwrite is deleted entirely.
  assert.equal(ow.get('muted-id'), undefined);
  // Snapshots are deliberately kept after a successful unmute.
  const snapshot = getSnapshot(db, 'guild1', ch.id);
  assert.ok(snapshot);
  assert.deepEqual(snapshot, { allow: '0', deny: '0' });
});

test('removeMute: SQLite failure on the final cleanup keeps the row as restore_failed', async () => {
  const db = makeTestDb();
  db.exec(
    "CREATE TRIGGER fail_cleanup_delete BEFORE DELETE ON muted_members BEGIN SELECT RAISE(ABORT, 'injected cleanup delete failure'); END;",
  );
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const guild = makeGuild({ roles: [mutedRole], channels: [makeChannel(ChannelType.GuildText, ow)] });
  db.prepare(
    "INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('guild1', 'user-cleanfail', 1, 'active')",
  ).run();
  ow.set('muted-id', 0n, PermissionFlagsBits.SendMessages);
  const { member, removed } = makeMember(['muted-id'], 'user-cleanfail');
  await assert.rejects(() => removeMute(db, guild, member, null), (err: Error) =>
    err.message.includes('injected cleanup delete failure'),
  );
  // The Discord side completed: role removed and overwrite restored.
  assert.ok(removed.includes('muted-id'));
  assert.equal(ow.get('muted-id'), undefined);
  // The tracking row must not be lost: the cleanup failure leaves it as
  // 'restore_failed' so a retry or reconciliation can finish the unmute.
  const row = db
    .prepare('SELECT status FROM muted_members WHERE guild_id = ? AND user_id = ?')
    .get('guild1', 'user-cleanfail') as { status: string | null } | undefined;
  assert.ok(row);
  assert.equal(row.status, 'restore_failed');
});

test('removeMute: successful unmute preserves the snapshot and restores its non-mute bits', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const ch = makeChannel(ChannelType.GuildText, ow, 'ch-keep-snapshot');
  const guild = makeGuild({ roles: [mutedRole], channels: [ch] });
  // Pre-mute state denied Speak: the restore must keep that bit instead of
  // deleting the whole overwrite.
  insertSnapshot(db, 'guild1', 'ch-keep-snapshot', '0', PermissionFlagsBits.Speak.toString());
  const allMuteDenies = REQUIRED_DENIES.reduce((acc, flag) => acc | flag, 0n);
  ow.set('muted-id', 0n, allMuteDenies);
  db.prepare(
    "INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('guild1', 'user-keep', 1, 'active')",
  ).run();
  const { member, removed } = makeMember(['muted-id'], 'user-keep');
  await removeMute(db, guild, member, null);
  assert.ok(removed.includes('muted-id'));
  // The overwrite survived with only the pre-mute Speak deny.
  const after = ow.get('muted-id');
  assert.ok(after);
  assert.equal(after.deny, PermissionFlagsBits.Speak);
  assert.equal(after.allow, 0n);
  // The snapshot is untouched: a later re-mute reuses it via INSERT OR IGNORE.
  const snapshot = getSnapshot(db, 'guild1', 'ch-keep-snapshot');
  assert.ok(snapshot);
  assert.deepEqual(snapshot, { allow: '0', deny: PermissionFlagsBits.Speak.toString() });
  const count = (db.prepare('SELECT COUNT(*) AS n FROM muted_members').get() as { n: number }).n;
  assert.equal(count, 0);
});

test('removeMute: untracked member without snapshot unmutes via the legacy blanket delete', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const guild = makeGuild({ roles: [mutedRole], channels: [makeChannel(ChannelType.GuildText, ow)] });
  // No snapshot row (e.g. a mute predating migration 6) and no tracking row.
  const allMuteDenies = REQUIRED_DENIES.reduce((acc, flag) => acc | flag, 0n);
  ow.set('muted-id', 0n, allMuteDenies);
  const { member, removed } = makeMember(['muted-id'], 'user-legacy');
  await removeMute(db, guild, member, null);
  assert.ok(removed.includes('muted-id'));
  // Missing snapshot falls back to deleting the whole overwrite.
  assert.equal(ow.get('muted-id'), undefined);
  assert.ok(ow.calls.some((c) => c.op === 'delete' && c.id === 'muted-id'));
  const count = (db.prepare('SELECT COUNT(*) AS n FROM muted_members').get() as { n: number }).n;
  assert.equal(count, 0);
});

// ---------------------------------------------------------------------------
// T87: startup reconciliation of muted_members (V12 Defect A)
// ---------------------------------------------------------------------------

test('reconcile: v6 database migrates and picks up 2 pre-muted members', async (t) => {
  const { db, cleanup } = makeTempDb();
  t.after(cleanup);
  // Simulate a pre-v7 database: schema version 6, no muted_members table.
  db.exec(
    'CREATE TABLE migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);' +
      'INSERT INTO migrations (version, applied_at) VALUES (6, 1);',
  );
  assert.equal(ensureSchema(db), 9);
  const cols = db.prepare('PRAGMA table_info(muted_members)').all() as { name: string }[];
  assert.ok(cols.some((c) => c.name === 'status'));
  // Two members already hold the Muted role but are not tracked yet.
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const guild = makeGuild({
    roles: [mutedRole],
    memberList: [
      { id: 'user-1', roleIds: ['muted-id'] },
      { id: 'user-2', roleIds: ['muted-id'] },
      { id: 'user-3', roleIds: [] },
    ],
  });
  const result = await reconcileGuildMutedMembers(db, guild);
  assert.equal(result.complete, true);
  assert.equal(result.added, 2);
  assert.equal(result.removed, 0);
  assert.equal(result.kept, 0);
  const rows = db
    .prepare("SELECT user_id, status FROM muted_members WHERE guild_id = 'guild1' ORDER BY user_id")
    .all() as { user_id: string; status: string | null }[];
  assert.deepEqual(rows, [
    { user_id: 'user-1', status: 'active' },
    { user_id: 'user-2', status: 'active' },
  ]);
});

test('reconcile: restart sync adds new holders, removes stale rows, keeps rollback_failed', async (t) => {
  const { db, cleanup } = makeTempDb();
  t.after(cleanup);
  ensureSchema(db);
  const insert = db.prepare(
    "INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('guild1', ?, ?, ?)",
  );
  insert.run('user-kept', 1, 'active'); // still holds the role -> kept, muted_at preserved
  insert.run('user-stale', 2, 'active'); // no longer holds the role -> removed
  insert.run('user-stuck', 3, 'rollback_failed'); // role gone but stuck -> kept for review
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const guild = makeGuild({
    roles: [mutedRole],
    memberList: [
      { id: 'user-kept', roleIds: ['muted-id'] },
      { id: 'user-new', roleIds: ['muted-id'] },
      { id: 'user-plain', roleIds: [] },
    ],
  });
  const result = await reconcileGuildMutedMembers(db, guild);
  assert.equal(result.complete, true);
  assert.equal(result.added, 1);
  assert.equal(result.removed, 1);
  assert.equal(result.kept, 2);
  assert.ok(result.warnings.some((w) => w.includes('user-stuck')));
  const rows = db
    .prepare("SELECT user_id, muted_at, status FROM muted_members WHERE guild_id = 'guild1' ORDER BY user_id")
    .all() as { user_id: string; muted_at: number; status: string | null }[];
  assert.deepEqual(
    rows.map((r) => [r.user_id, r.status]),
    [
      ['user-kept', 'active'],
      ['user-new', 'active'],
      ['user-stuck', 'rollback_failed'],
    ],
  );
  // muted_at of the still-muted row is preserved; the new row gets a fresh timestamp.
  const keptRow = rows.find((r) => r.user_id === 'user-kept');
  const newRow = rows.find((r) => r.user_id === 'user-new');
  assert.equal(keptRow?.muted_at, 1);
  assert.ok(newRow && newRow.muted_at > 0);
});

test('reconcile: member-list fetch failure leaves the table untouched', async (t) => {
  const { db, cleanup } = makeTempDb();
  t.after(cleanup);
  ensureSchema(db);
  db.prepare(
    "INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('guild1', 'user-1', 1, 'active')",
  ).run();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const guild = makeGuild({
    roles: [mutedRole],
    fetchError: new Error('Cannot fetch members (503)'),
  });
  const result = await reconcileGuildMutedMembers(db, guild);
  assert.equal(result.complete, false);
  assert.equal(result.added, 0);
  assert.equal(result.removed, 0);
  assert.ok(result.warnings.some((w) => w.includes('Cannot fetch members (503)')));
  const rows = db
    .prepare("SELECT user_id, muted_at, status FROM muted_members WHERE guild_id = 'guild1'")
    .all() as { user_id: string; muted_at: number; status: string | null }[];
  assert.deepEqual(rows, [{ user_id: 'user-1', muted_at: 1, status: 'active' }]);
});

// ── reconcile: interrupted restore retry (V14 defect D, T99) ──

const MUTE_DENY_ALL = Object.values(MUTE_BITS).reduce((acc, bit) => acc | bit, 0n);

test('reconcile: V14 defect D - interrupted restores (restoring/restore_failed) are retried via cleanup, not deleted blindly', async () => {
  const db = makeTestDb();
  const insert = db.prepare(
    "INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('guild1', ?, ?, ?)",
  );
  insert.run('user-a', 1, 'restoring');
  insert.run('user-b', 2, 'restore_failed');
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow1 = makeOverwritesMock('muted-id');
  const ow2 = makeOverwritesMock('muted-id');
  // Both channels still carry the deny bits: the interrupted restore never finished.
  ow1.set('muted-id', 0n, MUTE_DENY_ALL);
  ow2.set('muted-id', 0n, MUTE_DENY_ALL);
  const ch1 = makeChannel(ChannelType.GuildText, ow1, 'ch-1');
  const ch2 = makeChannel(ChannelType.GuildText, ow2, 'ch-2');
  insertSnapshot(db, 'guild1', ch1.id, '0', '0');
  insertSnapshot(db, 'guild1', ch2.id, '0', '0');
  // Neither user holds the Muted role anymore.
  const guild = makeGuild({
    roles: [mutedRole],
    channels: [ch1, ch2],
    memberList: [
      { id: 'user-a', roleIds: [] },
      { id: 'user-b', roleIds: [] },
    ],
  });
  const result = await reconcileGuildMutedMembers(db, guild);
  assert.equal(result.complete, true);
  assert.equal(result.added, 0);
  assert.equal(result.removed, 2);
  assert.equal(result.kept, 0);
  // V15 Defect D: the snapshots survive on live channels and no tracked
  // member depends on them anymore, so they are flagged as ambiguous.
  assert.equal(result.warnings.length, 1);
  assert.ok(result.warnings[0].includes('ambiguous'));
  // Both rows are gone because the restore actually succeeded: the first
  // cleanup saw the other tracked member and dropped its row without a
  // Discord mutation, the last one restored the shared overwrites once.
  const rows = db
    .prepare("SELECT user_id FROM muted_members WHERE guild_id = 'guild1'")
    .all() as { user_id: string }[];
  assert.deepEqual(rows, []);
  assert.equal(ow1.get('muted-id'), undefined);
  assert.equal(ow2.get('muted-id'), undefined);
  // Snapshots survive (the channels still exist) for future retries.
  assert.deepEqual(getSnapshot(db, 'guild1', ch1.id), { allow: '0', deny: '0' });
  assert.deepEqual(getSnapshot(db, 'guild1', ch2.id), { allow: '0', deny: '0' });
});

test('reconcile: V14 defect D - failed restore retry keeps the row as restore_failed and warns', async () => {
  const db = makeTestDb();
  db.prepare(
    "INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('guild1', 'user-x', 1, 'restore_failed')",
  ).run();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  ow.set('muted-id', 0n, MUTE_DENY_ALL);
  const ch = makeChannel(ChannelType.GuildText, ow, 'ch-x');
  insertSnapshot(db, 'guild1', ch.id, '0', '0');
  // The retry's overwrite restore fails, e.g. Missing Permissions.
  ow.delete = async () => {
    throw new Error('Missing Permissions');
  };
  const guild = makeGuild({
    roles: [mutedRole],
    channels: [ch],
    memberList: [{ id: 'user-x', roleIds: [] }],
  });
  const result = await reconcileGuildMutedMembers(db, guild);
  assert.equal(result.complete, true);
  assert.equal(result.removed, 0);
  assert.equal(result.kept, 1);
  assert.ok(
    result.warnings.some((w) => w.includes('user-x') && w.includes('Missing Permissions')),
  );
  // The row is kept as restore_failed, never silently deleted.
  const row = db
    .prepare("SELECT status FROM muted_members WHERE guild_id = 'guild1' AND user_id = 'user-x'")
    .get() as { status: string } | undefined;
  assert.equal(row?.status, 'restore_failed');
  // The original snapshot is untouched so a later retry can redo the restore.
  assert.deepEqual(getSnapshot(db, 'guild1', ch.id), { allow: '0', deny: '0' });
  // The stale deny bits are still in place: state unchanged, not half-restored.
  const entry = ow.get('muted-id');
  assert.ok(entry);
  assert.equal(entry.deny & PermissionFlagsBits.SendMessages, PermissionFlagsBits.SendMessages);
});

test('reconcile: V14 defect D - crash mid-restore leaves a restoring row the restart retry completes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mute-restore-crash-'));
  const dbPath = join(dir, 'test.db');
  let db = new Database(dbPath);
  try {
    ensureSchema(db);
    const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
    const ow = makeOverwritesMock('muted-id');
    const ch = makeChannel(ChannelType.GuildText, ow, 'ch-crash');

    // Phase 1: the mute succeeds, then the process dies mid-restore: the
    // 'restoring' intent is persisted but the overwrite is never restored.
    const guild = makeGuild({ roles: [mutedRole], channels: [ch] });
    const member = makeMember([], 'user-x');
    await applyMute(db, guild, member.member, 'spam');
    db.prepare(
      "UPDATE muted_members SET status = 'restoring' WHERE guild_id = 'guild1' AND user_id = 'user-x'",
    ).run();

    // Phase 2 (restart): same file DB, fresh mocks; the member left (no role)
    // and the channel still carries the deny bits.
    db.close();
    db = new Database(dbPath);
    const afterRestart = makeGuild({
      roles: [mutedRole],
      channels: [ch],
      memberList: [{ id: 'user-x', roleIds: [] }],
    });
    const result = await reconcileGuildMutedMembers(db, afterRestart);
    assert.equal(result.complete, true);
    assert.equal(result.removed, 1);
    assert.equal(result.kept, 0);
    // V15 Defect D: the snapshot survives on a live channel with no tracked
    // member left, so it is flagged as ambiguous for manual review.
    assert.equal(result.warnings.length, 1);
    assert.ok(result.warnings[0].includes('ambiguous'));
    const rows = db
      .prepare("SELECT user_id FROM muted_members WHERE guild_id = 'guild1'")
      .all() as { user_id: string }[];
    assert.deepEqual(rows, []);
    assert.equal(ow.get('muted-id'), undefined);
    // The snapshot row survives: the channel still exists.
    assert.deepEqual(getSnapshot(db, 'guild1', ch.id), { allow: '0', deny: '0' });
  } finally {
    if (db.open) db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── reconcile: interrupted mute completion (V15 defect C, T105) ──

/** Asserts every mute deny bit is set on a raw overwrite entry. */
function assertFullMuteDeny(entry: { allow: bigint; deny: bigint } | undefined, context: string): void {
  assert.ok(entry, `${context}: expected an overwrite entry`);
  for (const [name, bit] of Object.entries(MUTE_BITS)) {
    assert.equal(entry.deny & bit, bit, `${context}: deny bit ${name} missing`);
  }
}

test('reconcile: V15 defect C - interrupted mute completed when crash happened before role.add', async () => {
  const db = makeTestDb();
  db.prepare(
    "INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('guild1', 'user-crash', 100, 'mutating')",
  ).run();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow1 = makeOverwritesMock('muted-id');
  const ow2 = makeOverwritesMock('muted-id');
  const ch1 = makeChannel(ChannelType.GuildText, ow1, 'ch-1');
  const ch2 = makeChannel(ChannelType.GuildText, ow2, 'ch-2');
  // The interrupted run snapshotted the pre-mute state, then died before role.add.
  insertSnapshot(db, 'guild1', ch1.id, '0', '0');
  insertSnapshot(db, 'guild1', ch2.id, '0', '0');
  // The member does NOT hold the Muted role: the crash happened before role.add.
  const member = makeMember([], 'user-crash');
  const guild = makeGuild({
    roles: [mutedRole],
    channels: [ch1, ch2],
    memberList: [{ id: 'user-crash', roleIds: [] }],
  });
  (guild as unknown as { members: { cache: Map<string, GuildMember> } }).members.cache = new Map([
    ['user-crash', member.member],
  ]);

  const result = await reconcileGuildMutedMembers(db, guild);
  assert.equal(result.complete, true);
  assert.equal(result.kept, 1);
  assert.deepEqual(result.warnings, []);
  // Role re-added (observable state, not call count).
  assert.equal(member.member.roles.cache.has('muted-id'), true);
  // All mute deny bits applied on both channels.
  assertFullMuteDeny(ow1.get('muted-id'), 'ch-1');
  assertFullMuteDeny(ow2.get('muted-id'), 'ch-2');
  // Row flipped to active only after full verification; muted_at preserved.
  const row = db
    .prepare(
      "SELECT muted_at, status FROM muted_members WHERE guild_id = 'guild1' AND user_id = 'user-crash'",
    )
    .get() as { muted_at: number; status: string } | undefined;
  assert.deepEqual(row, { muted_at: 100, status: 'active' });
  // Snapshots preserved (the channels still exist).
  assert.deepEqual(getSnapshot(db, 'guild1', ch1.id), { allow: '0', deny: '0' });
  assert.deepEqual(getSnapshot(db, 'guild1', ch2.id), { allow: '0', deny: '0' });
});

test('reconcile: V15 defect C - interrupted mute completed when crash happened after role.add but before any overwrite', async () => {
  const db = makeTestDb();
  db.prepare(
    "INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('guild1', 'user-crash', 150, 'mutating')",
  ).run();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow1 = makeOverwritesMock('muted-id');
  const ow2 = makeOverwritesMock('muted-id');
  const ch1 = makeChannel(ChannelType.GuildText, ow1, 'ch-1');
  const ch2 = makeChannel(ChannelType.GuildText, ow2, 'ch-2');
  // The member still holds the Muted role; no channel overwrite was applied yet.
  const member = makeMember(['muted-id'], 'user-crash');
  const guild = makeGuild({
    roles: [mutedRole],
    channels: [ch1, ch2],
    memberList: [{ id: 'user-crash', roleIds: ['muted-id'] }],
  });
  (guild as unknown as { members: { cache: Map<string, GuildMember> } }).members.cache = new Map([
    ['user-crash', member.member],
  ]);

  const result = await reconcileGuildMutedMembers(db, guild);
  assert.equal(result.complete, true);
  assert.equal(result.kept, 1);
  assert.deepEqual(result.warnings, []);
  // Role kept, not re-added nor removed.
  assert.equal(member.member.roles.cache.has('muted-id'), true);
  assert.deepEqual(member.removed, []);
  // Both channels got the full deny set from scratch.
  assertFullMuteDeny(ow1.get('muted-id'), 'ch-1');
  assertFullMuteDeny(ow2.get('muted-id'), 'ch-2');
  const row = db
    .prepare(
      "SELECT muted_at, status FROM muted_members WHERE guild_id = 'guild1' AND user_id = 'user-crash'",
    )
    .get() as { muted_at: number; status: string } | undefined;
  assert.deepEqual(row, { muted_at: 150, status: 'active' });
});

test('reconcile: V15 defect C - partial overwrites completed, already-applied channel skipped idempotently', async () => {
  const db = makeTestDb();
  db.prepare(
    "INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('guild1', 'user-crash', 175, 'mutating')",
  ).run();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const owFull = makeOverwritesMock('muted-id');
  const owPartial = makeOverwritesMock('muted-id');
  const owEmpty = makeOverwritesMock('muted-id');
  const chFull = makeChannel(ChannelType.GuildText, owFull, 'ch-full');
  const chPartial = makeChannel(ChannelType.GuildText, owPartial, 'ch-partial');
  const chEmpty = makeChannel(ChannelType.GuildText, owEmpty, 'ch-empty');
  // ch-full: fully applied before the crash; ch-partial: only one deny bit;
  // ch-empty: nothing applied yet.
  owFull.set('muted-id', 0n, MUTE_DENY_ALL);
  owPartial.set('muted-id', 0n, MUTE_BITS.SendMessages);
  const member = makeMember(['muted-id'], 'user-crash');
  const guild = makeGuild({
    roles: [mutedRole],
    channels: [chFull, chPartial, chEmpty],
    memberList: [{ id: 'user-crash', roleIds: ['muted-id'] }],
  });
  (guild as unknown as { members: { cache: Map<string, GuildMember> } }).members.cache = new Map([
    ['user-crash', member.member],
  ]);

  const result = await reconcileGuildMutedMembers(db, guild);
  assert.equal(result.complete, true);
  assert.equal(result.kept, 1);
  assert.deepEqual(result.warnings, []);
  // All three channels end fully denied.
  assertFullMuteDeny(owFull.get('muted-id'), 'ch-full');
  assertFullMuteDeny(owPartial.get('muted-id'), 'ch-partial');
  assertFullMuteDeny(owEmpty.get('muted-id'), 'ch-empty');
  // Idempotency: the already-complete channel was verified and skipped, never
  // rewritten (no create/edit call on ch-full).
  assert.deepEqual(
    owFull.calls.filter((c) => c.op === 'create' || c.op === 'edit'),
    [],
  );
  const row = db
    .prepare(
      "SELECT muted_at, status FROM muted_members WHERE guild_id = 'guild1' AND user_id = 'user-crash'",
    )
    .get() as { muted_at: number; status: string } | undefined;
  assert.deepEqual(row, { muted_at: 175, status: 'active' });
});

test('reconcile: V15 defect C - restart with file DB completes a mixed multi-channel interrupted mute', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mute-complete-crash-'));
  const dbPath = join(dir, 'test.db');
  let db = new Database(dbPath);
  try {
    ensureSchema(db);
    const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
    const ow1 = makeOverwritesMock('muted-id');
    const ow2 = makeOverwritesMock('muted-id');
    const ch1 = makeChannel(ChannelType.GuildText, ow1, 'ch-mixed-1');
    const ch2 = makeChannel(ChannelType.GuildText, ow2, 'ch-mixed-2');

    // Phase 1: the mute runs and applies ch-1, then the process dies before
    // ch-2. Simulated crash state: role still held, ch-1 applied, ch-2 not.
    const guild = makeGuild({ roles: [mutedRole], channels: [ch1, ch2] });
    const member = makeMember([], 'user-crash');
    await applyMute(db, guild, member.member, 'spam');
    await ow2.delete('muted-id');
    db.prepare(
      "UPDATE muted_members SET status = 'mutating' WHERE guild_id = 'guild1' AND user_id = 'user-crash'",
    ).run();

    // Phase 2 (restart): same file DB, fresh mocks; Discord state persists.
    db.close();
    db = new Database(dbPath);
    const afterRestart = makeGuild({
      roles: [mutedRole],
      channels: [ch1, ch2],
      memberList: [{ id: 'user-crash', roleIds: ['muted-id'] }],
    });
    const restartMember = makeMember(['muted-id'], 'user-crash');
    (afterRestart as unknown as { members: { cache: Map<string, GuildMember> } }).members.cache =
      new Map([['user-crash', restartMember.member]]);
    const result = await reconcileGuildMutedMembers(db, afterRestart);
    assert.equal(result.complete, true);
    assert.equal(result.kept, 1);
    assert.deepEqual(result.warnings, []);
    // ch-1 (already applied before the crash) keeps its full deny set.
    assertFullMuteDeny(ow1.get('muted-id'), 'ch-mixed-1');
    // ch-2 (crash before its overwrite) got completed.
    assertFullMuteDeny(ow2.get('muted-id'), 'ch-mixed-2');
    // Role still held (added before the crash, not re-added).
    assert.equal(restartMember.member.roles.cache.has('muted-id'), true);
    assert.deepEqual(restartMember.removed, []);
    const row = db
      .prepare(
        "SELECT muted_at, status FROM muted_members WHERE guild_id = 'guild1' AND user_id = 'user-crash'",
      )
      .get() as { muted_at: number; status: string } | undefined;
    assert.ok(row);
    assert.equal(row.status, 'active');
    // Snapshots preserved from phase 1.
    assert.deepEqual(getSnapshot(db, 'guild1', ch1.id), { allow: '0', deny: '0' });
    assert.deepEqual(getSnapshot(db, 'guild1', ch2.id), { allow: '0', deny: '0' });
  } finally {
    if (db.open) db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('reconcile: V15 defect C - Discord failure during completion keeps the row mutating and warns', async () => {
  const db = makeTestDb();
  db.prepare(
    "INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('guild1', 'user-crash', 200, 'mutating')",
  ).run();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow1 = makeOverwritesMock('muted-id');
  const ow2 = makeOverwritesMock('muted-id');
  const ch1 = makeChannel(ChannelType.GuildText, ow1, 'ch-1');
  const ch2 = makeChannel(ChannelType.GuildText, ow2, 'ch-2');
  insertSnapshot(db, 'guild1', ch1.id, '0', '0');
  insertSnapshot(db, 'guild1', ch2.id, '0', '0');
  const member = makeMember(['muted-id'], 'user-crash');
  const guild = makeGuild({
    roles: [mutedRole],
    channels: [ch1, ch2],
    memberList: [{ id: 'user-crash', roleIds: ['muted-id'] }],
  });
  (guild as unknown as { members: { cache: Map<string, GuildMember> } }).members.cache = new Map([
    ['user-crash', member.member],
  ]);
  // ch-2's overwrite creation fails, e.g. Missing Permissions.
  ow2.create = async () => {
    throw new Error('Missing Permissions');
  };

  const result = await reconcileGuildMutedMembers(db, guild);
  assert.equal(result.complete, true);
  assert.equal(result.kept, 1);
  assert.ok(
    result.warnings.some((w) => w.includes('user-crash') && w.includes('Missing Permissions')),
  );
  // ch-1 (processed first) was applied before the failure.
  assertFullMuteDeny(ow1.get('muted-id'), 'ch-1');
  // ch-2 has no entry: the failed create left no half-state.
  assert.equal(ow2.get('muted-id'), undefined);
  // Row stays 'mutating' for retry on next startup, muted_at preserved.
  const row = db
    .prepare(
      "SELECT muted_at, status FROM muted_members WHERE guild_id = 'guild1' AND user_id = 'user-crash'",
    )
    .get() as { muted_at: number; status: string } | undefined;
  assert.deepEqual(row, { muted_at: 200, status: 'mutating' });
});

test('reconcile: V15 defect C - a second restart completes the mute after a failed first attempt', async () => {
  const db = makeTestDb();
  db.prepare(
    "INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('guild1', 'user-crash', 200, 'mutating')",
  ).run();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow1 = makeOverwritesMock('muted-id');
  const ow2 = makeOverwritesMock('muted-id');
  const ch1 = makeChannel(ChannelType.GuildText, ow1, 'ch-1');
  const ch2 = makeChannel(ChannelType.GuildText, ow2, 'ch-2');
  insertSnapshot(db, 'guild1', ch1.id, '0', '0');
  insertSnapshot(db, 'guild1', ch2.id, '0', '0');
  const member = makeMember(['muted-id'], 'user-crash');
  const guild = makeGuild({
    roles: [mutedRole],
    channels: [ch1, ch2],
    memberList: [{ id: 'user-crash', roleIds: ['muted-id'] }],
  });
  (guild as unknown as { members: { cache: Map<string, GuildMember> } }).members.cache = new Map([
    ['user-crash', member.member],
  ]);
  // First attempt: ch-2's create fails.
  const workingCreate = ow2.create;
  ow2.create = async () => {
    throw new Error('Missing Permissions');
  };

  const first = await reconcileGuildMutedMembers(db, guild);
  assert.equal(first.complete, true);
  assert.equal(first.kept, 1);
  assert.ok(first.warnings.some((w) => w.includes('user-crash')));
  const rowAfterFirst = db
    .prepare(
      "SELECT status FROM muted_members WHERE guild_id = 'guild1' AND user_id = 'user-crash'",
    )
    .get() as { status: string } | undefined;
  assert.equal(rowAfterFirst?.status, 'mutating');

  // Second restart: the failing create works again; completion must finish
  // without breaking what the failed attempt already applied.
  ow2.create = workingCreate;
  const second = await reconcileGuildMutedMembers(db, guild);
  assert.equal(second.complete, true);
  assert.equal(second.kept, 1);
  assert.deepEqual(second.warnings, []);
  // ch-1 survived the failed attempt untouched, ch-2 now fully applied.
  assertFullMuteDeny(ow1.get('muted-id'), 'ch-1');
  assertFullMuteDeny(ow2.get('muted-id'), 'ch-2');
  // Role still held throughout.
  assert.equal(member.member.roles.cache.has('muted-id'), true);
  assert.deepEqual(member.removed, []);
  const rowAfterSecond = db
    .prepare(
      "SELECT muted_at, status FROM muted_members WHERE guild_id = 'guild1' AND user_id = 'user-crash'",
    )
    .get() as { muted_at: number; status: string } | undefined;
  assert.deepEqual(rowAfterSecond, { muted_at: 200, status: 'active' });
});

test('reconcile: V15 defect C - completing an interrupted mute does not disturb another active mute', async () => {
  const db = makeTestDb();
  db.prepare(
    "INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('guild1', 'user-crash', 100, 'mutating')",
  ).run();
  db.prepare(
    "INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('guild1', 'user-ok', 50, 'active')",
  ).run();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const owCrash = makeOverwritesMock('muted-id');
  const owOk = makeOverwritesMock('muted-id');
  const chCrash = makeChannel(ChannelType.GuildText, owCrash, 'ch-crash');
  const chOk = makeChannel(ChannelType.GuildText, owOk, 'ch-ok');
  insertSnapshot(db, 'guild1', chCrash.id, '0', '0');
  insertSnapshot(db, 'guild1', chOk.id, '0', '0');
  // user-ok's overwrites were applied by a successful earlier mute.
  owOk.set('muted-id', 0n, MUTE_DENY_ALL);
  // user-crash: no role, no overwrites (crash before role.add).
  const crashMember = makeMember([], 'user-crash');
  const okMember = makeMember(['muted-id'], 'user-ok');
  const guild = makeGuild({
    roles: [mutedRole],
    channels: [chCrash, chOk],
    memberList: [
      { id: 'user-crash', roleIds: [] },
      { id: 'user-ok', roleIds: ['muted-id'] },
    ],
  });
  (guild as unknown as { members: { cache: Map<string, GuildMember> } }).members.cache = new Map([
    ['user-crash', crashMember.member],
    ['user-ok', okMember.member],
  ]);

  const result = await reconcileGuildMutedMembers(db, guild);
  assert.equal(result.complete, true);
  assert.equal(result.kept, 2);
  assert.deepEqual(result.warnings, []);
  // user-crash's mute completed.
  assert.equal(crashMember.member.roles.cache.has('muted-id'), true);
  assertFullMuteDeny(owCrash.get('muted-id'), 'ch-crash');
  // user-ok untouched: role still held, overwrite bitfield unchanged, row kept.
  assert.equal(okMember.member.roles.cache.has('muted-id'), true);
  assert.deepEqual(okMember.removed, []);
  assertFullMuteDeny(owOk.get('muted-id'), 'ch-ok');
  const rows = db
    .prepare(
      "SELECT user_id, muted_at, status FROM muted_members WHERE guild_id = 'guild1' ORDER BY user_id",
    )
    .all() as { user_id: string; muted_at: number; status: string | null }[];
  assert.deepEqual(rows, [
    { user_id: 'user-crash', muted_at: 100, status: 'active' },
    { user_id: 'user-ok', muted_at: 50, status: 'active' },
  ]);
});

// ── reconcile: orphan snapshot detection (V15 defect D, T108) ──

test('reconcile: V15 defect D - truly orphaned snapshot (channel gone from the guild) is deleted', async () => {
  const db = makeTestDb();
  db.prepare(
    "INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('guild1', 'user-active', 10, 'active')",
  ).run();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const chLive = makeChannel(ChannelType.GuildText, ow, 'ch-live');
  // Snapshot of a channel that no longer exists in the guild at all.
  insertSnapshot(db, 'guild1', 'ch-gone', '0', '0');
  const guild = makeGuild({
    roles: [mutedRole],
    channels: [chLive],
    memberList: [{ id: 'user-active', roleIds: ['muted-id'] }],
  });

  const result = await reconcileGuildMutedMembers(db, guild);
  assert.equal(result.complete, true);
  assert.equal(result.kept, 1);
  assert.equal(result.snapshotsCleaned, 1);
  assert.deepEqual(result.warnings, []);
  // The orphan row is gone; the live channel was never snapshotted.
  assert.equal(getSnapshot(db, 'guild1', 'ch-gone'), undefined);
});

test('reconcile: V15 defect D - snapshot needed by a tracked active member is kept', async () => {
  const db = makeTestDb();
  db.prepare(
    "INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('guild1', 'user-active', 10, 'active')",
  ).run();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  ow.set('muted-id', 0n, MUTE_DENY_ALL);
  const ch = makeChannel(ChannelType.GuildText, ow, 'ch-live');
  insertSnapshot(db, 'guild1', ch.id, '0', '0');
  const guild = makeGuild({
    roles: [mutedRole],
    channels: [ch],
    memberList: [{ id: 'user-active', roleIds: ['muted-id'] }],
  });

  const result = await reconcileGuildMutedMembers(db, guild);
  assert.equal(result.complete, true);
  assert.equal(result.kept, 1);
  assert.equal(result.snapshotsCleaned, 0);
  // No ambiguous warning: a tracked member depends on the snapshot.
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(getSnapshot(db, 'guild1', ch.id), { allow: '0', deny: '0' });
});

test('reconcile: V15 defect D - snapshot of an interrupted restore (failed retry) is kept', async () => {
  const db = makeTestDb();
  db.prepare(
    "INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('guild1', 'user-x', 1, 'restoring')",
  ).run();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  ow.set('muted-id', 0n, MUTE_DENY_ALL);
  const ch = makeChannel(ChannelType.GuildText, ow, 'ch-x');
  insertSnapshot(db, 'guild1', ch.id, '0', '0');
  // The restore retry fails, so the row and its snapshot must survive.
  ow.delete = async () => {
    throw new Error('Missing Permissions');
  };
  const guild = makeGuild({
    roles: [mutedRole],
    channels: [ch],
    memberList: [{ id: 'user-x', roleIds: [] }],
  });

  const result = await reconcileGuildMutedMembers(db, guild);
  assert.equal(result.complete, true);
  assert.equal(result.snapshotsCleaned, 0);
  // Only the retry-failure warning; never an ambiguous-snapshot warning.
  assert.ok(result.warnings.some((w) => w.includes('user-x') && w.includes('Missing Permissions')));
  assert.ok(!result.warnings.some((w) => w.includes('ambiguous')));
  // Snapshot preserved for the next retry, row kept as restore_failed.
  assert.deepEqual(getSnapshot(db, 'guild1', ch.id), { allow: '0', deny: '0' });
  const row = db
    .prepare("SELECT status FROM muted_members WHERE guild_id = 'guild1' AND user_id = 'user-x'")
    .get() as { status: string } | undefined;
  assert.equal(row?.status, 'restore_failed');
});

test('reconcile: V15 defect D - ambiguous snapshot (live channel, no dependent member) is kept with a warning', async () => {
  const db = makeTestDb();
  // No tracked member at all: the snapshot's purpose is unknown.
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const ch = makeChannel(ChannelType.GuildText, ow, 'ch-live');
  insertSnapshot(db, 'guild1', ch.id, '0', '0');
  const guild = makeGuild({ roles: [mutedRole], channels: [ch], memberList: [] });

  const result = await reconcileGuildMutedMembers(db, guild);
  assert.equal(result.complete, true);
  // Kept for safety, never deleted just because the tracking row is absent.
  assert.equal(result.snapshotsCleaned, 0);
  assert.ok(
    result.warnings.some(
      (w) => w.includes('ambiguous') && w.includes('manual review'),
    ),
  );
  assert.deepEqual(getSnapshot(db, 'guild1', ch.id), { allow: '0', deny: '0' });
});

test('reconcile: V15 defect D - orphan snapshot cleanup is idempotent across restarts', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const chLive = makeChannel(ChannelType.GuildText, ow, 'ch-live');
  insertSnapshot(db, 'guild1', 'ch-gone', '0', '0');
  insertSnapshot(db, 'guild1', chLive.id, '0', '0');
  const guild = makeGuild({ roles: [mutedRole], channels: [chLive], memberList: [] });

  const first = await reconcileGuildMutedMembers(db, guild);
  assert.equal(first.snapshotsCleaned, 1);
  const snapshotsAfterFirst = [
    getSnapshot(db, 'guild1', 'ch-gone'),
    getSnapshot(db, 'guild1', chLive.id),
  ];
  assert.equal(snapshotsAfterFirst[0], undefined);

  const second = await reconcileGuildMutedMembers(db, guild);
  assert.equal(second.complete, true);
  // Nothing left to delete: the pass is idempotent.
  assert.equal(second.snapshotsCleaned, 0);
  const snapshotsAfterSecond = [
    getSnapshot(db, 'guild1', 'ch-gone'),
    getSnapshot(db, 'guild1', chLive.id),
  ];
  assert.deepEqual(snapshotsAfterSecond, snapshotsAfterFirst);
});

test('reconcile: V15 defect D - mixed categories: orphan deleted, necessary and ambiguous kept', async () => {
  const db = makeTestDb();
  db.prepare(
    "INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('guild1', 'user-active', 10, 'active')",
  ).run();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow1 = makeOverwritesMock('muted-id');
  const chNecessary = makeChannel(ChannelType.GuildText, ow1, 'ch-necessary');
  const chAmbiguous = makeChannel(ChannelType.GuildText, makeOverwritesMock('muted-id'), 'ch-ambiguous');
  insertSnapshot(db, 'guild1', 'ch-gone', '0', '0');
  insertSnapshot(db, 'guild1', chNecessary.id, '0', '0');
  insertSnapshot(db, 'guild1', chAmbiguous.id, '0', '0');
  const guild = makeGuild({
    roles: [mutedRole],
    channels: [chNecessary, chAmbiguous],
    memberList: [{ id: 'user-active', roleIds: ['muted-id'] }],
  });

  const result = await reconcileGuildMutedMembers(db, guild);
  assert.equal(result.complete, true);
  assert.equal(result.snapshotsCleaned, 1);
  // A tracked member depends on a snapshot, so no ambiguous warning fires.
  assert.deepEqual(result.warnings, []);
  // Orphan gone; both live-channel snapshots kept.
  assert.equal(getSnapshot(db, 'guild1', 'ch-gone'), undefined);
  assert.deepEqual(getSnapshot(db, 'guild1', chNecessary.id), { allow: '0', deny: '0' });
  assert.deepEqual(getSnapshot(db, 'guild1', chAmbiguous.id), { allow: '0', deny: '0' });
});

// ── cleanupMutedMemberOnLeave (T88, V12 defect B) ─────────────

test('cleanupMutedMemberOnLeave: member leaves while another is muted, entry deleted and later unmute restores', async () => {
  const db = makeTestDb();
  ensureSchema(db);
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const ch = makeChannel(ChannelType.GuildText, ow);
  const guild = makeGuild({ roles: [mutedRole], channels: [ch] });
  const alice = makeMember([], 'user-alice');
  const bob = makeMember([], 'user-bob');
  await applyMute(db, guild, alice.member, 'spam');
  await applyMute(db, guild, bob.member, 'spam');

  await cleanupMutedMemberOnLeave(db, guild, 'user-alice');

  // Alice's row is gone; Bob stays tracked.
  const rows = db
    .prepare("SELECT user_id FROM muted_members WHERE guild_id = 'guild1' ORDER BY user_id")
    .all() as { user_id: string }[];
  assert.deepEqual(rows, [{ user_id: 'user-bob' }]);
  // Bob is still muted: the deny bits must stay in place.
  const afterLeave = ow.get('muted-id');
  assert.ok(afterLeave);
  for (const bit of Object.values(MUTE_BITS)) {
    assert.equal(afterLeave.deny & bit, bit);
  }
  // Unmuting the last tracked member restores the pre-mute state.
  await removeMute(db, guild, bob.member, null);
  assert.ok(bob.removed.includes('muted-id'));
  assert.equal(ow.get('muted-id'), undefined);
  const remaining = db
    .prepare("SELECT COUNT(*) AS n FROM muted_members WHERE guild_id = 'guild1'")
    .get() as { n: number };
  assert.equal(remaining.n, 0);
});

test('cleanupMutedMemberOnLeave: multiple leaves in any order, overwrites only restored after the last one', async () => {
  const db = makeTestDb();
  ensureSchema(db);
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const ch = makeChannel(ChannelType.GuildText, ow);
  const guild = makeGuild({ roles: [mutedRole], channels: [ch] });
  const carol = makeMember([], 'user-carol');
  const dave = makeMember([], 'user-dave');
  const erin = makeMember([], 'user-erin');
  await applyMute(db, guild, carol.member, 'spam');
  await applyMute(db, guild, dave.member, 'spam');
  await applyMute(db, guild, erin.member, 'spam');

  // Carol leaves first: row deleted, overwrites stay for Dave and Erin.
  await cleanupMutedMemberOnLeave(db, guild, 'user-carol');
  assert.ok(ow.get('muted-id'));
  // Erin leaves next: Dave is still tracked, overwrites stay.
  await cleanupMutedMemberOnLeave(db, guild, 'user-erin');
  assert.ok(ow.get('muted-id'));
  // Dave is the last tracked member and leaves: overwrites are restored.
  await cleanupMutedMemberOnLeave(db, guild, 'user-dave');
  assert.equal(ow.get('muted-id'), undefined);
  const remaining = db
    .prepare("SELECT COUNT(*) AS n FROM muted_members WHERE guild_id = 'guild1'")
    .get() as { n: number };
  assert.equal(remaining.n, 0);
});

test('cleanupMutedMemberOnLeave: untracked member leave is a no-op', async () => {
  const db = makeTestDb();
  ensureSchema(db);
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const ch = makeChannel(ChannelType.GuildText, ow);
  const guild = makeGuild({ roles: [mutedRole], channels: [ch] });
  const { member } = makeMember([], 'user-tracked');
  await applyMute(db, guild, member, 'spam');
  ow.calls.length = 0;

  await cleanupMutedMemberOnLeave(db, guild, 'user-stranger');

  assert.deepEqual(ow.calls, []);
  const rows = db
    .prepare("SELECT user_id FROM muted_members WHERE guild_id = 'guild1'")
    .all() as { user_id: string }[];
  assert.deepEqual(rows, [{ user_id: 'user-tracked' }]);
  assert.notEqual(getSnapshot(db, 'guild1', ch.id), undefined);
});

test('cleanupMutedMemberOnLeave: scoped to one guild, rows of other guilds untouched', async () => {
  const db = makeTestDb();
  ensureSchema(db);
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const ch = makeChannel(ChannelType.GuildText, ow);
  const guild1 = makeGuild({ roles: [mutedRole], channels: [ch] });
  db.prepare(
    "INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('guild1', 'user-x', 1, 'active')",
  ).run();
  db.prepare(
    "INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('guild2', 'user-x', 2, 'active')",
  ).run();
  insertSnapshot(db, 'guild1', ch.id, '0', '0');
  await ow.create('muted-id', { SendMessages: false });

  await cleanupMutedMemberOnLeave(db, guild1, 'user-x');

  // guild1 row deleted and its overwrite restored (restored state is empty);
  // the same user tracked in guild2 is unaffected.
  assert.equal(ow.get('muted-id'), undefined);
  const g1 = db
    .prepare("SELECT COUNT(*) AS n FROM muted_members WHERE guild_id = 'guild1'")
    .get() as { n: number };
  const g2 = db
    .prepare("SELECT COUNT(*) AS n FROM muted_members WHERE guild_id = 'guild2'")
    .get() as { n: number };
  assert.equal(g1.n, 0);
  assert.equal(g2.n, 1);
});

test('cleanupMutedMemberOnLeave: guild without Muted role only deletes the row', async () => {
  const db = makeTestDb();
  ensureSchema(db);
  const guild = makeGuild({ roles: [] });
  db.prepare(
    "INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('guild1', 'user-x', 1, 'active')",
  ).run();

  await cleanupMutedMemberOnLeave(db, guild, 'user-x');

  const n = (
    db.prepare("SELECT COUNT(*) AS n FROM muted_members WHERE guild_id = 'guild1'").get() as {
      n: number;
    }
  ).n;
  assert.equal(n, 0);
});

test('cleanupMutedMemberOnLeave: leaving while another member is rollback_failed keeps overwrites in place', async () => {
  const db = makeTestDb();
  ensureSchema(db);
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const ch = makeChannel(ChannelType.GuildText, ow);
  const guild = makeGuild({ roles: [mutedRole], channels: [ch] });
  db.prepare(
    "INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('guild1', 'user-active', 1, 'active')",
  ).run();
  db.prepare(
    "INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('guild1', 'user-stuck', 2, 'rollback_failed')",
  ).run();
  await ow.create('muted-id', { SendMessages: false });

  await cleanupMutedMemberOnLeave(db, guild, 'user-stuck');

  // The stuck row is deleted, but the still-muted active member keeps the
  // overwrite untouched.
  const rows = db
    .prepare("SELECT user_id FROM muted_members WHERE guild_id = 'guild1' ORDER BY user_id")
    .all() as { user_id: string }[];
  assert.deepEqual(rows, [{ user_id: 'user-active' }]);
  const after = ow.get('muted-id');
  assert.ok(after);
  assert.equal(after.deny & PermissionFlagsBits.SendMessages, PermissionFlagsBits.SendMessages);
});

test('cleanupMutedMemberOnLeave: removes orphan snapshot rows when the last member leaves', async () => {
  const db = makeTestDb();
  ensureSchema(db);
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const ch = makeChannel(ChannelType.GuildText, ow);
  const guild = makeGuild({ roles: [mutedRole], channels: [ch] });
  insertSnapshot(db, 'guild1', 'ghost-channel', '0', '0');
  const { member } = makeMember([], 'user-last');
  await applyMute(db, guild, member, 'spam');

  await cleanupMutedMemberOnLeave(db, guild, 'user-last');

  assert.equal(ow.get('muted-id'), undefined);
  // Orphan snapshot (channel gone) is deleted; the live channel keeps its own.
  assert.equal(getSnapshot(db, 'guild1', 'ghost-channel'), undefined);
  assert.notEqual(getSnapshot(db, 'guild1', ch.id), undefined);
});

// V14 Defect B (T98): the leave cleanup must be persistent. The tracking row
// is only deleted after the overwrite restore fully succeeds; a failed restore
// keeps the row as 'restore_failed' (snapshots untouched) so a retry — after a
// restart or a reconciliation pass — can redo the restore.

test('cleanupMutedMemberOnLeave: restore failure keeps the row as restore_failed, retry completes the restore', async () => {
  const db = makeTestDb();
  ensureSchema(db);
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const ch = makeChannel(ChannelType.GuildText, ow, 'leave-ch');
  const guild = makeGuild({ roles: [mutedRole], channels: [ch] });
  const { member } = makeMember([], 'user-leaver');
  await applyMute(db, guild, member, 'spam');
  const snapshotBefore = getSnapshot(db, 'guild1', 'leave-ch');

  // A failing channel mock (same id) simulates a Discord outage mid-restore.
  const stuckCh = {
    id: 'leave-ch',
    name: 'leave-ch',
    type: ChannelType.GuildText,
    permissionOverwrites: {
      cache: {
        has: () => true,
        // The mute deny bits are still present, so the restore path reaches
        // the mutation that fails with 'boom'.
        get: () => ({
          allow: makeBitfield(0n),
          deny: makeBitfield(PermissionFlagsBits.SendMessages),
        }),
      },
      create: async () => {
        throw new Error('boom');
      },
      edit: async () => {
        throw new Error('boom');
      },
      delete: async () => {
        throw new Error('boom');
      },
    },
  };
  const stuckGuild = makeGuild({ roles: [mutedRole], channels: [stuckCh as never] });
  await assert.rejects(
    () => cleanupMutedMemberOnLeave(db, stuckGuild, 'user-leaver'),
    (err: Error) => err.message.includes('boom'),
  );
  // The row survives as 'restore_failed' and the snapshot is untouched, so a
  // retry can redo the restore from the original pre-mute state.
  const stuckRow = db
    .prepare('SELECT status FROM muted_members WHERE guild_id = ? AND user_id = ?')
    .get('guild1', 'user-leaver') as { status: string | null } | undefined;
  assert.ok(stuckRow);
  assert.equal(stuckRow.status, 'restore_failed');
  assert.deepEqual(getSnapshot(db, 'guild1', 'leave-ch'), snapshotBefore);

  // Retry on a working channel mock: the restore completes and the row is deleted.
  const ow2 = makeOverwritesMock('muted-id');
  ow2.set('muted-id', 0n, PermissionFlagsBits.SendMessages);
  const ch2 = makeChannel(ChannelType.GuildText, ow2, 'leave-ch');
  const retryGuild = makeGuild({ roles: [mutedRole], channels: [ch2] });
  await cleanupMutedMemberOnLeave(db, retryGuild, 'user-leaver');
  const remaining = (
    db.prepare("SELECT COUNT(*) AS n FROM muted_members WHERE guild_id = 'guild1'").get() as { n: number }
  ).n;
  assert.equal(remaining, 0);
  assert.equal(ow2.get('muted-id'), undefined);
});

test('cleanupMutedMemberOnLeave: overwrite restore that silently no-ops ends as restore_failed, snapshot preserved', async () => {
  const db = makeTestDb();
  ensureSchema(db);
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const ch = makeChannel(ChannelType.GuildText, ow, 'leave-silent');
  const guild = makeGuild({ roles: [mutedRole], channels: [ch] });
  const { member } = makeMember([], 'user-silent-leaver');
  await applyMute(db, guild, member, 'spam');
  const snapshotBefore = getSnapshot(db, 'guild1', 'leave-silent');

  // Same channel id, but every overwrite mutation resolves without throwing
  // while cache.get keeps reporting the mute deny bit: the restore "succeeds"
  // at the API level but never changes state. verifyRestoreComplete must
  // catch it, keep the row as 'restore_failed' and leave the snapshot intact.
  const silentCh = {
    id: 'leave-silent',
    name: 'leave-silent',
    type: ChannelType.GuildText,
    permissionOverwrites: {
      cache: {
        has: () => true,
        get: () => ({
          allow: makeBitfield(0n),
          deny: makeBitfield(PermissionFlagsBits.SendMessages),
        }),
      },
      create: async () => {},
      edit: async () => {},
      delete: async () => {},
    },
  };
  const silentGuild = makeGuild({ roles: [mutedRole], channels: [silentCh as never] });
  await assert.rejects(
    () => cleanupMutedMemberOnLeave(db, silentGuild, 'user-silent-leaver'),
    /did not clear/,
  );
  const row = db
    .prepare('SELECT status FROM muted_members WHERE guild_id = ? AND user_id = ?')
    .get('guild1', 'user-silent-leaver') as { status: string | null } | undefined;
  assert.ok(row);
  assert.equal(row.status, 'restore_failed');
  assert.deepEqual(getSnapshot(db, 'guild1', 'leave-silent'), snapshotBefore);
});

test('cleanupMutedMemberOnLeave: the restoring intent is persisted before the first Discord mutation', async () => {
  const db = makeTestDb();
  ensureSchema(db);
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const ch = makeChannel(ChannelType.GuildText, ow, 'intent-ch');
  const guild = makeGuild({ roles: [mutedRole], channels: [ch] });
  const { member } = makeMember([], 'user-intent');
  await applyMute(db, guild, member, 'spam');

  let statusDuringMutation: string | null | undefined;
  const captureStatus = (): void => {
    statusDuringMutation = (
      db
        .prepare('SELECT status FROM muted_members WHERE guild_id = ? AND user_id = ?')
        .get('guild1', 'user-intent') as { status: string | null } | undefined
    )?.status;
  };
  const stuckCh = {
    id: 'intent-ch',
    name: 'intent-ch',
    type: ChannelType.GuildText,
    permissionOverwrites: {
      cache: {
        has: () => true,
        get: () => ({
          allow: makeBitfield(0n),
          deny: makeBitfield(PermissionFlagsBits.SendMessages),
        }),
      },
      create: async () => {
        captureStatus();
        throw new Error('boom');
      },
      edit: async () => {
        captureStatus();
        throw new Error('boom');
      },
      delete: async () => {
        captureStatus();
        throw new Error('boom');
      },
    },
  };
  const stuckGuild = makeGuild({ roles: [mutedRole], channels: [stuckCh as never] });
  await assert.rejects(() => cleanupMutedMemberOnLeave(db, stuckGuild, 'user-intent'));
  // The 'restoring' intent must already be persisted when the first Discord
  // mutation is attempted — that ordering is the defect-B fix.
  assert.equal(statusDuringMutation, 'restoring');
});

test('cleanupMutedMemberOnLeave: restore_failed survives a restart and the retry completes the restore', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mute-leave-restart-'));
  const dbPath = join(dir, 'test.db');
  const db = new Database(dbPath);
  try {
    ensureSchema(db);
    const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
    const ow = makeOverwritesMock('muted-id');
    const ch = makeChannel(ChannelType.GuildText, ow, 'restart-ch');
    const guild = makeGuild({ roles: [mutedRole], channels: [ch] });
    const { member } = makeMember([], 'user-restart');
    await applyMute(db, guild, member, 'spam');
    const snapshotBefore = getSnapshot(db, 'guild1', 'restart-ch');

    // First leave attempt fails mid-restore (Discord outage).
    const stuckCh = {
      id: 'restart-ch',
      name: 'restart-ch',
      type: ChannelType.GuildText,
      permissionOverwrites: {
        cache: {
          has: () => true,
          get: () => ({
            allow: makeBitfield(0n),
            deny: makeBitfield(PermissionFlagsBits.SendMessages),
          }),
        },
        create: async () => {
          throw new Error('boom');
        },
        edit: async () => {
          throw new Error('boom');
        },
        delete: async () => {
          throw new Error('boom');
        },
      },
    };
    const stuckGuild = makeGuild({ roles: [mutedRole], channels: [stuckCh as never] });
    await assert.rejects(
      () => cleanupMutedMemberOnLeave(db, stuckGuild, 'user-restart'),
      (err: Error) => err.message.includes('boom'),
    );
    const failedRow = db
      .prepare('SELECT status FROM muted_members WHERE guild_id = ? AND user_id = ?')
      .get('guild1', 'user-restart') as { status: string | null } | undefined;
    assert.equal(failedRow?.status, 'restore_failed');

    // Simulate a process restart: close the handle and reopen the same file.
    db.close();
    const db2 = new Database(dbPath);
    try {
      // The failed row survived the restart.
      const stuckRow2 = db2
        .prepare('SELECT status FROM muted_members WHERE guild_id = ? AND user_id = ?')
        .get('guild1', 'user-restart') as { status: string | null } | undefined;
      assert.equal(stuckRow2?.status, 'restore_failed');
      // Retry after the restart on a working channel mock.
      const ow2 = makeOverwritesMock('muted-id');
      ow2.set('muted-id', 0n, PermissionFlagsBits.SendMessages);
      const ch2 = makeChannel(ChannelType.GuildText, ow2, 'restart-ch');
      const retryGuild = makeGuild({ roles: [mutedRole], channels: [ch2] });
      await cleanupMutedMemberOnLeave(db2, retryGuild, 'user-restart');
      const remaining = (
        db2.prepare("SELECT COUNT(*) AS n FROM muted_members WHERE guild_id = 'guild1'").get() as { n: number }
      ).n;
      assert.equal(remaining, 0);
      assert.equal(ow2.get('muted-id'), undefined);
      assert.deepEqual(getSnapshot(db2, 'guild1', 'restart-ch'), snapshotBefore);
    } finally {
      db2.close();
    }
  } finally {
    if (db.open) db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// V15 T107 — Defect B: repeated GuildMemberRemove events must not corrupt
// state (duplicate delivery is possible on Discord reconnections).
// ---------------------------------------------------------------------------

test('cleanupMutedMemberOnLeave: duplicate leave event after a successful cleanup is a safe no-op', async () => {
  const db = makeTestDb();
  ensureSchema(db);
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const ch = makeChannel(ChannelType.GuildText, ow);
  const guild = makeGuild({ roles: [mutedRole], channels: [ch] });
  const alice = makeMember([], 'user-alice');
  await applyMute(db, guild, alice.member, 'spam');
  const snapshotBefore = getSnapshot(db, 'guild1', ch.id);

  // First leave event: Alice is the last tracked member, the restore runs.
  await cleanupMutedMemberOnLeave(db, guild, 'user-alice');
  assert.equal(ow.get('muted-id'), undefined);
  const callsAfterFirst = ow.calls.length;

  // Discord redelivers the same GuildMemberRemove event. The tracking row is
  // already gone, so the second call must not write to Discord, not touch the
  // snapshots and not throw.
  await cleanupMutedMemberOnLeave(db, guild, 'user-alice');
  assert.equal(ow.calls.length, callsAfterFirst);
  const remaining = db
    .prepare("SELECT COUNT(*) AS n FROM muted_members WHERE guild_id = 'guild1'")
    .get() as { n: number };
  assert.equal(remaining.n, 0);
  assert.deepEqual(getSnapshot(db, 'guild1', ch.id), snapshotBefore);
});

test('cleanupMutedMemberOnLeave: duplicate leave event retries a failed restore and completes it', async () => {
  const db = makeTestDb();
  ensureSchema(db);
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const ch = makeChannel(ChannelType.GuildText, ow);
  const guild = makeGuild({ roles: [mutedRole], channels: [ch] });
  const alice = makeMember([], 'user-alice');
  await applyMute(db, guild, alice.member, 'spam');
  const snapshotBefore = getSnapshot(db, 'guild1', ch.id);

  // First leave event: Discord is down mid-restore, the row stays
  // 'restore_failed' and the original snapshots are untouched.
  const brokenOw = {
    cache: {
      has: () => true,
      get: () => ({
        allow: makeBitfield(0n),
        deny: makeBitfield(PermissionFlagsBits.SendMessages),
      }),
    },
    create: async () => {
      throw new Error('boom');
    },
    edit: async () => {
      throw new Error('boom');
    },
    delete: async () => {
      throw new Error('boom');
    },
  };
  const brokenCh = { id: ch.id, name: ch.name, type: ch.type, permissionOverwrites: brokenOw };
  const brokenGuild = makeGuild({ roles: [mutedRole], channels: [brokenCh as never] });
  await assert.rejects(
    () => cleanupMutedMemberOnLeave(db, brokenGuild, 'user-alice'),
    (err: Error) => err.message.includes('boom'),
  );
  const failedRow = db
    .prepare('SELECT status FROM muted_members WHERE guild_id = ? AND user_id = ?')
    .get('guild1', 'user-alice') as { status: string | null } | undefined;
  assert.equal(failedRow?.status, 'restore_failed');
  assert.deepEqual(getSnapshot(db, 'guild1', ch.id), snapshotBefore);

  // Duplicate leave event once Discord recovered: the retry redoes the
  // restore from the untouched snapshots and completes the unmute.
  await cleanupMutedMemberOnLeave(db, guild, 'user-alice');
  const remaining = db
    .prepare("SELECT COUNT(*) AS n FROM muted_members WHERE guild_id = 'guild1'")
    .get() as { n: number };
  assert.equal(remaining.n, 0);
  assert.equal(ow.get('muted-id'), undefined);
  assert.deepEqual(getSnapshot(db, 'guild1', ch.id), snapshotBefore);
});

// ---------------------------------------------------------------------------
// T89 — concurrency: per-guild serialization (tests 11-13)
// ---------------------------------------------------------------------------

test('concurrency 11: two simultaneous mutes in the same guild serialize (create then edit, both rows active)', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const ch = makeChannel(ChannelType.GuildText, ow);
  const guild = makeGuild({ roles: [mutedRole], channels: [ch] });
  const a = makeMember([], 'user-a');
  const b = makeMember([], 'user-b');

  await Promise.all([applyMute(db, guild, a.member, null), applyMute(db, guild, b.member, null)]);

  assert.deepEqual(a.added, ['muted-id']);
  assert.deepEqual(b.added, ['muted-id']);
  const countRow = db.prepare('SELECT COUNT(*) AS n FROM muted_members WHERE guild_id = ?').get('guild1') as { n: number };
  assert.equal(countRow.n, 2);
  for (const userId of ['user-a', 'user-b']) {
    const row = db
      .prepare('SELECT status FROM muted_members WHERE guild_id = ? AND user_id = ?')
      .get('guild1', userId) as { status: string } | undefined;
    assert.equal(row?.status, 'active');
  }
  // Serialized: the first mute creates the overwrite, the second edits it.
  assert.deepEqual(ow.calls, [
    { op: 'create', id: 'muted-id' },
    { op: 'edit', id: 'muted-id' },
  ]);
  // INSERT OR IGNORE keeps the earliest pre-mute snapshot: the fresh channel.
  assert.deepEqual(getSnapshot(db, 'guild1', ch.id), { allow: '0', deny: '0' });
  const entry = ow.get('muted-id');
  assert.ok(entry);
  assert.equal(entry.deny & PermissionFlagsBits.SendMessages, PermissionFlagsBits.SendMessages);
});

test('concurrency 12: two simultaneous unmutes serialize; restore runs exactly once after the last row is gone', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const ch = makeChannel(ChannelType.GuildText, ow);
  const guild = makeGuild({ roles: [mutedRole], channels: [ch] });
  const m1 = makeMember([], 'user-a');
  const m2 = makeMember([], 'user-b');
  await applyMute(db, guild, m1.member, null);
  await applyMute(db, guild, m2.member, null);
  ow.calls.length = 0; // observe only the unmute operations below

  const u1 = makeMember(['muted-id'], 'user-a');
  const u2 = makeMember(['muted-id'], 'user-b');
  await Promise.all([removeMute(db, guild, u1.member, null), removeMute(db, guild, u2.member, null)]);

  assert.deepEqual(u1.removed, ['muted-id']);
  assert.deepEqual(u2.removed, ['muted-id']);
  const countRow = db.prepare('SELECT COUNT(*) AS n FROM muted_members WHERE guild_id = ?').get('guild1') as { n: number };
  assert.equal(countRow.n, 0);
  // Serialized: the first unmute still sees the second member's row and skips
  // the restore; the second unmute sees zero remaining and restores once.
  assert.deepEqual(ow.calls, [{ op: 'delete', id: 'muted-id' }]);
  assert.equal(ow.get('muted-id'), undefined);
  // Snapshot rows are deliberately kept after unmute (they hold the restored
  // pre-mute state); only rows of deleted channels are cleaned up.
  assert.deepEqual(getSnapshot(db, 'guild1', ch.id), { allow: '0', deny: '0' });
});

test('concurrency 13: concurrent mute and unmute serialize; the unmute sees the fresh row and no restore happens', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const ch = makeChannel(ChannelType.GuildText, ow);
  const guild = makeGuild({ roles: [mutedRole], channels: [ch] });
  const pre = makeMember([], 'user-b');
  await applyMute(db, guild, pre.member, null);
  ow.calls.length = 0;

  const fresh = makeMember([], 'user-a');
  const leaving = makeMember(['muted-id'], 'user-b');
  await Promise.all([applyMute(db, guild, fresh.member, null), removeMute(db, guild, leaving.member, null)]);

  assert.deepEqual(fresh.added, ['muted-id']);
  assert.deepEqual(leaving.removed, ['muted-id']);
  const countRow = db.prepare('SELECT COUNT(*) AS n FROM muted_members WHERE guild_id = ?').get('guild1') as { n: number };
  assert.equal(countRow.n, 1);
  const rowA = db
    .prepare('SELECT status FROM muted_members WHERE guild_id = ? AND user_id = ?')
    .get('guild1', 'user-a') as { status: string } | undefined;
  assert.equal(rowA?.status, 'active');
  const rowB = db
    .prepare('SELECT status FROM muted_members WHERE guild_id = ? AND user_id = ?')
    .get('guild1', 'user-b') as { status: string } | undefined;
  assert.equal(rowB, undefined);
  // The queued mute edits the existing entry; the unmute finds user-a still
  // tracked and must NOT delete the channel overwrite.
  assert.deepEqual(ow.calls, [{ op: 'edit', id: 'muted-id' }]);
  const entry = ow.get('muted-id');
  assert.ok(entry);
  assert.equal(entry.deny & PermissionFlagsBits.SendMessages, PermissionFlagsBits.SendMessages);
});

// ---------------------------------------------------------------------------
// T90 — restart during partially-applied state + Discord<->SQLite coherence
// (tests 14-15)
// ---------------------------------------------------------------------------

test('restart 14: process restart after a partially-rolled-back mute keeps the stuck row, and a retry completes coherently', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mute-restart-'));
  const dbPath = join(dir, 'test.db');
  let db = new Database(dbPath);
  try {
    ensureSchema(db);
    const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });

    // ch1: the mute write succeeds but the rollback delete will fail, so the
    // stale overwrite cannot be restored (partial rollback).
    const ow1 = makeOverwritesMock('muted-id');
    const realDelete = ow1.delete;
    ow1.delete = async () => {
      throw new Error('Missing Permissions');
    };
    // ch2: the mute write fails outright; its rollback is a no-op (no entry).
    const ow2 = makeOverwritesMock('muted-id');
    const realCreate = ow2.create;
    ow2.create = async () => {
      throw new Error('Missing Permissions');
    };
    const ch1 = makeChannel(ChannelType.GuildText, ow1, 'ch-stale');
    const ch2 = makeChannel(ChannelType.GuildText, ow2, 'ch-fail');

    // --- Phase 1 (before the restart): partial failure leaves a stuck state. ---
    const guild = makeGuild({ roles: [mutedRole], channels: [ch1, ch2] });
    const first = makeMember([], 'user-x');
    await assert.rejects(
      () => applyMute(db, guild, first.member, 'spam'),
      /PARTIALLY rolled back/,
    );
    assert.deepEqual(first.added, ['muted-id']);
    // The role removal during rollback succeeded, so the member is unmuted...
    assert.deepEqual(first.removed, ['muted-id']);
    // ...but ch1 keeps its stale mute overwrite because the restore failed.
    const stale = ow1.get('muted-id');
    assert.ok(stale);
    assert.equal(stale.deny & PermissionFlagsBits.SendMessages, PermissionFlagsBits.SendMessages);
    assert.equal(ow2.get('muted-id'), undefined);
    // Snapshots of both channels were captured before any write.
    assert.deepEqual(getSnapshot(db, 'guild1', ch1.id), { allow: '0', deny: '0' });
    assert.deepEqual(getSnapshot(db, 'guild1', ch2.id), { allow: '0', deny: '0' });
    // The tracking row survives in the file-backed DB with the stuck status.
    const stuck = db
      .prepare("SELECT status FROM muted_members WHERE guild_id = 'guild1' AND user_id = 'user-x'")
      .get() as { status: string } | undefined;
    assert.equal(stuck?.status, 'rollback_failed');

    // --- Phase 2 (restart): close and reopen the same file; the Discord
    // state is reconstructed from fresh mocks, as after a real process restart.
    db.close();
    db = new Database(dbPath);
    const afterRestart = makeGuild({
      roles: [mutedRole],
      channels: [ch1, ch2],
      memberList: [{ id: 'user-x', roleIds: [] }], // role was removed by the rollback
    });
    const result = await reconcileGuildMutedMembers(db, afterRestart);
    assert.equal(result.complete, true);
    assert.equal(result.added, 0);
    assert.equal(result.removed, 0);
    assert.equal(result.kept, 1);
    assert.ok(result.warnings.some((w) => w.includes('user-x')));
    const stillStuck = db
      .prepare("SELECT status FROM muted_members WHERE guild_id = 'guild1' AND user_id = 'user-x'")
      .get() as { status: string } | undefined;
    assert.equal(stillStuck?.status, 'rollback_failed');

    // --- Phase 3: an admin retries the mute; the stuck row is refreshed. ---
    ow1.delete = realDelete;
    ow2.create = realCreate;
    const retry = makeMember([], 'user-x');
    const retryGuild = makeGuild({ roles: [mutedRole], channels: [ch1, ch2] });
    await applyMute(db, retryGuild, retry.member, 'spam');
    assert.deepEqual(retry.added, ['muted-id']);
    const active = db
      .prepare("SELECT status FROM muted_members WHERE guild_id = 'guild1' AND user_id = 'user-x'")
      .get() as { status: string } | undefined;
    assert.equal(active?.status, 'active');
    for (const chOw of [ow1, ow2]) {
      const chEntry = chOw.get('muted-id');
      assert.ok(chEntry);
      for (const bit of Object.values(MUTE_BITS)) {
        assert.equal(chEntry.deny & bit, bit);
      }
    }
    // Snapshots kept the earliest pre-mute state (INSERT OR IGNORE).
    assert.deepEqual(getSnapshot(db, 'guild1', ch1.id), { allow: '0', deny: '0' });
    assert.deepEqual(getSnapshot(db, 'guild1', ch2.id), { allow: '0', deny: '0' });

    // --- Phase 4: the retry is unmuted like any other mute. ---
    await removeMute(db, retryGuild, retry.member, null);
    assert.deepEqual(retry.removed, ['muted-id']);
    assert.equal(ow1.get('muted-id'), undefined);
    assert.equal(ow2.get('muted-id'), undefined);
    const remaining = db
      .prepare("SELECT COUNT(*) AS n FROM muted_members WHERE guild_id = 'guild1'")
      .get() as { n: number };
    assert.equal(remaining.n, 0);
  } finally {
    if (db.open) db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('coherence 15: full mute/unmute lifecycle ends with a coherent final state (exact bits, roles and rows, not call counts)', async () => {
  const { db, cleanup } = makeTempDb();
  try {
    ensureSchema(db);
    const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
    const ow = makeOverwritesMock('muted-id');
    const ch1 = makeChannel(ChannelType.GuildText, ow, 'ch-fresh');
    const ow2 = makeOverwritesMock('muted-id');
    // Pre-existing state: the Muted role already denied Speak before any mute.
    ow2.set('muted-id', 0n, PermissionFlagsBits.Speak);
    const ch2 = makeChannel(ChannelType.GuildText, ow2, 'ch-preexisting');
    const guild = makeGuild({ roles: [mutedRole], channels: [ch1, ch2] });
    const alice = makeMember([], 'user-alice');
    const bob = makeMember([], 'user-bob');

    await applyMute(db, guild, alice.member, 'spam');
    await applyMute(db, guild, bob.member, 'spam');

    // Both members tracked as active, in Discord and in SQLite alike.
    const rows = db
      .prepare("SELECT user_id, status FROM muted_members WHERE guild_id = 'guild1' ORDER BY user_id")
      .all() as { user_id: string; status: string | null }[];
    assert.deepEqual(rows, [
      { user_id: 'user-alice', status: 'active' },
      { user_id: 'user-bob', status: 'active' },
    ]);
    // Every channel denies all five mute bits after both mutes.
    for (const chOw of [ow, ow2]) {
      const entry = chOw.get('muted-id');
      assert.ok(entry);
      for (const bit of Object.values(MUTE_BITS)) {
        assert.equal(entry.deny & bit, bit);
      }
    }
    // Snapshots hold the exact pre-mute bitfields as strings.
    assert.deepEqual(getSnapshot(db, 'guild1', ch1.id), { allow: '0', deny: '0' });
    assert.deepEqual(getSnapshot(db, 'guild1', ch2.id), {
      allow: '0',
      deny: PermissionFlagsBits.Speak.toString(),
    });

    // First unmute: Bob is still muted, so the overwrites must stay.
    await removeMute(db, guild, makeMember(['muted-id'], 'user-alice').member, null);
    assert.ok(ow.get('muted-id'));
    assert.ok(ow2.get('muted-id'));
    const afterFirst = db
      .prepare("SELECT user_id FROM muted_members WHERE guild_id = 'guild1'")
      .all() as { user_id: string }[];
    assert.deepEqual(afterFirst, [{ user_id: 'user-bob' }]);

    // Last unmute: overwrites restored to the exact pre-mute state.
    await removeMute(db, guild, makeMember(['muted-id'], 'user-bob').member, null);
    assert.equal(ow.get('muted-id'), undefined);
    const restored = ow2.get('muted-id');
    assert.ok(restored);
    assert.equal(restored.allow, 0n);
    assert.equal(restored.deny, PermissionFlagsBits.Speak);

    // SQLite is coherent with Discord: no tracked rows left...
    const remaining = db
      .prepare("SELECT COUNT(*) AS n FROM muted_members WHERE guild_id = 'guild1'")
      .get() as { n: number };
    assert.equal(remaining.n, 0);
    // ...and the snapshots are deliberately kept (they document the restored
    // pre-mute state; only rows of deleted channels are cleaned up).
    assert.notEqual(getSnapshot(db, 'guild1', ch1.id), undefined);
    assert.notEqual(getSnapshot(db, 'guild1', ch2.id), undefined);
  } finally {
    cleanup();
  }
});

// ---------------------------------------------------------------------------
// T100 — serialization: ChannelCreate + reconciliation on the per-guild queue
// (tests 16-20)
// ---------------------------------------------------------------------------

/**
 * Fails if the promise does not settle in time. A nested enqueue on the same
 * guild would deadlock silently; this turns a hang into a test failure.
 */
function withDeadlockGuard<T>(promise: Promise<T>, label: string): Promise<T> {
  let fail: (err: Error) => void = () => {};
  const guard = new Promise<never>((_, reject) => {
    fail = reject;
  });
  const timer = setTimeout(() => fail(new Error(`${label}: did not settle within 5s (possible enqueue deadlock)`)), 5000);
  timer.unref();
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer));
}

test('concurrency 16: applyMuteOverwriteToChannel and a concurrent mute in the same guild serialize (snapshot then overwrite stay coherent)', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const ch = makeChannel(ChannelType.GuildText, ow);
  const guild = makeGuild({ roles: [mutedRole], channels: [ch] });
  const fresh = makeMember([], 'user-a');
  const chWithGuild = { ...ch, guild };

  // The mute is enqueued first (synchronous enqueue call order), so it runs
  // before the ChannelCreate task on the same per-guild queue.
  await withDeadlockGuard(
    Promise.all([applyMute(db, guild, fresh.member, null), applyMuteOverwriteToChannel(db, chWithGuild as never)]),
    'concurrency 16',
  );

  const row = db
    .prepare('SELECT status FROM muted_members WHERE guild_id = ? AND user_id = ?')
    .get('guild1', 'user-a') as { status: string } | undefined;
  assert.equal(row?.status, 'active');
  assert.deepEqual(fresh.added, ['muted-id']);
  // Serialized: the mute created the overwrite, the ChannelCreate task then
  // edited the existing entry instead of racing its creation.
  assert.deepEqual(ow.calls, [
    { op: 'create', id: 'muted-id' },
    { op: 'edit', id: 'muted-id' },
  ]);
  const entry = ow.get('muted-id');
  assert.ok(entry);
  for (const bit of Object.values(MUTE_BITS)) {
    assert.equal(entry.deny & bit, bit);
  }
  // The snapshot still holds the pre-mute state: INSERT OR IGNORE kept the
  // first write, the ChannelCreate task could not overwrite it mid-mute.
  assert.deepEqual(getSnapshot(db, 'guild1', ch.id), { allow: '0', deny: '0' });
});

test('concurrency 17: applyMuteOverwriteToChannel and a concurrent unmute in the same guild serialize (restore first, then re-apply; snapshot untouched)', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const ch = makeChannel(ChannelType.GuildText, ow);
  const guild = makeGuild({ roles: [mutedRole], channels: [ch] });
  await applyMute(db, guild, makeMember([], 'user-a').member, null);
  ow.calls.length = 0; // observe only the concurrent operations below

  const leaving = makeMember(['muted-id'], 'user-a');
  const chWithGuild = { ...ch, guild };
  await withDeadlockGuard(
    Promise.all([removeMute(db, guild, leaving.member, null), applyMuteOverwriteToChannel(db, chWithGuild as never)]),
    'concurrency 17',
  );

  assert.deepEqual(leaving.removed, ['muted-id']);
  const row = db
    .prepare('SELECT status FROM muted_members WHERE guild_id = ? AND user_id = ?')
    .get('guild1', 'user-a');
  assert.equal(row, undefined);
  // Serialized: the unmute restored (deleted the cleared overwrite) first,
  // then the ChannelCreate task re-applied the mute overwrite on top. An
  // interleaved run could have snapshotted the mid-flight muted state or
  // deleted the freshly created overwrite.
  assert.deepEqual(ow.calls, [
    { op: 'delete', id: 'muted-id' },
    { op: 'create', id: 'muted-id' },
  ]);
  const entry = ow.get('muted-id');
  assert.ok(entry);
  for (const bit of Object.values(MUTE_BITS)) {
    assert.equal(entry.deny & bit, bit);
  }
  // The earliest snapshot (fresh pre-mute state) survived, not the muted one.
  assert.deepEqual(getSnapshot(db, 'guild1', ch.id), { allow: '0', deny: '0' });
});

test('concurrency 18: reconcileGuildMutedMembers and a concurrent mute in the same guild serialize without deadlocking', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const ch = makeChannel(ChannelType.GuildText, ow);
  const guild = makeGuild({
    roles: [mutedRole],
    channels: [ch],
    memberList: [
      { id: 'user-a', roleIds: [] }, // tracked below but no longer holds the role
      { id: 'user-fresh', roleIds: ['muted-id'] }, // holds the role once the concurrent mute lands
    ],
  });
  db.prepare("INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('guild1', 'user-a', 1, 'active')").run();

  const fresh = makeMember([], 'user-fresh');
  // The mute is enqueued first; the reconciliation then observes a coherent
  // guild. A nested enqueue inside the reconciliation would hang here.
  const [, result] = await withDeadlockGuard(
    Promise.all([applyMute(db, guild, fresh.member, null), reconcileGuildMutedMembers(db, guild)]),
    'concurrency 18',
  );

  assert.equal(result.complete, true);
  assert.equal(result.added, 0);
  assert.equal(result.removed, 1); // user-a lost the role while the mute was queued
  assert.equal(result.kept, 1); // user-fresh is tracked and still holds the role
  const rows = db
    .prepare("SELECT user_id, status FROM muted_members WHERE guild_id = 'guild1'")
    .all() as { user_id: string; status: string | null }[];
  assert.deepEqual(rows, [{ user_id: 'user-fresh', status: 'active' }]);
  assert.deepEqual(fresh.added, ['muted-id']);
  const entry = ow.get('muted-id');
  assert.ok(entry);
  for (const bit of Object.values(MUTE_BITS)) {
    assert.equal(entry.deny & bit, bit);
  }
  assert.deepEqual(getSnapshot(db, 'guild1', ch.id), { allow: '0', deny: '0' });
});

test('concurrency 19: reconcile resuming an interrupted restore and a concurrent applyMuteOverwriteToChannel serialize without deadlocking', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const ch = makeChannel(ChannelType.GuildText, ow);
  const guild = makeGuild({
    roles: [mutedRole],
    channels: [ch],
    memberList: [{ id: 'user-a', roleIds: ['muted-id'] }],
  });
  db.prepare("INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('guild1', 'user-a', 1, 'active')").run();
  // Interrupted un-mute of a departed member: the reconciliation must resume
  // it via the internal cleanup path (no nested enqueue on the same guild).
  db.prepare("INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('guild1', 'user-gone', 2, 'restoring')").run();
  insertSnapshot(db, 'guild1', ch.id, '0', '0');
  const chWithGuild = { ...ch, guild };

  const [result] = await withDeadlockGuard(
    Promise.all([reconcileGuildMutedMembers(db, guild), applyMuteOverwriteToChannel(db, chWithGuild as never)]),
    'concurrency 19',
  );

  assert.equal(result.complete, true);
  const rows = db
    .prepare("SELECT user_id, status FROM muted_members WHERE guild_id = 'guild1'")
    .all() as { user_id: string; status: string | null }[];
  assert.deepEqual(rows, [{ user_id: 'user-a', status: 'active' }]);
  // user-a is still tracked, so resuming user-gone only dropped the stale row
  // without touching Discord; the ChannelCreate task then created the
  // overwrite afterwards, serialized on the same queue.
  assert.deepEqual(ow.calls, [{ op: 'create', id: 'muted-id' }]);
  const entry = ow.get('muted-id');
  assert.ok(entry);
  for (const bit of Object.values(MUTE_BITS)) {
    assert.equal(entry.deny & bit, bit);
  }
  assert.deepEqual(getSnapshot(db, 'guild1', ch.id), { allow: '0', deny: '0' });
});

test('concurrency 20: operations in two different guilds run independently (per-guild queue, not global)', async () => {
  const db = makeTestDb();
  const mutedRole1 = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow1 = makeOverwritesMock('muted-id');
  const ch1 = makeChannel(ChannelType.GuildText, ow1);
  const guild1 = makeGuild({ roles: [mutedRole1], channels: [ch1] });

  const mutedRole2 = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow2 = makeOverwritesMock('muted-id');
  const ch2 = makeChannel(ChannelType.GuildText, ow2, 'ch-guild2');
  const guild2 = makeGuild({ id: 'guild2', roles: [mutedRole2], channels: [ch2] });

  const events: string[] = [];
  const realCreate1 = ow1.create.bind(ow1);
  ow1.create = async (id: string, options: Record<string, boolean | null> = {}) => {
    events.push('guild1-create');
    await realCreate1(id, options);
  };
  // Guild2's overwrite creation is slow; guild1 must not wait for it.
  const realCreate2 = ow2.create.bind(ow2);
  ow2.create = async (id: string, options: Record<string, boolean | null> = {}) => {
    events.push('guild2-slow-start');
    await new Promise((resolve) => setTimeout(resolve, 50));
    await realCreate2(id, options);
    events.push('guild2-slow-end');
  };

  const m2 = makeMember([], 'user-b');
  const m1 = makeMember([], 'user-a');
  // Guild2's operation is enqueued first but slow; with a per-guild queue,
  // guild1 proceeds concurrently instead of blocking behind it.
  await withDeadlockGuard(
    Promise.all([applyMute(db, guild2, m2.member, null), applyMute(db, guild1, m1.member, null)]),
    'concurrency 20',
  );

  assert.ok(
    events.indexOf('guild1-create') < events.indexOf('guild2-slow-end'),
    `expected guild1 to proceed during guild2's slow write, got: ${events.join(', ')}`,
  );
  // Both guilds end coherent, each scoped to its own queue.
  const row1 = db
    .prepare("SELECT status FROM muted_members WHERE guild_id = 'guild1' AND user_id = 'user-a'")
    .get() as { status: string } | undefined;
  assert.equal(row1?.status, 'active');
  const row2 = db
    .prepare("SELECT status FROM muted_members WHERE guild_id = 'guild2' AND user_id = 'user-b'")
    .get() as { status: string } | undefined;
  assert.equal(row2?.status, 'active');
  for (const [chOw, guildId, chId] of [
    [ow1, 'guild1', ch1.id],
    [ow2, 'guild2', ch2.id],
  ] as const) {
    const entry = chOw.get('muted-id');
    assert.ok(entry);
    for (const bit of Object.values(MUTE_BITS)) {
      assert.equal(entry.deny & bit, bit);
    }
    assert.deepEqual(getSnapshot(db, guildId, chId), { allow: '0', deny: '0' });
  }
  assert.deepEqual(m1.added, ['muted-id']);
  assert.deepEqual(m2.added, ['muted-id']);
});

/** OR of every mute-related bit, used to assert full-deny states. */
function allMuteBits(): bigint {
  let bits = 0n;
  for (const bit of Object.values(MUTE_BITS)) bits |= bit;
  return bits;
}

test('concurrency 21: cleanup restores and deletes the row; the next reconcile keeps the snapshot as ambiguous, never deletes it', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const ch = makeChannel(ChannelType.GuildText, ow);
  const guild = makeGuild({ roles: [mutedRole], channels: [ch], memberList: [] });
  ow.set('muted-id', 0n, allMuteBits());
  insertSnapshot(db, 'guild1', ch.id, '0', '0');
  db.prepare(
    "INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('guild1', 'user-a', 1, NULL)",
  ).run();

  // Leave: the single tracked member's overwrite is deleted (zero-result path)
  // and the row is gone, but the snapshot stays: the channel is still live.
  await withDeadlockGuard(cleanupMutedMemberOnLeave(db, guild, 'user-a'), 'concurrency 21 cleanup');
  assert.deepEqual(ow.calls, [{ op: 'delete', id: 'muted-id' }]);
  assert.equal(ow.get('muted-id'), undefined);
  const rowAfterCleanup = db
    .prepare("SELECT status FROM muted_members WHERE guild_id = 'guild1' AND user_id = 'user-a'")
    .get() as { status: string } | undefined;
  assert.equal(rowAfterCleanup, undefined);
  assert.deepEqual(getSnapshot(db, 'guild1', ch.id), { allow: '0', deny: '0' });

  // Reconcile with no muted members left: the snapshot is on a live channel
  // with no dependent row, so it is kept and flagged, never deleted.
  const result = await withDeadlockGuard(reconcileGuildMutedMembers(db, guild), 'concurrency 21 reconcile');
  assert.equal(result.complete, true);
  assert.equal(result.added, 0);
  assert.equal(result.removed, 0);
  assert.equal(result.kept, 0);
  assert.equal(result.snapshotsCleaned, 0);
  assert.deepEqual(result.warnings, [
    '1 snapshot(s) on existing channel(s) kept but no tracked member depends on them (ambiguous); kept for safety, manual review advised',
  ]);
  assert.deepEqual(getSnapshot(db, 'guild1', ch.id), { allow: '0', deny: '0' });
});

test('concurrency 22: channelCreate apply and a concurrent leave cleanup serialize; skipped-channel cleanup leaves the row deletable and the create lands', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const ch = makeChannel(ChannelType.GuildText, ow);
  const guild = makeGuild({ roles: [mutedRole], channels: [ch] });
  db.prepare(
    "INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('guild1', 'user-a', 1, 'active')",
  ).run();

  // The channel has no overwrite for the Muted role yet: cleanup skips it
  // (channel filter on cache.has) and deletes the row without any API call.
  await withDeadlockGuard(cleanupMutedMemberOnLeave(db, guild, 'user-a'), 'concurrency 22 cleanup');
  assert.deepEqual(ow.calls, []);
  const rowAfterCleanup = db
    .prepare("SELECT status FROM muted_members WHERE guild_id = 'guild1' AND user_id = 'user-a'")
    .get() as { status: string } | undefined;
  assert.equal(rowAfterCleanup, undefined);

  // A later channelCreate-style apply creates the overwrite and persists the
  // pre-mute snapshot, both through the same per-guild queue.
  const chWithGuild = { ...ch, guild };
  await withDeadlockGuard(applyMuteOverwriteToChannel(db, chWithGuild as never), 'concurrency 22 create');
  assert.deepEqual(ow.calls, [{ op: 'create', id: 'muted-id' }]);
  const entry = ow.get('muted-id');
  assert.ok(entry);
  for (const bit of Object.values(MUTE_BITS)) {
    assert.equal(entry.deny & bit, bit);
    assert.equal(entry.allow & bit, 0n);
  }
  assert.deepEqual(getSnapshot(db, 'guild1', ch.id), { allow: '0', deny: '0' });
});

test('concurrency 23: Discord error mid-restore marks the row restore_failed; reconcile retries, keeps it flagged, and the queue settles for a successful retry', async () => {
  const db = makeTestDb();
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  const ch = makeChannel(ChannelType.GuildText, ow);
  const guild = makeGuild({ roles: [mutedRole], channels: [ch], memberList: [] });
  ow.set('muted-id', 0n, allMuteBits());
  insertSnapshot(db, 'guild1', ch.id, '0', '0');
  db.prepare(
    "INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES ('guild1', 'user-a', 1, 'active')",
  ).run();

  // Inject a Discord failure on the restore delete: it throws before any
  // state change, so the denied overwrite stays intact for the retry.
  const realDelete = ow.delete.bind(ow);
  let fail = true;
  ow.delete = async (id: string) => {
    if (fail) throw new Error('boom');
    await realDelete(id);
  };

  await assert.rejects(
    withDeadlockGuard(cleanupMutedMemberOnLeave(db, guild, 'user-a'), 'concurrency 23 cleanup'),
    /boom/,
  );
  const rowAfterFailure = db
    .prepare("SELECT status FROM muted_members WHERE guild_id = 'guild1' AND user_id = 'user-a'")
    .get() as { status: string } | undefined;
  assert.equal(rowAfterFailure?.status, 'restore_failed');
  assert.equal(ow.get('muted-id')?.deny, allMuteBits());
  assert.deepEqual(ow.calls, []);

  // Reconcile retries the interrupted restore through the queue; the retry
  // fails the same way, so the row is kept flagged, not deleted.
  const result = await withDeadlockGuard(reconcileGuildMutedMembers(db, guild), 'concurrency 23 reconcile');
  assert.equal(result.complete, true);
  assert.equal(result.kept, 1);
  assert.equal(result.removed, 0);
  assert.deepEqual(result.warnings, [
    "member user-a has an interrupted restore (status 'restore_failed'); retry failed (boom); row kept as 'restore_failed' for manual review",
  ]);
  const rowAfterReconcile = db
    .prepare("SELECT status FROM muted_members WHERE guild_id = 'guild1' AND user_id = 'user-a'")
    .get() as { status: string } | undefined;
  assert.equal(rowAfterReconcile?.status, 'restore_failed');
  assert.deepEqual(getSnapshot(db, 'guild1', ch.id), { allow: '0', deny: '0' });

  // Clear the fault and restore the original method: the queue settled and a
  // plain retry now succeeds, deleting the overwrite and the row.
  fail = false;
  ow.delete = realDelete;
  await withDeadlockGuard(cleanupMutedMemberOnLeave(db, guild, 'user-a'), 'concurrency 23 retry');
  assert.deepEqual(ow.calls, [{ op: 'delete', id: 'muted-id' }]);
  assert.equal(ow.get('muted-id'), undefined);
  const rowAfterRetry = db
    .prepare("SELECT status FROM muted_members WHERE guild_id = 'guild1' AND user_id = 'user-a'")
    .get() as { status: string } | undefined;
  assert.equal(rowAfterRetry, undefined);
});