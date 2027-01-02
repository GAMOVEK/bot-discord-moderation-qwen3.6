import { PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { LIMITS } from '../config.js';
import { escapeMarkdown } from '../lib/format.js';
import { purgeMessages } from '../lib/messages.js';
import type { BotCommand } from './types.js';
import {
  requireBotChannelPermissions,
  requireChannelPermission,
  requireGuild,
  requireTextChannel,
  safeReply,
} from './shared.js';

const DEFAULT_COUNT = 50;

const builder = new SlashCommandBuilder()
  .setName('purge')
  .setDescription('Supprimer les messages récents d\'un salon, éventuellement ceux d\'un seul membre')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
  .setDMPermission(false)
  .addUserOption(option =>
    option
      .setName('membre')
      .setDescription('Ne supprimer que les messages de ce membre')
      .setRequired(false),
  )
  .addIntegerOption(option =>
    option
      .setName('nombre')
      .setDescription(`Nombre de messages récents à examiner (1-${LIMITS.maxBulkDelete}, défaut ${DEFAULT_COUNT})`)
      .setMinValue(1)
      .setMaxValue(LIMITS.maxBulkDelete)
      .setRequired(false),
  );

export const purgeCommand: BotCommand = {
  builder,
  requiredMemberPermission: PermissionFlagsBits.ManageMessages,
  async execute(interaction): Promise<void> {
    const guild = await requireGuild(interaction);
    if (guild === null) return;

    const channel = await requireTextChannel(interaction);
    if (channel === null) return;
    if (!(await requireChannelPermission(interaction, channel, PermissionFlagsBits.ManageMessages))) return;
    if (
      !(await requireBotChannelPermissions(
        interaction,
        channel,
        [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.ManageMessages,
        ],
        'Je ne peux pas supprimer les messages de ce salon : vérifie mes permissions (Voir le salon, Historique des messages, Gérer les messages).',
      ))
    ) {
      return;
    }

    const member = interaction.options.getUser('membre');
    const count = interaction.options.getInteger('nombre') ?? DEFAULT_COUNT;

    const result = await purgeMessages(channel, {
      limit: count,
      authorId: member?.id,
    });

    const scope = member === null ? '' : ` de ${escapeMarkdown(member.displayName)}`;
    const lines = [`🧹 ${result.deleted} message(s) supprimé(s${scope}) sur ${result.fetched} message(s) examinés.`];
    if (result.skippedPinned > 0) {
      lines.push(`${result.skippedPinned} message(s) épinglé(s) conservé(s).`);
    }
    await safeReply(interaction, lines.join('\n'));
  },
};
