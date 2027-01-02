import { DiscordAPIError, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import type { Guild, GuildBan } from 'discord.js';
import { escapeMarkdown } from '../lib/format.js';
import type { BotCommand } from './types.js';
import { fetchMember, normalizeReason, requireGuild, safeReply, sendModlog } from './shared.js';

const builder = new SlashCommandBuilder()
  .setName('unban')
  .setDescription('Débannir un utilisateur')
  .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
  .setDMPermission(false)
  .addStringOption(option =>
    option
      .setName('user_id')
      .setDescription("L'identifiant (snowflake) de l'utilisateur à débannir")
      .setRequired(true)
      .setMinLength(15)
      .setMaxLength(25),
  )
  .addStringOption(option =>
    option
      .setName('raison')
      .setDescription('La raison du débannissement')
      .setMinLength(1)
      .setMaxLength(500),
  );

const SNOWFLAKE_PATTERN = /^\d{15,25}$/;
const UNKNOWN_BAN_CODE = 10026;

/** Fetch one ban; only "Unknown Ban" means the user is not banned, other errors must surface. */
async function fetchBan(guild: Guild, userId: string): Promise<GuildBan | null> {
  try {
    return await guild.bans.fetch(userId);
  } catch (error) {
    if (error instanceof DiscordAPIError && Number(error.code) === UNKNOWN_BAN_CODE) return null;
    throw error;
  }
}

export const unbanCommand: BotCommand = {
  builder,
  requiredMemberPermission: PermissionFlagsBits.BanMembers,
  async execute(interaction, deps): Promise<void> {
    const guild = await requireGuild(interaction);
    if (guild === null) return;

    const userId = interaction.options.getString('user_id', true);
    const reason = normalizeReason(interaction.options.getString('raison'));

    if (!SNOWFLAKE_PATTERN.test(userId)) {
      await safeReply(interaction, "L'identifiant fourni n'est pas un snowflake valide.");
      return;
    }

    const ban = await fetchBan(guild, userId);
    if (ban === null) {
      await safeReply(interaction, 'Aucun bannissement ne correspond à cet identifiant.');
      return;
    }

    const executor = await fetchMember(guild, interaction.user.id);
    const moderatorId = executor?.id ?? interaction.user.id;

    await guild.bans.remove(ban.user, reason ?? undefined);

    const caseRecord = deps.store.addCase({
      guildId: guild.id,
      type: 'unban',
      userId: ban.user.id,
      moderatorId,
      reason,
    });

    await sendModlog(guild, deps.store, {
      kind: 'unban',
      target: { id: ban.user.id, displayName: ban.user.displayName },
      actor: executor === null ? null : { id: executor.id, displayName: executor.displayName },
      reason,
      caseId: caseRecord.id,
      occurredAt: new Date(caseRecord.createdAt),
    });

    await safeReply(interaction, `✅ ${escapeMarkdown(ban.user.displayName)} (${ban.user.id}) a été débanni.`);
  },
};
