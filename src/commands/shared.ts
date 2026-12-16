import { MessageFlags, TextChannel } from 'discord.js';
import type {
  ChatInputCommandInteraction,
  Guild,
  GuildMember,
  InteractionReplyOptions,
} from 'discord.js';
export { sendModlog } from '../lib/modlog.js';

/** Reply ephemerally; fall back to followUp when the interaction was already answered. */
export async function safeReply(interaction: ChatInputCommandInteraction, content: string): Promise<void> {
  const payload: InteractionReplyOptions = { content, flags: MessageFlags.Ephemeral };
  if (interaction.replied || interaction.deferred) {
    await interaction.followUp(payload);
  } else {
    await interaction.reply(payload);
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