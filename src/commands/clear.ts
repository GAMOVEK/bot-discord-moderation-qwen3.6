import { PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { LIMITS } from '../config.js';
import { purgeMessages } from '../lib/messages.js';
import type { BotCommand } from './types.js';
import { requireGuild, requireTextChannel, safeReply } from './shared.js';

const DEFAULT_COUNT = 50;

const builder = new SlashCommandBuilder()
  .setName('clear')
  .setDescription('Supprimer les messages récents du salon')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
  .setDMPermission(false)
  .addIntegerOption(option =>
    option
      .setName('nombre')
      .setDescription(`Nombre de messages récents à supprimer (1-${LIMITS.maxBulkDelete}, défaut ${DEFAULT_COUNT})`)
      .setMinValue(1)
      .setMaxValue(LIMITS.maxBulkDelete)
      .setRequired(false),
  );

export const clearCommand: BotCommand = {
  builder,
  async execute(interaction): Promise<void> {
    const guild = await requireGuild(interaction);
    if (guild === null) return;

    const channel = await requireTextChannel(interaction);
    if (channel === null) return;

    const count = interaction.options.getInteger('nombre') ?? DEFAULT_COUNT;
    const result = await purgeMessages(channel, { limit: count });

    await safeReply(
      interaction,
      `🧹 ${result.deleted} message(s) supprimé(s) sur ${result.fetched} message(s) examinés.`,
    );
  },
};