import { ChannelType, EmbedBuilder, Guild, TextChannel } from 'discord.js';
import { ModerationStore } from './db.js';
import { discordTimestamp, escapeMarkdown, truncate } from './format.js';

export type ModlogKind =
  | 'warn'
  | 'timeout'
  | 'kick'
  | 'ban'
  | 'unban'
  | 'automod_timeout'
  | 'join'
  | 'leave';

export interface ModlogActor {
  id: string;
  displayName: string;
}

export interface ModlogInput {
  kind: ModlogKind;
  target: ModlogActor;
  /** The moderator; null for joins/leaves where no moderator is involved. */
  actor: ModlogActor | null;
  reason: string | null;
  caseId: number | null;
  occurredAt: Date;
}

const KIND_META: Record<ModlogKind, { title: string; color: number }> = {
  warn: { title: '⚠️ Avertissement', color: 0xf1c40f },
  timeout: { title: '⏳ Timeout', color: 0xe67e22 },
  kick: { title: '👞 Expulsion', color: 0xe74c3c },
  ban: { title: '🔨 Bannissement', color: 0xc0392b },
  unban: { title: '✅ Débannissement', color: 0x2ecc71 },
  automod_timeout: { title: '🤖 Timeout automatique (anti-spam)', color: 0xd35400 },
  join: { title: '📥 Nouveau membre', color: 0x2ecc71 },
  leave: { title: '📤 Départ du serveur', color: 0x95a5a6 },
};

const MAX_REASON_LENGTH = 500;

/** Build the French moderation-log embed for one event. */
export function buildModlogEmbed(input: ModlogInput): EmbedBuilder {
  const meta = KIND_META[input.kind];
  // Display names are user-controlled: escape them so a crafted name cannot forge
  // formatting or inject links/mentions into the shared moderation-log channel.
  const lines: string[] = [`**Membre :** ${escapeMarkdown(input.target.displayName)} (${input.target.id})`];
  if (input.actor !== null) {
    lines.push(`**Modérateur :** ${escapeMarkdown(input.actor.displayName)} (${input.actor.id})`);
  }
  if (input.reason !== null && input.reason !== '') {
    lines.push(`**Raison :** ${escapeMarkdown(truncate(input.reason, MAX_REASON_LENGTH))}`);
  }
  if (input.caseId !== null) {
    lines.push(`**Cas :** #${input.caseId}`);
  }
  lines.push(discordTimestamp(input.occurredAt, 'F'));

  return new EmbedBuilder()
    .setTitle(meta.title)
    .setColor(meta.color)
    .setDescription(lines.join('\n'))
    .setTimestamp(input.occurredAt);
}

/**
 * Resolve the moderation log channel of a guild: the configured one when set and
 * still a usable text channel, otherwise the guild's system channel.
 */
export function resolveModlogChannel(guild: Guild, store: ModerationStore): TextChannel | null {
  const configuredId = store.getModlogChannel(guild.id);
  if (configuredId !== null) {
    const channel = guild.channels.cache.get(configuredId);
    if (channel !== null && channel !== undefined && channel.type === ChannelType.GuildText) {
      return channel;
    }
  }
  return guild.systemChannel;
}

/** Send the moderation-log embed to the configured channel; failures are logged, not thrown. */
export async function sendModlog(guild: Guild, store: ModerationStore, input: ModlogInput): Promise<void> {
  const channel = resolveModlogChannel(guild, store);
  if (channel === null) return;
  try {
    await channel.send({ embeds: [buildModlogEmbed(input)] });
  } catch (error) {
    console.error('Could not send the moderation log message:', error);
  }
}