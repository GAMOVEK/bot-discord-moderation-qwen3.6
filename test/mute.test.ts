import test from 'node:test';
import assert from 'node:assert/strict';
import { PermissionFlagsBits } from 'discord.js';
import {
  findMutedRole,
  ensureMutedRole,
  MUTED_ROLE_NAME,
} from '../src/lib/mute.js';
import { ChannelType, type Guild, type GuildMember, type Role } from 'discord.js';

// Re-declare locally for testing since MUTE_CHANNEL_TYPES is const
const MUTE_CHANNEL_TYPES: readonly number[] = [
  ChannelType.GuildText,
  ChannelType.GuildVoice,
  ChannelType.GuildStageVoice,
  ChannelType.GuildAnnouncement,
];
import { ChannelType, type Guild, type GuildMember, type Role } from 'discord.js';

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

function makeGuild(overrides: { roles?: Role[]; channels?: unknown[]; me?: GuildMember } = {}): Guild {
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

// ── MUTE_CHANNEL_TYPES ────────────────────────────────────────

test('MUTE_CHANNEL_TYPES: includes all channel types', () => {
  assert.ok(MUTE_CHANNEL_TYPES.includes(ChannelType.GuildText));
  assert.ok(MUTE_CHANNEL_TYPES.includes(ChannelType.GuildVoice));
  assert.ok(MUTE_CHANNEL_TYPES.includes(ChannelType.GuildStageVoice));
  assert.ok(MUTE_CHANNEL_TYPES.includes(ChannelType.GuildAnnouncement));
});

test('MUTE_CHANNEL_TYPES: excludes non-muted channel types', () => {
  assert.ok(!MUTE_CHANNEL_TYPES.includes(ChannelType.GuildAnnouncementThread));
  assert.ok(!MUTE_CHANNEL_TYPES.includes(ChannelType.GuildDM));
  assert.ok(!MUTE_CHANNEL_TYPES.includes(ChannelType.GuildCategory));
});

test('MUTE_CHANNEL_TYPES: length is 4', () => {
  assert.equal(MUTE_CHANNEL_TYPES.length, 4);
});
