import { MessageFlags, TextChannel } from 'discord.js';
import type {
  ChatInputCommandInteraction,
  Guild,
  GuildChannel,
  GuildMember,
  InteractionEditReplyOptions,
  InteractionReplyOptions,
  MessageMentionOptions,
} from 'discord.js';
import type { MemberInfo } from '../lib/guards.js';
export { sendModlog } from '../lib/modlog.js';

const NO_MENTIONS: MessageMentionOptions = { parse: [] };

export type SafeReplyPayload = string | Pick<InteractionReplyOptions, 'content' | 'embeds'>;

/** Reply ephemerally; edit the deferred reply or follow up when already answered. */
export async function safeReply(
  interaction: ChatInputCommandInteraction,
  payload: SafeReplyPayload,
): Promise<void> {
  const base: Pick<InteractionReplyOptions, 'content' | 'embeds'> =
    typeof payload === 'string' ? { content: payload } : payload;

  if (interaction.deferred && !interaction.replied) {
    const editPayload: InteractionEditReplyOptions = { allowedMentions: NO_MENTIONS };
    if (base.content !== undefined) editPayload.content = base.content;
    if (base.embeds !== undefined) editPayload.embeds = base.embeds;
    await interaction.editReply(editPayload);
    return;
  }

  const replyPayload: InteractionReplyOptions = {
    ...base,
    flags: MessageFlags.Ephemeral,
    allowedMentions: NO_MENTIONS,
  };
  if (interaction.replied) {
    await interaction.followUp(replyPayload);
  } else {
    await interaction.reply(replyPayload);
  }
}

/** The guild of the interaction, or null (already answered in French) when used outside a guild. */
export async function requireGuild(interaction: ChatInputCommandInteraction): Promise<Guild | null> {
  const guild = interaction.guild;
  if (guild === null) {
    await safeReply(interaction, 'Cette commande doit être utilisée dans un serveur.');
  }
  return guild;
}

/** The text channel of the interaction, or null (already answered in French) otherwise. */
export async function requireTextChannel(interaction: ChatInputCommandInteraction): Promise<TextChannel | null> {
  const channel = interaction.channel;
  if (channel === null || !(channel instanceof TextChannel)) {
    await safeReply(interaction, 'Cette commande doit être utilisée dans un salon texte.');
    return null;
  }
  return channel;
}

/** Fetch a guild member by id; null when the user is not (or no longer) a member. */
export async function fetchMember(guild: Guild, userId: string): Promise<GuildMember | null> {
  try {
    return await guild.members.fetch(userId);
  } catch {
    return null;
  }
}

/** Check a channel-specific permission, including channel overwrites, for the executor. */
export async function requireChannelPermission(
  interaction: ChatInputCommandInteraction,
  channel: GuildChannel,
  permission: bigint,
): Promise<boolean> {
  const member = await fetchMember(channel.guild, interaction.user.id);
  const permissions = member === null ? null : channel.permissionsFor(member);
  if (permissions === null || !permissions.has(permission)) {
    await safeReply(interaction, "❌ Tu n'as pas la permission requise dans ce salon.");
    return false;
  }
  return true;
}

/** Check that the bot itself can act in a channel before calling the API. */
export async function requireBotChannelPermissions(
  interaction: ChatInputCommandInteraction,
  channel: GuildChannel,
  required: readonly bigint[],
  refusalMessage: string,
): Promise<boolean> {
  const me = channel.guild.members.me;
  const permissions = me === null ? null : channel.permissionsFor(me);
  if (permissions === null || !permissions.has([...required])) {
    await safeReply(interaction, refusalMessage);
    return false;
  }
  return true;
}

/** Build hierarchy info used by moderation guards, including guild ownership. */
export function toMemberInfo(member: GuildMember, guild: Guild): MemberInfo {
  return {
    id: member.id,
    topRolePosition: member.roles.highest.position,
    isGuildOwner: member.id === guild.ownerId,
  };
}

/** Trim an optional reason, treating whitespace-only values as absent. */
export function normalizeReason(reason: string | null): string | null {
  if (reason === null) return null;
  const trimmed = reason.trim();
  return trimmed === '' ? null : trimmed;
}
