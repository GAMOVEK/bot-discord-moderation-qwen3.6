import { PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { checkCanActOn } from '../lib/guards.js';
import type { BotCommand } from './types.js';
import { fetchMember, requireGuild, safeReply, sendModlog } from './shared.js';

const builder = new SlashCommandBuilder()
  .setName('warn')
  .setDescription('Avertir un membre')
  .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
  .setDMPermission(false)
  .addUserOption(option =>
    option.setName('membre').setDescription('Le membre à avertir').setRequired(true),
  )
  .addStringOption(option =>
    option
      .setName('raison')
      .setDescription("La raison de l'avertissement")
      .setRequired(true)
      .setMinLength(1)
      .setMaxLength(500),
  );

export const warnCommand: BotCommand = {
  builder,
  async execute(interaction, deps): Promise<void> {
    const guild = await requireGuild(interaction);
    if (guild === null) return;

    const targetUser = interaction.options.getUser('membre', true);
    const reason = interaction.options.getString('raison', true);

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

    const refusal = checkCanActOn(
      { id: executor.id, topRolePosition: executor.roles.highest.position },
      { id: target.id, topRolePosition: target.roles.highest.position },
    );
    if (refusal !== null) {
      await safeReply(interaction, refusal);
      return;
    }

    const caseRecord = deps.store.addCase({
      guildId: guild.id,
      type: 'warn',
      userId: target.id,
      moderatorId: executor.id,
      reason,
    });

    await sendModlog(guild, deps.store, {
      kind: 'warn',
      target: { id: target.id, displayName: target.displayName },
      actor: { id: executor.id, displayName: executor.displayName },
      reason,
      caseId: caseRecord.id,
      occurredAt: new Date(caseRecord.createdAt),
    });

    await safeReply(interaction, `✅ ${target.displayName} a été averti (cas #${caseRecord.id}).\nRaison : ${reason}`);
  },
};