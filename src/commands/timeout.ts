import { PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { LIMITS } from '../config.js';
import { escapeMarkdown, formatDuration } from '../lib/format.js';
import { checkCanActOn } from '../lib/guards.js';
import type { BotCommand } from './types.js';
import { fetchMember, normalizeReason, requireGuild, safeReply, sendModlog, toMemberInfo } from './shared.js';

const builder = new SlashCommandBuilder()
  .setName('timeout')
  .setDescription('Mettre un membre en timeout')
  .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
  .setDMPermission(false)
  .addUserOption(option =>
    option.setName('membre').setDescription('Le membre à timeout').setRequired(true),
  )
  .addIntegerOption(option =>
    option
      .setName('minutes')
      .setDescription('Durée du timeout en minutes')
      .setRequired(true)
      .setMinValue(1)
      .setMaxValue(LIMITS.maxTimeoutMinutes),
  )
  .addStringOption(option =>
    option
      .setName('raison')
      .setDescription('La raison du timeout')
      .setMinLength(1)
      .setMaxLength(500),
  );

export const timeoutCommand: BotCommand = {
  builder,
  requiredMemberPermission: PermissionFlagsBits.ModerateMembers,
  async execute(interaction, deps): Promise<void> {
    const guild = await requireGuild(interaction);
    if (guild === null) return;

    const targetUser = interaction.options.getUser('membre', true);
    const minutes = interaction.options.getInteger('minutes', true);
    const reason = normalizeReason(interaction.options.getString('raison'));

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

    if (!target.moderatable) {
      await safeReply(
        interaction,
        `Je ne peux pas timeout ${escapeMarkdown(target.displayName)} : vérifie mes permissions et la hiérarchie des rôles.`,
      );
      return;
    }

    const durationMs = minutes * 60_000;
    await target.timeout(durationMs, reason ?? undefined);

    const caseRecord = deps.store.addCase({
      guildId: guild.id,
      type: 'timeout',
      userId: target.id,
      moderatorId: executor.id,
      reason,
    });

    await sendModlog(guild, deps.store, {
      kind: 'timeout',
      target: { id: target.id, displayName: target.displayName },
      actor: { id: executor.id, displayName: executor.displayName },
      reason,
      caseId: caseRecord.id,
      occurredAt: new Date(caseRecord.createdAt),
    });

    await safeReply(
      interaction,
      `✅ ${escapeMarkdown(target.displayName)} est maintenant en timeout pendant ${formatDuration(durationMs)}.`,
    );
  },
};
