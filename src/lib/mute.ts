import {
  ChannelType,
  PermissionFlagsBits,
  type Guild,
  type GuildMember,
  type NonThreadGuildBasedChannel,
  type PermissionOverwriteOptions,
  type Role,
} from 'discord.js';
import type { DB } from '../db/index.js';

/**
 * Minimal duck-typed shape for a permission container. Discord.js exposes
 * permission flags through PermissionResolvable/PermissionsBitField; typing
 * against the concrete class caused TS resolution issues with readonly and
 * union wrappers, so we only require the `has()` method we actually call.
 */
interface PermissionCheck {
  has(bit: bigint): boolean;
}

export const MUTED_ROLE_NAME = 'Muted';

/**
 * Role permissions are purely additive, so muting can only be enforced
 * through channel overwrites that deny these permissions.
 * SendMessagesInThreads is denied explicitly so threads of muted channels
 * (including forum threads) stay closed to the muted member.
 */
export const MUTE_OVERWRITE: PermissionOverwriteOptions = {
  SendMessages: false,
  SendMessagesInThreads: false,
  AddReactions: false,
  Speak: false,
  Connect: false,
};

export const MUTE_CHANNEL_TYPES: readonly number[] = [
  ChannelType.GuildText,
  ChannelType.GuildVoice,
  ChannelType.GuildStageVoice,
  ChannelType.GuildAnnouncement,
  ChannelType.GuildForum,
  ChannelType.GuildMedia,
];

/**
 * Permissions that must never be granted to a role used for muting:
 * an existing 'Muted' role carrying any of them would escalate rather
 * than restrict, so it is refused instead of reused.
 *
 * Justifications:
 * - Administrator, ManageGuild: full control over the guild.
 * - ManageRoles, ManageChannels, ManageWebhooks: can grant/remove roles,
 *   delete channels or act through webhooks, bypassing the mute.
 * - ManageMessages: can delete any message, including moderation records.
 * - ManageNicknames: can impersonate members via nicknames.
 * - BanMembers, KickMembers, ModerateMembers: sanction powers over others;
 *   ModerateMembers specifically allows timing members out, the very
 *   moderation action this role exists to receive from.
 * - PrioritySpeaker: can speak over server-mutes in Stage channels,
 *   defeating the voice half of the mute.
 * - ManageThreads: can create/manage threads inside muted channels,
 *   an escape path around the thread send restrictions.
 * - MentionEveryone: mass-pings everyone, unrelated to muting.
 */
const DANGEROUS_ROLE_PERMISSIONS: readonly bigint[] = [
  PermissionFlagsBits.Administrator,
  PermissionFlagsBits.ManageGuild,
  PermissionFlagsBits.ManageRoles,
  PermissionFlagsBits.ManageChannels,
  PermissionFlagsBits.ManageMessages,
  PermissionFlagsBits.ManageWebhooks,
  PermissionFlagsBits.ManageNicknames,
  PermissionFlagsBits.BanMembers,
  PermissionFlagsBits.KickMembers,
  PermissionFlagsBits.ModerateMembers,
  PermissionFlagsBits.PrioritySpeaker,
  PermissionFlagsBits.ManageThreads,
  PermissionFlagsBits.MentionEveryone,
];

/**
 * Three-state permission verdict for a candidate Muted role.
 * - 'safe': permissions verifiable and free of dangerous flags.
 * - 'dangerous': at least one dangerous flag present.
 * - 'unverifiable': permissions object missing or lacks has(); the role
 *   cannot be cleared, so callers must refuse to reuse it (fail-closed).
 */
export type RolePermissionState = 'safe' | 'dangerous' | 'unverifiable';

export function checkRolePermissions(role: Role): RolePermissionState {
  const perms = role.permissions as unknown as PermissionCheck | null | undefined;
  if (!perms || typeof perms.has !== 'function') return 'unverifiable';
  return DANGEROUS_ROLE_PERMISSIONS.some((flag) => perms.has(flag)) ? 'dangerous' : 'safe';
}

/** Fail-closed wrapper: only a verifiable, non-dangerous role is not dangerous. */
export function hasDangerousPermissions(role: Role): boolean {
  return checkRolePermissions(role) !== 'safe';
}

/** Permissions the mute overwrite must deny in every muted channel type. */
const REQUIRED_MUTE_DENIES: readonly bigint[] = [
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.SendMessagesInThreads,
  PermissionFlagsBits.AddReactions,
  PermissionFlagsBits.Speak,
  PermissionFlagsBits.Connect,
];

/**
 * Verifies the stored overwrite actually denies the required permissions.
 * Strict contract: a missing or unverifiable cache entry is a FAILURE, never
 * a silent pass — an unverified overwrite must not be reported as a working
 * mute.
 */
export function verifyMuteOverwrite(
  cache: { get(id: string): { deny: PermissionCheck } | undefined },
  roleId: string,
  context?: string,
): void {
  const where = context ? ` on channel ${context}` : '';
  const entry = cache.get(roleId);
  if (!entry) {
    throw new Error(
      `Mute overwrite for role ${roleId}${where} could not be verified: no cache entry. Refusing to consider the member muted.`,
    );
  }
  const deny = entry.deny as unknown as PermissionCheck | undefined;
  if (!deny || typeof deny.has !== 'function') {
    throw new Error(
      `Mute overwrite for role ${roleId}${where} could not be verified: deny permissions unavailable. Refusing to consider the member muted.`,
    );
  }
  const missing = REQUIRED_MUTE_DENIES.filter((flag) => !deny.has(flag));
  if (missing.length > 0) {
    throw new Error(
      `Mute overwrite for role ${roleId}${where} does not deny ${missing.length} required permission(s); refusing to consider the member muted.`,
    );
  }
}

/**
 * Inverse of verifyMuteOverwrite, used after a restore: the mute role's
 * overwrite must have disappeared from the cache, or must no longer deny any
 * mute permission beyond the ones already denied in the pre-mute snapshot.
 * Strict contract: an entry that still reports mute denies is a FAILURE — a
 * restore the Discord API accepted but that did not actually clear the deny
 * bits must never be reported as a completed unmute. expectedDeny carries
 * the deny bitfield captured before the mute: bits already denied in the
 * pre-mute state are legitimately re-denied by the restore and must not
 * count as a failed restore.
 */
export function verifyRestoreComplete(
  cache: { get(id: string): { deny: PermissionCheck } | undefined },
  roleId: string,
  context?: string,
  expectedDeny: bigint = 0n,
): void {
  const where = context ? ` on channel ${context}` : '';
  const entry = cache.get(roleId);
  if (!entry) {
    return; // overwrite was deleted entirely: restore is complete
  }
  const deny = entry.deny as unknown as PermissionCheck | undefined;
  if (!deny || typeof deny.has !== 'function') {
    throw new Error(
      `Restore for role ${roleId}${where} could not be verified: deny permissions unavailable. Refusing to consider the member unmuted.`,
    );
  }
  const stillDenied = REQUIRED_MUTE_DENIES.filter(
    (flag) => deny.has(flag) && (flag & expectedDeny) === 0n,
  );
  if (stillDenied.length > 0) {
    throw new Error(
      `Restore for role ${roleId}${where} did not clear ${stillDenied.length} mute permission(s); refusing to consider the member unmuted.`,
    );
  }
}

export function findMutedRole(guild: Guild): Role | undefined {
  return guild.roles.cache.find((role) => role.name === MUTED_ROLE_NAME);
}

export async function ensureMutedRole(guild: Guild): Promise<Role> {
  const existing = findMutedRole(guild);
  if (existing) {
    if (hasDangerousPermissions(existing)) {
      throw new Error(
        `The existing '${MUTED_ROLE_NAME}' role carries dangerous permissions and cannot be used for muting. Remove those permissions or rename the role first.`,
      );
    }
    return existing;
  }
  const me = guild.members.me;
  if (me) {
    const highestRole = guild.roles.everyone;
    const botHighestRole = me.roles.highest;
    if (botHighestRole.comparePositionTo(highestRole) <= 0) {
      throw new Error('Bot role position is not above the @everyone role; cannot create the Muted role.');
    }
  }
  return guild.roles.create({
    name: MUTED_ROLE_NAME,
    permissions: [],
    color: 0x5865f2,
    reason: 'Muted role for moderation',
  });
}

/** Batch size for channel overwrite updates to avoid blocking the event loop. */
const MUTE_BATCH_SIZE = 50;

/** Processes an array of channels in batches, awaiting each batch before starting the next. */
async function applyBatch<T>(
  channels: readonly T[],
  process: (channel: T) => Promise<void>,
): Promise<void> {
  for (let i = 0; i < channels.length; i += MUTE_BATCH_SIZE) {
    const batch = channels.slice(i, i + MUTE_BATCH_SIZE);
    await Promise.all(batch.map(process));
    if (i + MUTE_BATCH_SIZE < channels.length) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }
}

/**
 * Pre-mute state of the Muted role's overwrite on a channel, persisted in
 * mute_overwrite_snapshots so unmute can restore exactly the bits the mute
 * system changed, even across process restarts. allow/deny are decimal
 * string bitfields; '0'/'0' means no overwrite existed before the mute.
 */
interface OverwriteSnapshot {
  allow: string;
  deny: string;
}

function parseSnapshot(json: string): OverwriteSnapshot {
  const parsed = JSON.parse(json) as Partial<OverwriteSnapshot>;
  return { allow: parsed.allow ?? '0', deny: parsed.deny ?? '0' };
}

/**
 * Persists the current overwrite state per channel before the mute is
 * applied. INSERT OR IGNORE keeps the earliest snapshot: when several
 * members are muted at once they share one pre-mute state, and a retry of a
 * partially failed mute must not overwrite the original snapshot.
 */
function snapshotOverwrites(
  db: DB,
  guild: Guild,
  roleId: string,
  channels: readonly NonThreadGuildBasedChannel[],
): void {
  const insert = db.prepare(
    'INSERT OR IGNORE INTO mute_overwrite_snapshots (guild_id, channel_id, overwrite_json) VALUES (?, ?, ?)',
  );
  for (const ch of channels) {
    const entry = ch.permissionOverwrites.cache.get(roleId);
    const snapshot: OverwriteSnapshot = {
      allow: entry ? entry.allow.bitfield.toString() : '0',
      deny: entry ? entry.deny.bitfield.toString() : '0',
    };
    insert.run(guild.id, ch.id, JSON.stringify(snapshot));
  }
}

/**
 * Restores only the five permission bits the mute system controls to their
 * pre-mute values. Bits set by a moderator for other permissions are left
 * untouched; if nothing remains afterwards the overwrite is deleted.
 * A missing snapshot (e.g. a mute applied before migration 6) falls back to
 * the legacy blanket delete.
 */
async function restoreChannelOverwrite(
  ch: NonThreadGuildBasedChannel,
  roleId: string,
  snapshot: OverwriteSnapshot | null,
  reason: string | null | undefined,
): Promise<void> {
  const overwrites = ch.permissionOverwrites;
  const entry = overwrites.cache.get(roleId);
  if (!entry) return;
  if (!snapshot) {
    await overwrites.delete(roleId, reason ?? undefined);
    return;
  }
  const preAllow = BigInt(snapshot.allow);
  const preDeny = BigInt(snapshot.deny);
  const bits = PermissionFlagsBits as unknown as Record<string, bigint>;
  const options: PermissionOverwriteOptions = {};
  let mask = 0n;
  for (const name of Object.keys(MUTE_OVERWRITE)) {
    const bit = bits[name];
    if (bit === undefined) continue;
    mask |= bit;
    // The keys come from MUTE_OVERWRITE, so they are valid PermissionStrings.
    const key = name as keyof PermissionOverwriteOptions;
    if ((preAllow & bit) !== 0n) {
      options[key] = true;
    } else if ((preDeny & bit) !== 0n) {
      options[key] = false;
    } else {
      options[key] = null;
    }
  }
  const restAllow = entry.allow.bitfield & ~mask;
  const restDeny = entry.deny.bitfield & ~mask;
  // Compare the full restored result, not just the non-mask remainder: a
  // snapshot that denied e.g. Speak before the mute must survive the
  // restore instead of having the whole overwrite deleted.
  const resultAllow = restAllow | (preAllow & mask);
  const resultDeny = restDeny | (preDeny & mask);
  if (resultAllow === 0n && resultDeny === 0n) {
    await overwrites.delete(roleId, reason ?? undefined);
  } else {
    await overwrites.edit(roleId, options, { reason: reason ?? undefined });
  }
}

const muteLocks = new Map<string, Promise<void>>();

/**
 * Serializes mute-related operations per guild. Slash commands, event
 * handlers (channel create, member leave) and reconciliation can invoke
 * them concurrently; interleaved snapshot writes and role mutations would
 * corrupt the tracking state, so every public entry point chains behind a
 * per-guild queue. The map stores a rejection-swallowing tail so a failed
 * task never blocks the operations queued behind it.
 *
 * Exported so muteReconcile.ts can chain its startup pass on the same queue.
 * Modules that enqueue must call the non-enqueued *Internal helpers directly
 * inside their task: enqueue is not re-entrant, so a nested enqueue for the
 * same guild would chain behind the outer task and deadlock.
 */
export function enqueue<T>(guildId: string, fn: () => Promise<T>): Promise<T> {
  const prev = muteLocks.get(guildId) ?? Promise.resolve();
  const result = prev.then(() => fn());
  const tail: Promise<void> = result.then(
    () => {
      if (muteLocks.get(guildId) === tail) muteLocks.delete(guildId);
    },
    () => {
      if (muteLocks.get(guildId) === tail) muteLocks.delete(guildId);
    },
  );
  muteLocks.set(guildId, tail);
  return result;
}

export async function applyMute(db: DB, guild: Guild, member: GuildMember, reason: string | null): Promise<void> {
  return enqueue(guild.id, () => applyMuteInternal(db, guild, member, reason));
}

async function applyMuteInternal(db: DB, guild: Guild, member: GuildMember, reason: string | null): Promise<void> {
  const role = await ensureMutedRole(guild);
  const roleAddedByUs = !member.roles.cache.has(role.id);
  // Defect C: persist the mute intent BEFORE any Discord mutation. A crash
  // between the role add and the channel writes now leaves an identifiable
  // 'mutating' row for reconciliation instead of an invisible, unrecoverable
  // mute. The intent INSERT itself failing aborts cleanly: nothing has been
  // mutated on Discord yet.
  const prior = db
    .prepare('SELECT status, muted_at FROM muted_members WHERE guild_id = ? AND user_id = ?')
    .get(guild.id, member.id) as { status: string | null; muted_at: number } | undefined;
  db.prepare(
    `INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES (?, ?, ?, 'mutating')
     ON CONFLICT(guild_id, user_id) DO UPDATE SET status = 'mutating', muted_at = excluded.muted_at`,
  ).run(guild.id, member.id, Date.now());
  if (roleAddedByUs) {
    try {
      await member.roles.add(role, reason ?? undefined);
    } catch (error) {
      // The role add failed before any Discord mutation landed. If no row
      // pre-existed, drop the intent row so the guild state stays clean. A
      // row that pre-existed (retry of a failed mute, pre-v8 row) keeps its
      // previous status and muted_at: deleting it would lose tracking of a
      // mute whose real state is still unknown.
      if (prior === undefined) {
        db.prepare('DELETE FROM muted_members WHERE guild_id = ? AND user_id = ?').run(guild.id, member.id);
      } else {
        db.prepare('UPDATE muted_members SET status = ?, muted_at = ? WHERE guild_id = ? AND user_id = ?').run(
          prior.status,
          prior.muted_at,
          guild.id,
          member.id,
        );
      }
      throw error;
    }
  }
  const types = new Set(MUTE_CHANNEL_TYPES);
  const channels = Array.from(guild.channels.cache.values())
    .filter((ch) => types.has(ch.type))
    .filter((ch): ch is NonThreadGuildBasedChannel => 'permissionOverwrites' in ch);
  // Capture the pre-mute state per channel before touching anything: the
  // persisted snapshot (INSERT OR IGNORE) keeps the earliest state for a
  // later unmute, while the in-memory map drives rollback if a channel
  // fails partway through this call.
  const priors = new Map<string, OverwriteSnapshot>();
  const insertSnapshot = db.prepare(
    'INSERT OR IGNORE INTO mute_overwrite_snapshots (guild_id, channel_id, overwrite_json) VALUES (?, ?, ?)',
  );
  for (const ch of channels) {
    const entry = ch.permissionOverwrites.cache.get(role.id);
    const snapshot: OverwriteSnapshot = {
      allow: entry ? entry.allow.bitfield.toString() : '0',
      deny: entry ? entry.deny.bitfield.toString() : '0',
    };
    priors.set(ch.id, snapshot);
    insertSnapshot.run(guild.id, ch.id, JSON.stringify(snapshot));
  }
  const failures: string[] = [];
  // Channels this call may have modified, recorded BEFORE any write launches.
  // A Discord write can succeed while cache verification fails (cache lag),
  // so a channel that only reaches `succeeded` after verification would
  // escape rollback and stay mutated. Rolling back over `attempted` covers
  // every channel whose state could have changed.
  const attempted: NonThreadGuildBasedChannel[] = [];
  await applyBatch(channels, async (ch) => {
    const label = ch.name ?? ch.id;
    try {
      const overwrites = ch.permissionOverwrites;
      attempted.push(ch);
      if (overwrites.cache.has(role.id)) {
        await overwrites.edit(role.id, MUTE_OVERWRITE, { reason: reason ?? undefined });
      } else {
        await overwrites.create(role.id, MUTE_OVERWRITE, { reason: reason ?? undefined });
      }
      verifyMuteOverwrite(overwrites.cache, role.id, label);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`Mute overwrite failed on channel ${label}: ${message}`);
      failures.push(`${label}: ${message}`);
    }
  });
  if (failures.length > 0) {
    // Roll back: restore every channel this call already changed to its
    // captured pre-mute state, so a partial failure never leaves a
    // half-applied mute behind. Priors captured before this call already
    // include any overwrites from members muted earlier, so their mutes
    // survive the rollback.
    const rollbackFailures: string[] = [];
    for (const ch of attempted) {
      const label = ch.name ?? ch.id;
      try {
        const prior = priors.get(ch.id) ?? null;
        await restoreChannelOverwrite(ch, role.id, prior, reason);
        verifyRestoreComplete(
          ch.permissionOverwrites.cache,
          role.id,
          label,
          prior ? BigInt(prior.deny) : 0n,
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`Mute rollback failed on channel ${label}: ${message}`);
        rollbackFailures.push(`${label}: ${message}`);
      }
    }
    // Only remove the role again if this call added it; a pre-existing
    // Muted role on the member must stay.
    if (roleAddedByUs) {
      try {
        await member.roles.remove(role, reason ?? undefined);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`Mute rollback failed removing role from member ${member.id}: ${message}`);
        rollbackFailures.push(`role: ${message}`);
      }
    }
    if (rollbackFailures.length === 0) {
      // Full rollback succeeded: the real state is reconciled (no mute
      // remnants anywhere), so the tracking row can be removed.
      db.prepare('DELETE FROM muted_members WHERE guild_id = ? AND user_id = ?').run(guild.id, member.id);
      throw new Error(
        `Mute was not fully applied and was rolled back: ${failures.length} channel(s) failed verification or update: ${failures.join('; ')}`,
      );
    }
    // Partial rollback: some channels (or the role removal) could not be
    // restored, so the final state is unknown. Keep the tracking row with
    // status='rollback_failed' so a retry or a reconciliation pass can find
    // it; deleting it here would silently lose the partially-applied mute.
    db.prepare(
      "UPDATE muted_members SET status = 'rollback_failed' WHERE guild_id = ? AND user_id = ?",
    ).run(guild.id, member.id);
    throw new Error(
      `Mute was not fully applied and was only PARTIALLY rolled back: ${failures.length} channel(s) failed verification or update: ${failures.join('; ')}; rollback issues: ${rollbackFailures.join('; ')}`,
    );
  }
  // Every channel verified and no rollback needed: the mute is fully
  // applied, so flip the intent row to 'active'.
  db.prepare("UPDATE muted_members SET status = 'active' WHERE guild_id = ? AND user_id = ?").run(
    guild.id,
    member.id,
  );
}

export async function removeMute(db: DB, guild: Guild, member: GuildMember, reason: string | null): Promise<void> {
  return enqueue(guild.id, () => removeMuteInternal(db, guild, member, reason));
}

async function removeMuteInternal(db: DB, guild: Guild, member: GuildMember, reason: string | null): Promise<void> {
  const role = findMutedRole(guild);
  if (!role) return;
  // Defect A: persist the unmute intent BEFORE any Discord mutation. A crash
  // between the role removal and the overwrite restore now leaves an
  // identifiable 'restoring' row for reconciliation instead of silently
  // losing the tracking state. Unmuting an untracked member (no row) stays
  // untracked: there is no state to protect, and a failure simply rethrows.
  const tracked = db
    .prepare('SELECT status FROM muted_members WHERE guild_id = ? AND user_id = ?')
    .get(guild.id, member.id) as { status: string | null } | undefined;
  if (tracked !== undefined) {
    db.prepare(
      "UPDATE muted_members SET status = 'restoring' WHERE guild_id = ? AND user_id = ?",
    ).run(guild.id, member.id);
  }
  try {
    if (member.roles.cache.has(role.id)) {
      await member.roles.remove(role, reason ?? undefined);
    }
    // Count every remaining tracking row regardless of status: NULL (muted
    // before v8), 'active', and 'rollback_failed' (final state unknown) all
    // mean the guild still has muted members or unresolved mute state, so the
    // global overwrite restore must not run while any of them exist. This
    // member's own 'restoring' row is excluded by the user_id filter.
    const countRow = db
      .prepare('SELECT COUNT(*) AS remaining FROM muted_members WHERE guild_id = ? AND user_id != ?')
      .get(guild.id, member.id) as { remaining: number } | undefined;
    const remaining = countRow?.remaining ?? 0;
    // Only restore channel overwrites when this member was the last one
    // tracked as muted. While other members are still muted, the role
    // overwrites must stay in place for them.
    if (remaining === 0) {
      const selectSnapshot = db.prepare(
        'SELECT overwrite_json FROM mute_overwrite_snapshots WHERE guild_id = ? AND channel_id = ?',
      );
      const channels = Array.from(guild.channels.cache.values())
        .filter((ch): ch is NonThreadGuildBasedChannel => {
          if (!('permissionOverwrites' in ch)) return false;
          return ch.permissionOverwrites.cache.has(role.id);
        });
      // Snapshot rows are deliberately kept after unmute: they equal the
      // restored (pre-mute) state, so a later re-mute reuses them via INSERT OR
      // IGNORE and concurrent mutes of other members stay consistent. Unmute
      // never writes snapshots, so a retry always restores from the original
      // pre-mute state.
      await applyBatch(channels, async (ch) => {
        const row = selectSnapshot.get(guild.id, ch.id) as { overwrite_json: string } | undefined;
        const snapshot = row ? parseSnapshot(row.overwrite_json) : null;
        await restoreChannelOverwrite(ch, role.id, snapshot, reason);
        verifyRestoreComplete(
          ch.permissionOverwrites.cache,
          role.id,
          ch.name ?? ch.id,
          snapshot ? BigInt(snapshot.deny) : 0n,
        );
      });
    }
    // Orphan cleanup: drop snapshot rows whose channel no longer exists.
    const liveChannelIds = new Set(guild.channels.cache.keys());
    const rows = db
      .prepare('SELECT channel_id FROM mute_overwrite_snapshots WHERE guild_id = ?')
      .all(guild.id) as { channel_id: string }[];
    const deleteRow = db.prepare('DELETE FROM mute_overwrite_snapshots WHERE guild_id = ? AND channel_id = ?');
    for (const row of rows) {
      if (!liveChannelIds.has(row.channel_id)) {
        deleteRow.run(guild.id, row.channel_id);
      }
    }
    // Role removed and every overwrite restored: the unmute is complete, so
    // the tracking row can finally be dropped.
    db.prepare('DELETE FROM muted_members WHERE guild_id = ? AND user_id = ?').run(guild.id, member.id);
  } catch (error) {
    if (tracked !== undefined) {
      // The role removal or an overwrite restore failed: the guild's real
      // state is unknown. Keep the row as 'restore_failed' (distinct from
      // 'rollback_failed', which tracks a failed mute) so a retry or the
      // reconciliation pass can find it. Deleting it here would silently
      // lose the unmute in progress.
      db.prepare(
        "UPDATE muted_members SET status = 'restore_failed' WHERE guild_id = ? AND user_id = ?",
      ).run(guild.id, member.id);
    }
    throw error;
  }
}

/**
 * V12 Defect B: cleanup when a tracked member leaves the guild. The restore
 * is persistent and independent of the GuildMemberRemove event and of the
 * departed member existing: the tracking row (strictly scoped to this guild,
 * so rows of other guilds are never touched) is only deleted AFTER the
 * channel overwrites have been fully restored from the snapshots. A leave
 * must NEVER restore the overwrites while another member is still tracked as
 * muted (NULL, 'active', 'restoring', 'restore_failed' or 'rollback_failed'
 * all count), because that member still needs the deny bits. The departed
 * member can no longer hold the Muted role, so even a 'rollback_failed' row
 * is stale once they are gone and is deleted without any Discord mutation.
 * If the overwrite restore fails, the row is kept as 'restore_failed' so a
 * retry (re-invoking this function after a restart, or the reconciliation
 * pass) can redo the restore from the untouched original snapshots.
 */
export async function cleanupMutedMemberOnLeave(db: DB, guild: Guild, userId: string): Promise<void> {
  return enqueue(guild.id, () => cleanupMutedMemberOnLeaveInternal(db, guild, userId));
}

/**
 * Non-enqueued body of cleanupMutedMemberOnLeave. Callers already holding the
 * per-guild queue slot (reconciliation) must invoke this directly; calling
 * the public wrapper from inside an enqueued task would deadlock.
 */
export async function cleanupMutedMemberOnLeaveInternal(db: DB, guild: Guild, userId: string): Promise<void> {
  // Defect B: never delete the tracking row before the restore succeeds. A
  // crash between the delete and the overwrite restore used to lose the mute
  // intent entirely; instead the row is selected first, flipped to a
  // 'restoring' intent before any Discord mutation, and only deleted once
  // every overwrite has been restored.
  const tracked = db
    .prepare('SELECT status FROM muted_members WHERE guild_id = ? AND user_id = ?')
    .get(guild.id, userId) as { status: string | null } | undefined;
  if (tracked === undefined) return; // member was not tracked in this guild; nothing to do
  const role = findMutedRole(guild);
  if (!role) {
    // No Muted role left in the guild: no Discord mutation is needed, so the
    // stale row can be dropped immediately.
    db.prepare('DELETE FROM muted_members WHERE guild_id = ? AND user_id = ?').run(guild.id, userId);
    return;
  }
  // Count every remaining tracking row regardless of status, excluding this
  // departed member: NULL, 'active', 'restoring', 'restore_failed' and
  // 'rollback_failed' all mean another member still needs the deny bits, so
  // the overwrite restore must not run.
  const countRow = db
    .prepare('SELECT COUNT(*) AS remaining FROM muted_members WHERE guild_id = ? AND user_id != ?')
    .get(guild.id, userId) as { remaining: number } | undefined;
  if ((countRow?.remaining ?? 0) > 0) {
    // Another tracked member keeps the overwrites in place. The departed
    // member can no longer hold the Muted role, so their row is stale and is
    // deleted without touching any Discord state.
    db.prepare('DELETE FROM muted_members WHERE guild_id = ? AND user_id = ?').run(guild.id, userId);
    return;
  }
  // Last tracked member left: persist the restore intent BEFORE any Discord
  // mutation so a crash mid-restore leaves an identifiable row to retry from.
  db.prepare(
    "UPDATE muted_members SET status = 'restoring' WHERE guild_id = ? AND user_id = ?",
  ).run(guild.id, userId);
  try {
    const selectSnapshot = db.prepare(
      'SELECT overwrite_json FROM mute_overwrite_snapshots WHERE guild_id = ? AND channel_id = ?',
    );
    const channels = Array.from(guild.channels.cache.values())
      .filter((ch): ch is NonThreadGuildBasedChannel => {
        if (!('permissionOverwrites' in ch)) return false;
        return ch.permissionOverwrites.cache.has(role.id);
      });
    // Snapshots are only read, never written here: a retry always restores
    // from the original pre-mute state.
    await applyBatch(channels, async (ch) => {
      const row = selectSnapshot.get(guild.id, ch.id) as { overwrite_json: string } | undefined;
      const snapshot = row ? parseSnapshot(row.overwrite_json) : null;
      await restoreChannelOverwrite(ch, role.id, snapshot, null);
      verifyRestoreComplete(
        ch.permissionOverwrites.cache,
        role.id,
        ch.name ?? ch.id,
        snapshot ? BigInt(snapshot.deny) : 0n,
      );
    });
    // Orphan cleanup: drop snapshot rows whose channel no longer exists.
    const liveChannelIds = new Set(guild.channels.cache.keys());
    const rows = db
      .prepare('SELECT channel_id FROM mute_overwrite_snapshots WHERE guild_id = ?')
      .all(guild.id) as { channel_id: string }[];
    const deleteSnapshot = db.prepare('DELETE FROM mute_overwrite_snapshots WHERE guild_id = ? AND channel_id = ?');
    for (const row of rows) {
      if (!liveChannelIds.has(row.channel_id)) {
        deleteSnapshot.run(guild.id, row.channel_id);
      }
    }
    // Every overwrite restored from the original snapshots: the departed
    // member's tracking row can finally be dropped.
    db.prepare('DELETE FROM muted_members WHERE guild_id = ? AND user_id = ?').run(guild.id, userId);
  } catch (error) {
    // The overwrite restore failed: keep the row as 'restore_failed' so the
    // same function, re-invoked after a restart or by the reconciliation
    // pass, can redo the restore. Deleting it here would silently lose the
    // restore in progress.
    db.prepare(
      "UPDATE muted_members SET status = 'restore_failed' WHERE guild_id = ? AND user_id = ?",
    ).run(guild.id, userId);
    throw error;
  }
}

/**
 * Re-applies the mute overwrite on a newly created channel when a Muted role
 * exists, so members muted before the channel was created stay muted there.
 * Serialized per guild: a concurrent mute/unmute iterating the same channel
 * list must not interleave snapshot writes with overwrite mutations.
 */
export async function applyMuteOverwriteToChannel(db: DB, channel: NonThreadGuildBasedChannel): Promise<void> {
  return enqueue(channel.guild.id, () => applyMuteOverwriteToChannelInternal(db, channel));
}

async function applyMuteOverwriteToChannelInternal(db: DB, channel: NonThreadGuildBasedChannel): Promise<void> {
  if (!MUTE_CHANNEL_TYPES.includes(channel.type)) return;
  const role = findMutedRole(channel.guild);
  if (!role) return;
  if (!('permissionOverwrites' in channel)) return;
  const overwrites = channel.permissionOverwrites;
  const reason = 'Mute enforcement on newly created channel';
  // Snapshot the pre-existing state for the Muted role before overwriting
  // it, so a later unmute restores exactly what was there (e.g. a
  // moderator-set overwrite) instead of deleting it blindly.
  const entry = overwrites.cache.get(role.id);
  const snapshot: OverwriteSnapshot = {
    allow: entry ? entry.allow.bitfield.toString() : '0',
    deny: entry ? entry.deny.bitfield.toString() : '0',
  };
  db.prepare(
    'INSERT OR IGNORE INTO mute_overwrite_snapshots (guild_id, channel_id, overwrite_json) VALUES (?, ?, ?)',
  ).run(channel.guild.id, channel.id, JSON.stringify(snapshot));
  if (overwrites.cache.has(role.id)) {
    await overwrites.edit(role.id, MUTE_OVERWRITE, { reason });
  } else {
    await overwrites.create(role.id, MUTE_OVERWRITE, { reason });
  }
  const label = channel.name ?? channel.id;
  verifyMuteOverwrite(overwrites.cache, role.id, label);
}

/**
 * V15 Defect C: completes an interrupted mute after a process restart. A row
 * stuck with status='mutating' means the process died between persisting the
 * intent and verifying every channel overwrite. This function drives the real
 * Discord state towards that intent idempotently:
 * - re-adds the Muted role if the member lost it (e.g. crash before role.add),
 * - snapshots channel states (INSERT OR IGNORE keeps the earliest snapshot),
 * - applies MUTE_OVERWRITE only where it is missing or incomplete, skipping
 *   channels already fully applied by the interrupted run,
 * - flips the row to 'active' only after every channel verifies.
 *
 * On failure the row stays 'mutating' (persistent trace, retried by the next
 * startup reconciliation). No destructive rollback is attempted here: the
 * Muted role is shared with other actively muted members, so removing it
 * could destroy a live mute; completing forward is always safe.
 *
 * Known limitation: if the member left the guild during the downtime, the
 * row cannot be resolved and stays 'mutating' with a warning (member-departure
 * handling belongs to the leave-cleanup path, V15 Defect B).
 *
 * Must be called inside the per-guild queue slot (not re-entrant enqueue).
 */
export async function completeInterruptedMuteInternal(
  db: DB,
  guild: Guild,
  userId: string,
): Promise<void> {
  const row = db
    .prepare('SELECT status FROM muted_members WHERE guild_id = ? AND user_id = ?')
    .get(guild.id, userId) as { status: string | null } | undefined;
  if (!row || row.status !== 'mutating') return;

  const reason = 'Mute completion after restart';
  let member: GuildMember;
  try {
    member = guild.members.cache.get(userId) ?? (await guild.members.fetch(userId));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`cannot resolve member ${userId} for interrupted mute completion: ${message}`);
  }

  const role = await ensureMutedRole(guild);
  if (!member.roles.cache.has(role.id)) {
    await member.roles.add(role, reason);
  }

  const types = new Set(MUTE_CHANNEL_TYPES);
  const channels = Array.from(guild.channels.cache.values())
    .filter((ch) => types.has(ch.type))
    .filter((ch): ch is NonThreadGuildBasedChannel => 'permissionOverwrites' in ch);
  snapshotOverwrites(db, guild, role.id, channels);

  const failures: string[] = [];
  await applyBatch(channels, async (ch) => {
    const label = ch.name ?? ch.id;
    try {
      const overwrites = ch.permissionOverwrites;
      if (overwrites.cache.has(role.id)) {
        try {
          // Already fully applied by the interrupted run: skip the write.
          verifyMuteOverwrite(overwrites.cache, role.id, label);
          return;
        } catch {
          // Entry exists but is incomplete: re-apply below.
          await overwrites.edit(role.id, MUTE_OVERWRITE, { reason });
        }
      } else {
        await overwrites.create(role.id, MUTE_OVERWRITE, { reason });
      }
      verifyMuteOverwrite(overwrites.cache, role.id, label);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`Mute completion failed on channel ${label}: ${message}`);
      failures.push(`${label}: ${message}`);
    }
  });

  if (failures.length > 0) {
    // Keep the row as 'mutating': persistent trace for the next startup.
    throw new Error(
      `Interrupted mute completion failed on ${failures.length} channel(s): ${failures.join('; ')}`,
    );
  }
  db.prepare("UPDATE muted_members SET status = 'active' WHERE guild_id = ? AND user_id = ?").run(
    guild.id,
    userId,
  );
}