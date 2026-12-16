import { Events } from 'discord.js';
import type { Client, GuildMember, PartialGuildMember } from 'discord.js';
import type { ModerationStore } from '../lib/db.js';
import { sendModlog } from '../lib/modlog.js';

function logMemberChange(
  member: GuildMember | PartialGuildMember,
  store: ModerationStore,
  kind: 'join' | 'leave',
): Promise<void> {
  return sendModlog(member.guild, store, {
    kind,
    target: { id: member.id, displayName: member.displayName },
    actor: null,
    reason: null,
    caseId: null,
    occurredAt: new Date(),
  });
}

/** Log member joins and leaves to the moderation-log channel. */
export function registerMemberLogEvents(client: Client, store: ModerationStore): void {
  client.on(Events.GuildMemberAdd, member => {
    void logMemberChange(member, store, 'join');
  });
  client.on(Events.GuildMemberRemove, member => {
    void logMemberChange(member, store, 'leave');
  });
}