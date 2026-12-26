import test from 'node:test';
import assert from 'node:assert/strict';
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
    permissions: overrides.permissions ?? null,
    position: pos,
    ...(overrides as object),
    comparePositionTo: (other: { position: number }) => pos - (other.position ?? 0),
  } as Role;
}

function makeOverwritesMock(roleId: string) {
  const cache = new Map<string, { deny: { has: (bit: bigint) => boolean } }>();
  const calls: { op: string; id: string }[] = [];
  return {
    cache: {
      has: (id: string) => cache.has(id),
      get: (id: string) => cache.get(id),
    },
    calls,
    create: async (id: string) => {
      calls.push({ op: 'create', id });
      cache.set(id, { deny: { has: (bit: bigint) => REQUIRED_DENIES.includes(bit) } });
    },
    edit: async (id: string) => {
      calls.push({ op: 'edit', id });
      cache.set(id, { deny: { has: (bit: bigint) => REQUIRED_DENIES.includes(bit) } });
    },
    delete: async (id: string) => {
      calls.push({ op: 'delete', id });
      cache.delete(id);
    },
  };
}

function makeChannel(type: number, overwrites?: ReturnType<typeof makeOverwritesMock>) {
  const ow = overwrites ?? makeOverwritesMock('muted-id');
  return { type, permissionOverwrites: ow };
}

function makeGuild(
  overrides: { roles?: Role[]; channels?: unknown[]; me?: GuildMember } = {},
): Guild {
  const roles = overrides.roles ?? [];
  const channels = overrides.channels ?? [];
  const everyoneRole = makeRole({ name: '@everyone', id: 'everyone' });
  const botRole = makeRole({ name: 'Bot', id: 'bot-role' });
  roles.push(botRole);
  return {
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
      cache: channels,
    } as Guild['channels'],
  } as unknown as Guild;
}

function makeMember(roleIds: string[] = []) {
  const added: string[] = [];
  const removed: string[] = [];
  const ids = new Set(roleIds);
  return {
    added,
    removed,
    member: {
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

test('hasDangerousPermissions: false when permissions are null', () => {
  const role = makeRole({ permissions: null });
  assert.equal(hasDangerousPermissions(role), false);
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

test('verifyMuteOverwrite: skips silently when cache entry is absent', () => {
  const cache = new Map<string, never>();
  assert.doesNotThrow(() => verifyMuteOverwrite(cache, 'r1'));
});

// ── applyMute / removeMute ────────────────────────────────────

test('applyMute: adds role and applies overwrites on text and forum channels', async () => {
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
  await applyMute(guild, member, 'spamming');
  assert.deepEqual(added, ['muted-id']);
  assert.equal(textOw.calls.length, 1);
  assert.equal(textOw.calls[0].op, 'create');
  assert.equal(forumOw.calls.length, 1);
  assert.equal(forumOw.calls[0].op, 'create');
});

test('applyMute: edits existing overwrite instead of creating', async () => {
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  await ow.create('muted-id');
  ow.calls.length = 0;
  const guild = makeGuild({ roles: [mutedRole], channels: [makeChannel(ChannelType.GuildText, ow)] });
  const { member } = makeMember();
  await applyMute(guild, member, null);
  assert.deepEqual(ow.calls, [{ op: 'edit', id: 'muted-id' }]);
});

test('applyMute: does not re-add role when member already has it', async () => {
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const guild = makeGuild({ roles: [mutedRole], channels: [] });
  const { member, added } = makeMember(['muted-id']);
  await applyMute(guild, member, null);
  assert.deepEqual(added, []);
});

test('applyMute: processes more than one batch of channels', async () => {
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const channels = Array.from({ length: 120 }, () => makeChannel(ChannelType.GuildText));
  const guild = makeGuild({ roles: [mutedRole], channels });
  const { member } = makeMember();
  await applyMute(guild, member, null);
  for (const ch of channels) {
    assert.equal((ch as { permissionOverwrites: { calls: unknown[] } }).permissionOverwrites.calls.length, 1);
  }
});

test('removeMute: removes role and deletes overwrites', async () => {
  const mutedRole = makeRole({ name: MUTED_ROLE_NAME, id: 'muted-id' });
  const ow = makeOverwritesMock('muted-id');
  await ow.create('muted-id');
  ow.calls.length = 0;
  const guild = makeGuild({ roles: [mutedRole], channels: [makeChannel(ChannelType.GuildText, ow)] });
  const { member, removed } = makeMember(['muted-id']);
  await removeMute(guild, member, 'appeal accepted');
  assert.deepEqual(removed, ['muted-id']);
  assert.deepEqual(ow.calls, [{ op: 'delete', id: 'muted-id' }]);
});

test('removeMute: no-op when Muted role does not exist', async () => {
  const guild = makeGuild({ roles: [] });
  const { member } = makeMember();
  await assert.doesNotReject(() => removeMute(guild, member, null));
});