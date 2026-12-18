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
  const me = guild.members.me;
  if (me) {
    const highestRole = guild.roles.everyone;
    const botHighestRole = me.roles.highest;
    if (botHighestRole.comparePositionTo(highestRole) <= 0) {
      throw new Error('Bot role position is not above the @everyone role; cannot create the Muted role.');
    }
  }
  return guild.roles.create({
    name: MUTED_ROLE_NAME,
    permissions: [],
    color: 0x5865f2,
    reason: 'Muted role for moderation',
  });
}

/** Batch size for channel overwrite updates to avoid blocking the event loop. */
const MUTE_BATCH_SIZE = 50;

/** Processes an array of channels in batches, awaiting each batch before starting the next. */
async function applyBatch<T>(
  channels: readonly T[],
  process: (channel: T) => Promise<void>,
): Promise<void> {
  for (let i = 0; i < channels.length; i += MUTE_BATCH_SIZE) {
    const batch = channels.slice(i, i + MUTE_BATCH_SIZE);
    await Promise.all(batch.map(process));
    if (i + MUTE_BATCH_SIZE < channels.length) {
      await new Promise<void>((resolve) => queueMicrotask(resolve));
    }
  }
}

export async function applyMute(guild: Guild, member: GuildMember, reason: string | null): Promise<void> {
  const role = await ensureMutedRole(guild);
  if (!member.roles.cache.has(role.id)) {
    await member.roles.add(role, reason ?? undefined);
  }
  const types = new Set(MUTE_CHANNEL_TYPES);
  const channels = Array.from(guild.channels.cache.values())
    .filter((ch) => types.has(ch.type))
    .filter((ch): ch is NonThreadGuildBasedChannel => 'permissionOverwrites' in ch);
  await applyBatch(channels, async (ch) => {
    const overwrites = ch.permissionOverwrites;
    if (overwrites.cache.has(role.id)) {
      await overwrites.edit(role.id, MUTE_OVERWRITE, { reason: reason ?? undefined });
    } else {
      await overwrites.create(role.id, MUTE_OVERWRITE, { reason: reason ?? undefined });
    }
  });
}

export async function removeMute(guild: Guild, member: GuildMember, reason: string | null): Promise<void> {
  const role = findMutedRole(guild);
  if (!role) return;
  if (member.roles.cache.has(role.id)) {
    await member.roles.remove(role, reason ?? undefined);
  }
  const channels = Array.from(guild.channels.cache.values())
    .filter((ch): ch is NonThreadGuildBasedChannel => {
      if (!('permissionOverwrites' in ch)) return false;
      return ch.permissionOverwrites.cache.has(role.id);
    });
  await applyBatch(channels, async (ch) => {
    await ch.permissionOverwrites.delete(role.id, reason ?? undefined);
  });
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