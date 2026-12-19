import { InteractionContextType, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import type { AppContext } from '../../context.js';
import {
  AUTOMOD_ACTIONS,
  getSettings,
  updateSettings,
  type AntiLinksSettings,
  type AntiMentionsSettings,
  type AntiRaidSettings,
  type AntiSpamSettings,
  type AutoModAction,
} from '../../db/settings.js';
import { MAX_TIMEOUT_SECONDS, formatDuration, parseDuration } from '../../lib/duration.js';
import type { SlashCommand } from '../types.js';

const ACTION_CHOICES = AUTOMOD_ACTIONS.map((action) => ({ name: action, value: action }));

function parseAction(value: string): AutoModAction | null {
  return AUTOMOD_ACTIONS.find((action) => action === value) ?? null;
}

function ruleState(enabled: boolean, action: AutoModAction, extra: string): string {
  return `${enabled ? 'enabled' : 'disabled'}${extra ? ` — ${extra}` : ''} → ${action}`;
}

export function createAutoModCommand(ctx: AppContext): SlashCommand {
  const data = new SlashCommandBuilder()
    .setName('automod')
    .setDescription('Configure auto-moderation')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts([InteractionContextType.Guild])
    .addSubcommand((sub) => sub.setName('status').setDescription('Show the current auto-moderation settings'))
    .addSubcommand((sub) =>
      sub
        .setName('toggle')
        .setDescription('Enable or disable auto-moderation')
        .addBooleanOption((option) => option.setName('enabled').setDescription('Turn auto-moderation on or off').setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName('spam')
        .setDescription('Configure anti-spam')
        .addBooleanOption((option) => option.setName('enabled').setDescription('Enable or disable anti-spam'))
        .addIntegerOption((option) =>
          option.setName('max').setDescription('Max messages allowed in the window').setMinValue(2).setMaxValue(20),
        )
        .addIntegerOption((option) =>
          option.setName('window').setDescription('Window length in seconds').setMinValue(1).setMaxValue(300),
        )
        .addStringOption((option) =>
          option.setName('action').setDescription('Action when the rule triggers').addChoices(...ACTION_CHOICES),
        )
        .addStringOption((option) =>
          option.setName('duration').setDescription('Timeout duration when action is timeout, e.g. 10m'),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('links')
        .setDescription('Configure anti-links')
        .addBooleanOption((option) => option.setName('enabled').setDescription('Enable or disable anti-links'))
        .addStringOption((option) =>
          option.setName('action').setDescription('Action when the rule triggers').addChoices(...ACTION_CHOICES),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('mentions')
        .setDescription('Configure anti-mentions')
        .addBooleanOption((option) => option.setName('enabled').setDescription('Enable or disable anti-mentions'))
        .addIntegerOption((option) =>
          option.setName('max').setDescription('Max mentions allowed per message').setMinValue(2).setMaxValue(50),
        )
        .addStringOption((option) =>
          option.setName('action').setDescription('Action when the rule triggers').addChoices(...ACTION_CHOICES),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('raid')
        .setDescription('Configure anti-raid')
        .addBooleanOption((option) => option.setName('enabled').setDescription('Enable or disable anti-raid'))
        .addIntegerOption((option) =>
          option.setName('joins_per_min').setDescription('Joins per minute before raid mode').setMinValue(1).setMaxValue(100),
        )
        .addStringOption((option) =>
          option.setName('action').setDescription('Action when the rule triggers').addChoices(...ACTION_CHOICES),
        ),
    );

  return {
    data,
    async execute(interaction) {
      try {
        if (!interaction.inCachedGuild()) {
          await interaction.reply({ content: 'This command can only be used in a server.', ephemeral: true });
          return;
        }
        const guildId = interaction.guild.id;
        const sub = interaction.options.getSubcommand(true);

        if (sub === 'status') {
          const s = getSettings(ctx, guildId);
          const lines = [
            `**Auto-moderation:** ${s.automodEnabled ? 'enabled' : 'disabled'}`,
            `**Anti-spam:** ${ruleState(s.antiSpam.enabled, s.antiSpam.action, `${s.antiSpam.max} msgs / ${formatDuration(s.antiSpam.windowS)}${s.antiSpam.action === 'timeout' ? ` of ${formatDuration(s.antiSpam.durationS)}` : ''}`)}`,
            `**Anti-links:** ${ruleState(s.antiLinks.enabled, s.antiLinks.action, '')}`,
            `**Anti-mentions:** ${ruleState(s.antiMentions.enabled, s.antiMentions.action, `max ${s.antiMentions.max}`)}`,
            `**Anti-raid:** ${ruleState(s.antiRaid.enabled, s.antiRaid.action, `${s.antiRaid.joinsPerMin} joins/min`)}`,
          ];
          await interaction.reply(lines.join('\n'));
          return;
        }

        if (sub === 'toggle') {
          const enabled = interaction.options.getBoolean('enabled', true);
          updateSettings(ctx, guildId, { automodEnabled: enabled });
          await interaction.reply(`Auto-moderation is now ${enabled ? 'enabled' : 'disabled'}.`);
          return;
        }

        const enabled = interaction.options.getBoolean('enabled');
        const actionRaw = interaction.options.getString('action');
        const action = actionRaw === null ? null : parseAction(actionRaw);
        if (actionRaw !== null && action === null) {
          await interaction.reply({ content: `Invalid action. Use one of: ${AUTOMOD_ACTIONS.join(', ')}.`, ephemeral: true });
          return;
        }

        if (sub === 'spam') {
          const max = interaction.options.getInteger('max');
          const window = interaction.options.getInteger('window');
          const durationRaw = interaction.options.getString('duration');
          if (enabled === null && max === null && window === null && action === null && durationRaw === null) {
            await interaction.reply({ content: 'Specify at least one option to change.', ephemeral: true });
            return;
          }
          let durationS: number | undefined;
          if (durationRaw !== null) {
            const seconds = parseDuration(durationRaw);
            if (seconds === null) {
              await interaction.reply({ content: 'Invalid duration. Use formats like 30s, 10m, 2h, 1d.', ephemeral: true });
              return;
            }
            // Discord rejects timeouts longer than 28 days, so clamp like /timeout does.
            durationS = Math.min(seconds, MAX_TIMEOUT_SECONDS);
          }
          const patch: Partial<AntiSpamSettings> = {};
          if (enabled !== null) patch.enabled = enabled;
          if (max !== null) patch.max = max;
          if (window !== null) patch.windowS = window;
          if (action !== null) patch.action = action;
          if (durationS !== undefined) patch.durationS = durationS;
          updateSettings(ctx, guildId, { antiSpam: patch });
          await interaction.reply('Anti-spam settings updated.');
          return;
        }

        if (sub === 'links') {
          if (enabled === null && action === null) {
            await interaction.reply({ content: 'Specify at least one option to change.', ephemeral: true });
            return;
          }
          const patch: Partial<AntiLinksSettings> = {};
          if (enabled !== null) patch.enabled = enabled;
          if (action !== null) patch.action = action;
          updateSettings(ctx, guildId, { antiLinks: patch });
          await interaction.reply('Anti-links settings updated.');
          return;
        }

        if (sub === 'mentions') {
          const max = interaction.options.getInteger('max');
          if (enabled === null && max === null && action === null) {
            await interaction.reply({ content: 'Specify at least one option to change.', ephemeral: true });
            return;
          }
          const patch: Partial<AntiMentionsSettings> = {};
          if (enabled !== null) patch.enabled = enabled;
          if (max !== null) patch.max = max;
          if (action !== null) patch.action = action;
          updateSettings(ctx, guildId, { antiMentions: patch });
          await interaction.reply('Anti-mentions settings updated.');
          return;
        }

        // sub === 'raid'
        const joinsPerMin = interaction.options.getInteger('joins_per_min');
        if (enabled === null && joinsPerMin === null && action === null) {
          await interaction.reply({ content: 'Specify at least one option to change.', ephemeral: true });
          return;
        }
        const patch: Partial<AntiRaidSettings> = {};
        if (enabled !== null) patch.enabled = enabled;
        if (joinsPerMin !== null) patch.joinsPerMin = joinsPerMin;
        if (action !== null) patch.action = action;
        updateSettings(ctx, guildId, { antiRaid: patch });
        await interaction.reply('Anti-raid settings updated.');
      } catch (error) {
        console.error('automod command failed:', error);
        const content = 'Could not update auto-moderation settings.';
        if (interaction.replied || interaction.deferred) {
          await interaction.followUp({ content, ephemeral: true });
        } else {
          await interaction.reply({ content, ephemeral: true });
        }
      }
    },
  };
}