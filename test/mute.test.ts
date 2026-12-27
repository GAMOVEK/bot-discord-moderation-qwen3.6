import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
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
  applyMuteOverwriteToChannel,
  MUTE_CHANNEL_TYPES,
  MUTE_OVERWRITE,
  MUTED_ROLE_NAME,
} from '../src/lib/mute.js';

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

/** In-memory DB with the snapshot and muted-member tables, matching migration 7. */
function makeTestDb(): Database.Database {
  const db = new Database(':memory:');
  db.exec(
    'CREATE TABLE mute_overwrite_snapshots (guild_id TEXT NOT NULL, channel_id TEXT NOT NULL, overwrite_json TEXT NOT NULL, PRIMARY KEY (guild_id, channel_id)); CREATE TABLE muted_members (guild_id TEXT NOT NULL, user_id TEXT NOT NULL, muted_at INTEGER NOT NULL, PRIMARY KEY (guild_id, user_id));',
  );
  return db;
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
  overrides: { id?: string; roles?: Role[]; channels?: ReturnType<typeof makeChannel>[]; me?: GuildMember } = {},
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
    },
    channels: {
      cache: new Map(channels.map((ch) => [ch.id, ch])),
    } as Guild['channels'],
  } as unknown as Guild;
}

function makeMember(roleIds: string[] = [], id?: string) {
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