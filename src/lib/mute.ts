import {
  ChannelType,
  type Guild,
  type GuildMember,
  type NonThreadGuildBasedChannel,
  type PermissionOverwriteOptions,
  type Role,
} from 'discord.js';

export const MUTED_ROLE_NAME = 'Muted';

/**
 * Role permissions are purely additive, so muting can only be enforced
 * through channel overwrites that deny these permissions.
 */
const MUTE_OVERWRITE: PermissionOverwriteOptions = {
  SendMessages: false,
  AddReactions: false,
  Speak: false,
  Connect: false,
};

const MUTE_CHANNEL_TYPES: readonly number[] = [
  ChannelType.GuildText,
  ChannelType.GuildVoice,
  ChannelType.GuildStageVoice,
  ChannelType.GuildAnnouncement,
];

export function findMutedRole(guild: Guild): Role | undefined {
  return guild.roles.cache.find((role) => role.name === MUTED_ROLE_NAME);
}

export async function ensureMutedRole(guild: Guild): Promise<Role> {
  const existing = findMutedRole(guild);
  if (existing) return existing;
  return guild.roles.create({
    name: MUTED_ROLE_NAME,
    permissions: [],
    reason: 'Muted role for moderation',
  });
}

export async function applyMute(guild: Guild, member: GuildMember, reason: string | null): Promise<void> {
  const role = await ensureMutedRole(guild);
  if (!member.roles.cache.has(role.id)) {
    await member.roles.add(role, reason ?? undefined);
  }
  const types = new Set(MUTE_CHANNEL_TYPES);
  for (const channel of guild.channels.cache.values()) {
    if (!types.has(channel.type)) continue;
    if (!('permissionOverwrites' in channel)) continue;
    const overwrites = channel.permissionOverwrites;
    if (overwrites.cache.has(role.id)) {
      await overwrites.edit(role.id, MUTE_OVERWRITE, { reason: reason ?? undefined });
    } else {
      await overwrites.create(role.id, MUTE_OVERWRITE, { reason: reason ?? undefined });
    }
  }
}

export async function removeMute(guild: Guild, member: GuildMember, reason: string | null): Promise<void> {
  const role = findMutedRole(guild);
  if (!role) return;
  if (member.roles.cache.has(role.id)) {
    await member.roles.remove(role, reason ?? undefined);
  }
  for (const channel of guild.channels.cache.values()) {
    if (!('permissionOverwrites' in channel)) continue;
    if (channel.permissionOverwrites.cache.has(role.id)) {
      await channel.permissionOverwrites.delete(role.id, reason ?? undefined);
    }
  }
}

/**
 * Re-applies the mute overwrite on a newly created channel when a Muted role
 * exists, so members muted before the channel was created stay muted there.
 */
export async function applyMuteOverwriteToChannel(channel: NonThreadGuildBasedChannel): Promise<void> {
  if (!MUTE_CHANNEL_TYPES.includes(channel.type)) return;
  const role = findMutedRole(channel.guild);
  if (!role) return;
  if (!('permissionOverwrites' in channel)) return;
  const overwrites = channel.permissionOverwrites;
  const reason = 'Mute enforcement on newly created channel';
  if (overwrites.cache.has(role.id)) {
    await overwrites.edit(role.id, MUTE_OVERWRITE, { reason });
  } else {
    await overwrites.create(role.id, MUTE_OVERWRITE, { reason });
  }
}