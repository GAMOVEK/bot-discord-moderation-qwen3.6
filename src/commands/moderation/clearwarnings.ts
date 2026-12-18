import { InteractionContextType, PermissionFlagsBits, SlashCommandBuilder, type GuildMember } from 'discord.js';
import type { AppContext } from '../../context.js';
import { clearWarnings, createCase } from '../../db/cases.js';
import { postCaseLog } from '../../lib/modlog.js';
import { checkBotPermissions, checkHierarchy, checkTarget } from '../../lib/permissions.js';
import type { SlashCommand } from '../types.js';

export function createClearWarningsCommand(ctx: AppContext): SlashCommand {
  const data = new SlashCommandBuilder()
    .setName('clearwarnings')
    .setDescription("Clear a member's active warnings")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts([InteractionContextType.Guild])
    .addUserOption((option) => option.setName('member').setDescription('Member whose warnings are cleared').setRequired(true));

  return {
    data,
    async execute(interaction) {
      try {
        if (!interaction.inCachedGuild()) {
          await interaction.reply({ content: 'This command can only be used in a server.', ephemeral: true });
          return;
        }
        const member = interaction.options.getMember('member') as GuildMember;
        if (!member) {
          await interaction.reply({ content: 'Could not resolve the member.', ephemeral: true });
          return;
        }
        const targetCheck = checkTarget(member, interaction.guild.members.me!.id, interaction.guild.ownerId);
        if (!targetCheck.ok) {
          await interaction.reply({ content: targetCheck.reason, ephemeral: true });
          return;
        }
        const moderator = interaction.member;
        const hierarchyCheck = checkHierarchy(interaction.guild, member, moderator);
        if (!hierarchyCheck.ok) {
          await interaction.reply({ content: hierarchyCheck.reason, ephemeral: true });
          return;
        }
        const cleared = clearWarnings(ctx, interaction.guild.id, member.id);
        const moderatorId = interaction.guild.members.me?.user.id ?? '0';
        const caseId = createCase(ctx, {
          guildId: interaction.guild.id,
          type: 'clear',
          userId: member.id,
          moderatorId,
          reason: `Cleared ${cleared} active warning(s)`,
        });
        await postCaseLog(ctx, interaction.guild, caseId);
        await interaction.reply(`Cleared ${cleared} active warning(s) for ${member.user.tag}.`);
      } catch (error) {
        console.error('clearwarnings command failed:', error);
        const content = 'Could not clear warnings.';
        if (interaction.replied || interaction.deferred) {
          await interaction.followUp({ content, ephemeral: true });
        } else {
          await interaction.reply({ content, ephemeral: true });
        }
      }
    },
  };
}