import { PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { LIMITS } from '../config.js';
import { escapeMarkdown } from '../lib/format.js';
import { checkCanActOn } from '../lib/guards.js';
import type { BotCommand } from './types.js';
import { fetchMember, normalizeReason, requireGuild, safeReply, sendModlog, toMemberInfo } from './shared.js';

const builder = new SlashCommandBuilder()
  .setName('ban')
  .setDescription('Bannir un membre du serveur')
  .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
  .setDMPermission(false)
  .addUserOption(option =>
    option.setName('membre').setDescription('Le membre à bannir').setRequired(true),
  )
  .addStringOption(option =>
    option
      .setName('raison')
      .setDescription('La raison du bannissement')
      .setMinLength(1)
      .setMaxLength(500),
  )
  .addIntegerOption(option =>
    option
      .setName('jours_de_messages')
      .setDescription('Supprimer les messages du membre sur les N derniers jours')
      .setMinValue(0)
      .setMaxValue(LIMITS.maxBanDeleteDays),
  );

const SECONDS_PER_DAY = 86_400;

export const banCommand: BotCommand = {
  builder,
  requiredMemberPermission: PermissionFlagsBits.BanMembers,
  async execute(interaction, deps): Promise<void> {
    const guild = await requireGuild(interaction);
    if (guild === null) return;

    const targetUser = interaction.options.getUser('membre', true);
    const reason = normalizeReason(interaction.options.getString('raison'));
    const deleteDays = interaction.options.getInteger('jours_de_messages') ?? 0;

    const target = await fetchMember(guild, targetUser.id);
    if (target === null) {
      await safeReply(interaction, 'Ce membre est introuvable sur ce serveur.');
      return;
    }

    const executor = await fetchMember(guild, interaction.user.id);
    if (executor === null) {
      await safeReply(interaction, 'Impossible de vérifier tes rôles : réessaie plus tard.');
      return;
    }

    const refusal = checkCanActOn(toMemberInfo(executor, guild), toMemberInfo(target, guild));
    if (refusal !== null) {
      await safeReply(interaction, refusal);
      return;
    }

    if (!target.bannable) {
      await safeReply(
        interaction,
        `Je ne peux pas bannir ${escapeMarkdown(target.displayName)} : vérifie mes permissions et la hiérarchie des rôles.`,
      );
      return;
    }

    await guild.members.ban(targetUser, {
      deleteMessageSeconds: deleteDays * SECONDS_PER_DAY,
      reason: reason ?? undefined,
    });

    const caseRecord = deps.store.addCase({
      guildId: guild.id,
      type: 'ban',
      userId: target.id,
      moderatorId: executor.id,
      reason,
    });

    await sendModlog(guild, deps.store, {
      kind: 'ban',
      target: { id: target.id, displayName: target.displayName },
      actor: { id: executor.id, displayName: executor.displayName },
      reason,
      caseId: caseRecord.id,
      occurredAt: new Date(caseRecord.createdAt),
    });

    await safeReply(interaction, `✅ ${escapeMarkdown(target.displayName)} a été banni du serveur.`);
  },
};
