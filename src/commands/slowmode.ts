import { PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { LIMITS } from '../config.js';
import type { BotCommand } from './types.js';
import {
  normalizeReason,
  requireBotChannelPermissions,
  requireChannelPermission,
  requireGuild,
  requireTextChannel,
  safeReply,
} from './shared.js';

const builder = new SlashCommandBuilder()
  .setName('slowmode')
  .setDescription("Régler le slowmode d'un salon texte")
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
  .setDMPermission(false)
  .addIntegerOption(option =>
    option
      .setName('secondes')
      .setDescription(`Délai minimum entre deux messages, en secondes (0-${LIMITS.maxSlowmodeSeconds})`)
      .setRequired(true)
      .setMinValue(0)
      .setMaxValue(LIMITS.maxSlowmodeSeconds),
  )
  .addStringOption(option =>
    option
      .setName('raison')
      .setDescription('La raison du changement de slowmode')
      .setMinLength(1)
      .setMaxLength(500),
  );

export const slowmodeCommand: BotCommand = {
  builder,
  requiredMemberPermission: PermissionFlagsBits.ManageChannels,
  async execute(interaction): Promise<void> {
    const guild = await requireGuild(interaction);
    if (guild === null) return;

    const channel = await requireTextChannel(interaction);
    if (channel === null) return;
    if (!(await requireChannelPermission(interaction, channel, PermissionFlagsBits.ManageChannels))) return;
    if (
      !(await requireBotChannelPermissions(
        interaction,
        channel,
        [PermissionFlagsBits.ManageChannels],
        'Je ne peux pas régler le slowmode de ce salon : vérifie mes permissions (Gérer les salons).',
      ))
    ) {
      return;
    }

    const seconds = interaction.options.getInteger('secondes', true);
    const reason = normalizeReason(interaction.options.getString('raison'));

    await channel.setRateLimitPerUser(seconds, reason ?? undefined);

    if (seconds === 0) {
      await safeReply(interaction, '🐌 Le slowmode a été désactivé.');
    } else {
      await safeReply(interaction, `🐌 Slowmode réglé à ${seconds} seconde(s) par message.`);
    }
  },
};
