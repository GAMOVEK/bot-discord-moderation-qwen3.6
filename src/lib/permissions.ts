import { PermissionFlagsBits, type Guild, type GuildMember, type PermissionsString } from 'discord.js';

export type CheckResult = { ok: true } | { ok: false; reason: string };

export function checkBotPermissions(guild: Guild, required: readonly PermissionsString[]): CheckResult {
  const me = guild.members.me;
  if (!me) {
    return { ok: false, reason: 'I cannot see my own member here (is the GuildMembers intent enabled?).' };
  }
  const missing: string[] = [];
  for (const name of required) {
    if (!me.permissions.has(PermissionFlagsBits[name])) missing.push(name);
  }
  if (missing.length > 0) {
    return { ok: false, reason: `I need the permission(s): ${missing.join(', ')}.` };
  }
  return { ok: true };
}

export function checkTarget(target: GuildMember, moderatorId: string, guildOwnerId?: string): CheckResult {
  if (target.user.bot) return { ok: false, reason: 'Bots cannot be moderated.' };
  if (target.id === moderatorId) return { ok: false, reason: 'You cannot moderate yourself.' };
  if (guildOwnerId && target.id === guildOwnerId) return { ok: false, reason: 'You cannot moderate the server owner.' };
  return { ok: true };
}

/**
 * Hierarchy checks: the moderator must have a strictly higher role than the
 * target (unless they are the guild owner). The bot's role must also be above
 * the target's — Administrator does NOT bypass this check, because role
 * hierarchy is a separate concern from raw permissions.
 * When the bot cannot see its own member object, the check defaults to DENY
 * because we cannot verify that the bot's role is above the target's.
 */
export function checkHierarchy(guild: Guild, target: GuildMember, moderator: GuildMember): CheckResult {
  const me = guild.members.me;
  if (!me) {
    return { ok: false, reason: 'Bot member object unavailable; cannot verify hierarchy.' };
  }
  if (target.roles.highest.comparePositionTo(me.roles.highest) >= 0) {
    return { ok: false, reason: "The target's highest role is not below my highest role. Move my role higher." };
  }
  if (moderator.id !== guild.ownerId && moderator.roles.highest.comparePositionTo(target.roles.highest) <= 0) {
    return { ok: false, reason: "Your highest role must be higher than the target's highest role." };
  }
  return { ok: true };
}