import { EmbedBuilder, MessageFlags, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { discordTimestamp } from '../lib/format.js';
import type { BotCommand } from './types.js';
import { requireGuild, safeReply } from './shared.js';

const builder = new SlashCommandBuilder()
  .setName('warnings')
  .setDescription("Afficher les avertissements d'un membre")
  .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
  .setDMPermission(false)
  .addUserOption(option =>
    option.setName('membre').setDescription('Le membre concerné').setRequired(true),
  );

export const warningsCommand: BotCommand = {
  builder,
  async execute(interaction, deps): Promise<void> {
    const guild = await requireGuild(interaction);
    if (guild === null) return;

    const user = interaction.options.getUser('membre', true);
    const cases = deps.store.listCases(guild.id, user.id).filter(caseRecord => caseRecord.type === 'warn');

    if (cases.length === 0) {
      await safeReply(interaction, `${user.displayName} n'a aucun avertissement.`);
      return;
    }

    const total = deps.store.countCases(guild.id, user.id, 'warn');
    const lines = cases.map(caseRecord => {
      const when = discordTimestamp(new Date(caseRecord.createdAt));
      const suffix = caseRecord.reason === null ? '' : ` — ${caseRecord.reason}`;
      return `**#${caseRecord.id}** — ${when}${suffix}`;
    });

    const embed = new EmbedBuilder()
      .setTitle(`Avertissements de ${user.displayName}`)
      .setColor(0xf1c40f)
      .setDescription(lines.join('\n'))
      .setFooter({ text: `${total} avertissement(s) au total` });

    await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
  },
};