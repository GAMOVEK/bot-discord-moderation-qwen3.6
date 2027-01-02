import { Events, PermissionFlagsBits } from 'discord.js';
import type { Client } from 'discord.js';
import type { AutomodConfig } from '../config.js';
import { SpamGuardRegistry } from '../lib/automod.js';
import type { ModerationStore } from '../lib/db.js';
import { sendModlog } from '../lib/modlog.js';

const AUTOMOD_REASON = 'Spam automatique : trop de messages dans un court intervalle de temps.';
// Staff members should be handled manually, never timed out by automatic anti-spam.
const STAFF_PERMISSIONS = [
  PermissionFlagsBits.ModerateMembers,
  PermissionFlagsBits.KickMembers,
  PermissionFlagsBits.BanMembers,
  PermissionFlagsBits.ManageMessages,
];

/**
 * Automatic anti-spam: count each member's messages in a sliding window; when the
 * threshold is hit, time the member out, record an 'automod_timeout' case and log it.
 * Bots, webhooks, staff and members the bot cannot moderate are skipped (no case is
 * recorded for them).
 */
export function registerAutomodEvents(client: Client, store: ModerationStore, config: AutomodConfig): void {
  const guards = new SpamGuardRegistry({ windowMs: config.windowMs, maxMessages: config.maxMessages });

  client.on(Events.MessageCreate, async message => {
    try {
      if (message.author.bot || message.system || message.webhookId !== null) return;
      const guild = message.guild;
      if (guild === null) return;

      const member = message.member ?? (await guild.members.fetch(message.author.id).catch(() => null));
      if (member === null) return;
      if (member.permissions.any(STAFF_PERMISSIONS)) return;
      if (!member.moderatable) return;

      const guard = guards.get(`${guild.id}:${member.id}`);
      if (!guard.record(Date.now())) return;

      await member.timeout(config.timeoutMs, AUTOMOD_REASON);

      const caseRecord = store.addCase({
        guildId: guild.id,
        type: 'automod_timeout',
        userId: member.id,
        moderatorId: message.client.user.id,
        reason: AUTOMOD_REASON,
      });

      await sendModlog(guild, store, {
        kind: 'automod_timeout',
        target: { id: member.id, displayName: member.displayName },
        actor: null,
        reason: AUTOMOD_REASON,
        caseId: caseRecord.id,
        occurredAt: new Date(caseRecord.createdAt),
      });
    } catch (error) {
      console.error('Automod failed to handle a message:', error);
    }
  });
}