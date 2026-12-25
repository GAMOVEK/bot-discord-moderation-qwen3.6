import { EmbedBuilder, type Guild, type GuildMember, type PartialGuildMember, type SendableChannels } from 'discord.js';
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

/** Resolves the guild's configured mod log channel, or null when unset/unusable. */
async function resolveModlogChannel(ctx: AppContext, guild: Guild): Promise<SendableChannels | null> {
  const settings = getSettings(ctx, guild.id);
  if (!settings.modlogChannelId) return null;
  const channel = await guild.channels.fetch(settings.modlogChannelId).catch(() => null);
  if (!channel || !channel.isSendable()) return null;
  return channel;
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