import { EmbedBuilder, type Guild, type GuildMember, type Message, type PartialGuildMember, type PartialMessage, type SendableChannels } from 'discord.js';
import type { AppContext } from '../context.js';
import type { DB } from '../db/index.js';
import { getCase } from '../db/cases.js';
import { getSettings } from '../db/settings.js';
import { formatDuration } from './duration.js';
import { retryWithBackoff } from './backoff.js';
import { MAX_EMBED_FIELD_LENGTH } from './constants.js';

/** Embed field values must be non-empty and at most 1024 chars or the API rejects the embed. */
function embedFieldValue(text: string | null | undefined, fallback: string): string {
  const trimmed = (text ?? '').trim();
  return (trimmed || fallback).slice(0, MAX_EMBED_FIELD_LENGTH);
}

/** Escapes Discord user/role/channel mention syntax to prevent injection in embed fields. */
function escapeMentions(text: string): string {
  return text.replace(/<@!?(\d+)>|<#(\d+)>|<@&(\d+)>/g, '[$1$2$3]');
}

/** Returns the full message, fetching it when partial. Null when a partial message cannot be fetched. */
async function fetchFullMessage(message: Message | PartialMessage): Promise<Message | null> {
  if (!message.partial) return message;
  try {
    return await message.fetch();
  } catch {
    return null;
  }
}

/** Resolves the guild's configured mod log channel, or null when unset/unusable. */
async function resolveModlogChannel(ctx: AppContext, guild: Guild): Promise<SendableChannels | null> {
  const settings = getSettings(ctx, guild.id);
  if (!settings.modlogChannelId) return null;
  const channel = await guild.channels.fetch(settings.modlogChannelId).catch(() => null);
  if (!channel || !channel.isSendable()) return null;
  return channel;
}

/** Resolves the guild's configured message log channel, or null when unset/disabled/unusable. */
async function resolveMessageLogChannel(ctx: AppContext, guild: Guild): Promise<SendableChannels | null> {
  const settings = getSettings(ctx, guild.id);
  if (!settings.messageLogEnabled || !settings.messageLogChannelId) return null;
  const channel = await guild.channels.fetch(settings.messageLogChannelId).catch(() => null);
  if (!channel || !channel.isSendable()) return null;
  return channel;
}

/** Posts a "message deleted" embed to the message log. Never throws. */
export async function postMessageDeleteLog(
  ctx: AppContext,
  guild: Guild,
  message: Message | PartialMessage,
): Promise<void> {
  try {
    const channel = await resolveMessageLogChannel(ctx, guild);
    if (!channel) return;
    const full = await fetchFullMessage(message);
    const authorId = full?.author?.id ?? message.author?.id ?? 'unknown';
    const embed = new EmbedBuilder()
      .setColor(0xed4245)
      .setTitle('Message deleted')
      .addFields(
        { name: 'Author', value: authorId === 'unknown' ? 'Unknown user' : `<@${authorId}>`, inline: true },
        { name: 'Channel', value: `<#${message.channelId}>`, inline: true },
        { name: 'Content', value: escapeMentions(embedFieldValue(full?.content, '[Content unavailable]')), inline: false },
      );
    await retryWithBackoff(async () => channel.send({ embeds: [embed] }));
  } catch (error) {
    console.error(`modlog message-delete log failed in guild ${guild.id}:`, error);
  }
}

/**
 * Posts a "message edited" embed to the message log. Only fires when content actually changed. Never throws.
 *
 * Cache-recovery limits: when a message is partial, its `content` may be missing, so both messages are
 * fetched from the API before comparing. If the new message cannot be recovered, we cannot verify that
 * content changed, so we skip instead of logging unreliable data. If only the old message cannot be
 * recovered, we still log, marking its content as unavailable rather than presenting anything as original.
 */
export async function postMessageEditLog(
  ctx: AppContext,
  guild: Guild,
  oldMessage: Message | PartialMessage,
  newMessage: Message | PartialMessage,
): Promise<void> {
  try {
    const channel = await resolveMessageLogChannel(ctx, guild);
    if (!channel) return;
    const fullNew = await fetchFullMessage(newMessage);
    if (!fullNew) return;
    const fullOld = await fetchFullMessage(oldMessage);
    if (fullOld && fullOld.content === fullNew.content) return;
    const authorId = fullNew.author?.id ?? 'unknown';
    const embed = new EmbedBuilder()
      .setColor(0xfee75c)
      .setTitle('Message edited')
      .addFields(
        { name: 'Author', value: authorId === 'unknown' ? 'Unknown user' : `<@${authorId}>`, inline: true },
        { name: 'Channel', value: `<#${newMessage.channelId}>`, inline: true },
        { name: 'Before', value: escapeMentions(embedFieldValue(fullOld?.content, '[Content unavailable]')), inline: false },
        { name: 'After', value: escapeMentions(embedFieldValue(fullNew.content, '[Content unavailable]')), inline: false },
      );
    if (fullNew.url) {
      embed.addFields({ name: 'Jump to message', value: `[Click here](${fullNew.url})`, inline: true });
    }
    await retryWithBackoff(async () => channel.send({ embeds: [embed] }));
  } catch (error) {
    console.error(`modlog message-edit log failed in guild ${guild.id}:`, error);
  }
}

/** Posts a case embed to the mod log. Never throws: logging failures must not break moderation. Retries Discord API errors with backoff. */
export async function postCaseLog(ctx: AppContext, guild: Guild, caseId: number): Promise<void> {
  try {
    const row = getCase(ctx, guild.id, caseId);
    if (!row) return;
    const channel = await resolveModlogChannel(ctx, guild);
    if (!channel) return;
    const embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setTitle(`Case #${row.id}: ${row.type}`)
      .addFields(
        { name: 'User', value: `<@${row.user_id}>`, inline: true },
        { name: 'Moderator', value: `<@${row.moderator_id}>`, inline: true },
        { name: 'Reason', value: escapeMentions(embedFieldValue(row.reason, 'No reason given')), inline: false },
      );
    if (row.duration_s !== null) {
      embed.addFields({ name: 'Duration', value: formatDuration(row.duration_s), inline: true });
    }
    await retryWithBackoff(async () => channel.send({ embeds: [embed] }));
  } catch (error) {
    console.error(`modlog case #${caseId} failed in guild ${guild.id}:`, error);
  }
}

/** Posts a "member joined" embed to the mod log. Never throws. */
export async function postJoinLog(ctx: AppContext, guild: Guild, member: GuildMember): Promise<void> {
  try {
    const channel = await resolveModlogChannel(ctx, guild);
    if (!channel) return;
    const embed = new EmbedBuilder()
      .setColor(0x57f287)
      .setTitle('Member joined')
      .setDescription(`<@${member.id}> (${member.displayName})`)
      .addFields({
        name: 'Account created',
        value: `<t:${Math.floor(member.user.createdTimestamp / 1000)}:R>`,
        inline: true,
      });
    await retryWithBackoff(async () => channel.send({ embeds: [embed] }));
  } catch (error) {
    console.error(`modlog join log failed in guild ${guild.id}:`, error);
  }
}

/** Posts a "member left" embed to the mod log. Never throws. */
export async function postLeaveLog(
  ctx: AppContext,
  guild: Guild,
  member: GuildMember | PartialGuildMember,
): Promise<void> {
  try {
    const channel = await resolveModlogChannel(ctx, guild);
    if (!channel) return;
    const embed = new EmbedBuilder()
      .setColor(0xed4245)
      .setTitle('Member left')
      .setDescription(`<@${member.id}>`);
    await retryWithBackoff(async () => channel.send({ embeds: [embed] }));
  } catch (error) {
    console.error(`modlog leave log failed in guild ${guild.id}:`, error);
  }
}