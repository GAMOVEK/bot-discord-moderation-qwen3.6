import { PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { escapeMarkdown } from '../lib/format.js';
import { checkCanActOn } from '../lib/guards.js';
import type { BotCommand } from './types.js';
import { fetchMember, normalizeReason, requireGuild, safeReply, sendModlog, toMemberInfo } from './shared.js';

const builder = new SlashCommandBuilder()
  .setName('kick')
  .setDescription('Expulser un membre du serveur')
  .setDefaultMemberPermissions(PermissionFlagsBits.KickMembers)
  .setDMPermission(false)
  .addUserOption(option =>
    option.setName('membre').setDescription('Le membre à expulser').setRequired(true),
  )
  .addStringOption(option =>
    option
      .setName('raison')
      .setDescription("La raison de l'expulsion")
      .setMinLength(1)
      .setMaxLength(500),
  );

export const kickCommand: BotCommand = {
  builder,
  requiredMemberPermission: PermissionFlagsBits.KickMembers,
  async execute(interaction, deps): Promise<void> {
    const guild = await requireGuild(interaction);
    if (guild === null) return;

    const targetUser = interaction.options.getUser('membre', true);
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

    if (!target.kickable) {
      await safeReply(
        interaction,
        `Je ne peux pas expulser ${escapeMarkdown(target.displayName)} : vérifie mes permissions et la hiérarchie des rôles.`,
      );
      return;
    }

    await target.kick(reason ?? undefined);

    const caseRecord = deps.store.addCase({
      guildId: guild.id,
      type: 'kick',
      userId: target.id,
      moderatorId: executor.id,
      reason,
    });

    await sendModlog(guild, deps.store, {
      kind: 'kick',
      target: { id: target.id, displayName: target.displayName },
      actor: { id: executor.id, displayName: executor.displayName },
      reason,
      caseId: caseRecord.id,
      occurredAt: new Date(caseRecord.createdAt),
    });

    await safeReply(interaction, `✅ ${escapeMarkdown(target.displayName)} a été expulsé du serveur.`);
  },
};
