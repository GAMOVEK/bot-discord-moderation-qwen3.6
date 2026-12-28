import type { Guild } from 'discord.js';
import type { DB } from '../db/index.js';
import { cleanupMutedMemberOnLeaveInternal, enqueue, findMutedRole } from './mute.js';

export interface ReconcileResult {
  /** false when the member list could not be fetched; the table was left untouched. */
  complete: boolean;
  /** Members holding the Muted role but absent from muted_members, now tracked. */
  added: number;
  /** Rows whose user no longer holds the Muted role, now deleted. */
  removed: number;
  /** Rows confirmed still accurate (or kept for manual review). */
  kept: number;
  warnings: string[];
}

interface MutedRow {
  user_id: string;
  muted_at: number;
  status: string | null;
}

/**
 * Startup reconciliation (V12 Defect A): syncs the muted_members table with
 * the members who actually hold the Muted role in a guild.
 *
 * - Members holding the role but untracked are inserted with status='active'.
 * - Tracked members who no longer hold the role are deleted, EXCEPT rows with
 *   status='rollback_failed', which are kept and flagged for manual review so
 *   a failed rollback is never silently erased.
 * - Tracked members who no longer hold the role with status='restoring' or
 *   'restore_failed' (V14 Defect D) are NOT deleted blindly: the interrupted
 *   un-mute is resumed via cleanupMutedMemberOnLeave, which verifies the real
 *   Discord state, restores channel overwrites from the persisted snapshot and
 *   deletes the row only on success. A failed retry stays 'restore_failed'
 *   and is flagged for manual review.
 * - If the member list cannot be fetched, the table is left untouched and
 *   complete=false is returned (never mark reconciled on incomplete data).
 * - Existing rows are never overwritten: muted_at and status of still-muted
 *   members are preserved as-is (NULL means backward-compatible pre-v8 rows).
 */
export async function reconcileGuildMutedMembers(db: DB, guild: Guild): Promise<ReconcileResult> {
  return enqueue(guild.id, () => reconcileGuildMutedMembersInternal(db, guild));
}

async function reconcileGuildMutedMembersInternal(db: DB, guild: Guild): Promise<ReconcileResult> {
  const warnings: string[] = [];
  const selectRows = db.prepare('SELECT user_id, muted_at, status FROM muted_members WHERE guild_id = ?');
  const rows = selectRows.all(guild.id) as MutedRow[];

  const role = findMutedRole(guild);
  if (!role) {
    if (rows.length > 0) {
      warnings.push(
        `no Muted role in guild; ${rows.length} tracked muted member(s) left untouched for manual review`,
      );
    }
    return { complete: true, added: 0, removed: 0, kept: rows.length, warnings };
  }

  let members;
  try {
    members = await guild.members.fetch();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      complete: false,
      added: 0,
      removed: 0,
      kept: 0,
      warnings: [`member list fetch failed (${reason}); muted_members left untouched`],
    };
  }

  const mutedIds = new Set<string>();
  for (const member of members.values()) {
    if (member.roles.cache.has(role.id)) mutedIds.add(member.id);
  }

  const tracked = new Set(rows.map((row) => row.user_id));
  const stale: string[] = [];
  const needsRestore: { userId: string; status: string }[] = [];
  let kept = 0;
  for (const row of rows) {
    if (mutedIds.has(row.user_id)) {
      kept += 1;
      continue;
    }
    if (row.status === 'rollback_failed') {
      kept += 1;
      warnings.push(
        `member ${row.user_id} is no longer muted but status is rollback_failed; row kept for manual review`,
      );
      continue;
    }
    if (row.status === 'restoring' || row.status === 'restore_failed') {
      needsRestore.push({ userId: row.user_id, status: row.status });
      continue;
    }
    stale.push(row.user_id);
  }

  const now = Date.now();
  let added = 0;
  let removed = 0;
  const sync = db.transaction(() => {
    const deleteRow = db.prepare('DELETE FROM muted_members WHERE guild_id = ? AND user_id = ?');
    for (const userId of stale) {
      deleteRow.run(guild.id, userId);
      removed += 1;
    }
    const insertRow = db.prepare(
      "INSERT INTO muted_members (guild_id, user_id, muted_at, status) VALUES (?, ?, ?, 'active')",
    );
    for (const userId of mutedIds) {
      if (!tracked.has(userId)) {
        insertRow.run(guild.id, userId, now);
        added += 1;
      }
    }
  });
  sync();

  // V14 Defect D: resume interrupted un-mutes. The internal cleanup runs the
  // same verified restore path as a normal guild cleanup (real-state check,
  // snapshot restore, row deleted only on success, 'restore_failed' on
  // failure). It is called directly, NOT via the public wrapper: this pass
  // already holds the per-guild queue slot, and enqueue is not re-entrant,
  // so a nested enqueue would deadlock behind the outer task.
  for (const { userId, status } of needsRestore) {
    try {
      await cleanupMutedMemberOnLeaveInternal(db, guild, userId);
      removed += 1;
    } catch (error) {
      kept += 1;
      const reason = error instanceof Error ? error.message : String(error);
      warnings.push(
        `member ${userId} has an interrupted restore (status '${status}'); retry failed (${reason}); row kept as 'restore_failed' for manual review`,
      );
    }
  }

  return { complete: true, added, removed, kept, warnings };
}