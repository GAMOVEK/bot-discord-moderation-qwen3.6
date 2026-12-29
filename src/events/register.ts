import { Events, type Client } from 'discord.js';
import { createCommands } from '../commands/index.js';
import type { SlashCommand } from '../commands/types.js';
import type { AppContext } from '../context.js';
import { getSettings } from '../db/settings.js';
import {
  containsLink,
  countMentions,
  exceedsLimit,
  shouldTriggerRaid,
  shouldTriggerSpam,
} from '../lib/automod.js';
import { AutomodState, bootstrapAutomodState } from '../lib/automodState.js';
import { applyAutomodAction } from '../lib/enforce.js';
import { applyMuteOverwriteToChannel, cleanupMutedMemberOnLeave } from '../lib/mute.js';
import { reconcileGuildMutedMembers } from '../lib/muteReconcile.js';
import { postJoinLog, postLeaveLog, postMessageDeleteLog, postMessageEditLog } from '../lib/modlog.js';
import { recordAutomodEvent } from '../db/automodEvents.js';
import { cleanupOldData } from '../db/automodEvents.js';

/** One-minute window used by the anti-raid rule. */
const RAID_WINDOW_MS = 60_000;

/** Interval for periodic cleanup of old automod events and cases (15 min). */
const CLEANUP_INTERVAL_MS = 15 * 60 * 1000;

/** Wires every bot event: command registration, slash commands, automod and mod logs. */
export function registerEvents(client: Client, ctx: AppContext): () => void {
  const commands = createCommands(ctx);
  const commandsByName = new Map<string, SlashCommand>(commands.map((c) => [c.data.name, c]));
  const state = new AutomodState();

  client.on(Events.ClientReady, async (readyClient) => {
    try {
      await readyClient.application.commands.set(commands.map((c) => c.data.toJSON()));
      console.log(`Logged in as ${readyClient.user.displayName}; registered ${commands.length} slash commands.`);
    } catch (error) {
      console.error('Failed to register slash commands:', error);
    }

    // Seed automod state from recent DB cases (anti-raid restart resilience).
    for (const guild of readyClient.guilds.cache.values()) {
      bootstrapAutomodState(state, ctx, guild.id);
    }

    // Startup reconciliation (V12 Defect A): sync muted_members with the
    // members who actually hold the Muted role, per guild.
    for (const guild of readyClient.guilds.cache.values()) {
      try {
        const result = await reconcileGuildMutedMembers(ctx.db, guild);
        if (result.added > 0 || result.removed > 0 || result.snapshotsCleaned > 0) {
          console.log(
            `Muted reconcile guild ${guild.id}: +${result.added} tracked, -${result.removed} stale, -${result.snapshotsCleaned} orphan snapshot(s).`,
          );
        }
        for (const warning of result.warnings) {
          console.warn(`Muted reconcile guild ${guild.id}: ${warning}`);
        }
      } catch (error) {
        console.error(`Muted reconcile failed for guild ${guild.id}:`, error);
      }
    }
  });

  // Periodic cleanup of old automod events and cases (every 15 min).
  // Registered once here, not inside ClientReady, which fires again on every
  // reconnect and would stack a new interval each time.
  const cleanupTimer = setInterval(() => {
    try {
      const result = cleanupOldData(ctx);
      if (result.automodEvents > 0 || result.cases > 0 || result.warnings > 0) {
        console.log(`Automod cleanup: ${result.automodEvents} events, ${result.cases} cases, ${result.warnings} warnings removed.`);
      }
    } catch (error) {
      console.error('Automod cleanup failed:', error);
    }
  }, CLEANUP_INTERVAL_MS);

  client.on(Events.InteractionCreate, async (interaction) => {
    if (!interaction.isChatInputCommand()) return;
    const command = commandsByName.get(interaction.commandName);
    if (!command) return;
    try {
      await command.execute(interaction);
    } catch (error) {
      console.error(`Command /${interaction.commandName} failed:`, error);
      const fallback = { content: 'An error occurred while running this command.', ephemeral: true };
      if (interaction.deferred || interaction.replied) {
        await interaction.followUp(fallback).catch(() => undefined);
      } else {
        await interaction.reply(fallback).catch(() => undefined);
      }
    }
  });

  client.on(Events.MessageCreate, async (message) => {
    try {
      if (message.author.bot || !message.guild) return;

      // Skip messages that were already actioned (dedup window).
      if (state.isDuplicateMessage(message.id, Date.now())) return;

      const settings = getSettings(ctx, message.guild.id);
      if (!settings.automodEnabled) return;
      const member = message.member ?? (await message.guild.members.fetch(message.author.id).catch(() => null));
      if (!member) return;

      const now = Date.now();

      const spam = settings.antiSpam;
      if (spam.enabled) {
        // Record event for anti-spam bootstrap resilience.
        recordAutomodEvent(ctx, message.guild.id, message.channelId, message.author.id);
        const timestamps = state.recordMessage(message.guild.id, message.channelId, message.author.id, now);
        if (shouldTriggerSpam(timestamps, now, spam.windowS, spam.max)) {
          await applyAutomodAction(ctx, message.guild, member, spam.action, 'Automod: message spam detected', {
            message,
            durationS: spam.durationS,
          });
          state.recordAction(message.id, now);
          return;
        }
      }

      if (settings.antiLinks.enabled && containsLink(message.content)) {
        await applyAutomodAction(ctx, message.guild, member, settings.antiLinks.action, 'Automod: link detected', {
          message,
        });
        state.recordAction(message.id, now);
        return;
      }

      const mentions = settings.antiMentions;
      if (mentions.enabled) {
        const count = countMentions(message.mentions.users.size, message.mentions.roles.size, message.mentions.everyone);
        if (exceedsLimit(count, mentions.max)) {
          await applyAutomodAction(ctx, message.guild, member, mentions.action, 'Automod: excessive mentions detected', {
            message,
          });
          state.recordAction(message.id, now);
          return;
        }
      }
    } catch (error) {
      console.error(`Automod message handling failed for message ${message.id}:`, error);
    }
  });

  client.on(Events.MessageDelete, async (message) => {
    try {
      if (!message.guild || message.author?.bot) return;
      // Automod deletes are already logged as cases; skip the duplicate.
      if (state.isDuplicateMessage(message.id, Date.now())) return;
      await postMessageDeleteLog(ctx, message.guild, message);
    } catch (error) {
      console.error(`MessageDelete logging failed for message ${message.id}:`, error);
    }
  });

  client.on(Events.MessageUpdate, async (oldMessage, newMessage) => {
    try {
      if (!newMessage.guild || newMessage.author?.bot) return;
      // Partial messages (e.g. delivered right after a restart via
      // Partials.Message) carry no content, so comparing it would silently
      // skip every edit. postMessageEditLog fetches both messages and
      // compares the recovered content instead.
      if (!oldMessage.partial && !newMessage.partial && oldMessage.content === newMessage.content) return;
      await postMessageEditLog(ctx, newMessage.guild, oldMessage, newMessage);
    } catch (error) {
      console.error(`MessageUpdate logging failed for message ${newMessage.id}:`, error);
    }
  });

  client.on(Events.GuildMemberAdd, async (member) => {
    try {
      await postJoinLog(ctx, member.guild, member);
      // Persist genuine GuildMemberAdd events (kind='join') so anti-raid can
      // restore real joins after a restart. Sanction events use kind='message'
      // and never seed the raid counter.
      recordAutomodEvent(ctx, member.guild.id, 'joins', member.id, 'join');
      const settings = getSettings(ctx, member.guild.id);
      if (!settings.automodEnabled || !settings.antiRaid.enabled) return;
      const now = Date.now();
      const joins = state.recordJoin(member.guild.id, now);
      if (shouldTriggerRaid(joins, now, RAID_WINDOW_MS, settings.antiRaid.joinsPerMin)) {
        await applyAutomodAction(ctx, member.guild, member, settings.antiRaid.action, 'Automod: possible raid (too many joins per minute)');
      }
    } catch (error) {
      console.error(`GuildMemberAdd handling failed for member ${member.id}:`, error);
    }
  });

  client.on(Events.GuildMemberRemove, async (member) => {
    try {
      await postLeaveLog(ctx, member.guild, member);
    } catch (error) {
      console.error(`GuildMemberRemove handling failed for member ${member.id}:`, error);
    }
    try {
      // V12 Defect B: drop the mute-tracking row so a departed member can
      // never keep the guild's Muted channel overwrites alive.
      await cleanupMutedMemberOnLeave(ctx.db, member.guild, member.id);
    } catch (error) {
      console.error(`GuildMemberRemove mute cleanup failed for member ${member.id}:`, error);
    }
  });

  client.on(Events.ChannelCreate, async (channel) => {
    try {
      await applyMuteOverwriteToChannel(ctx.db, channel);
    } catch (error) {
      console.error(`Mute overwrite on new channel ${channel.id} failed:`, error);
    }
  });

  // Lets the caller stop the periodic cleanup timer on shutdown.
  return () => clearInterval(cleanupTimer);
}
