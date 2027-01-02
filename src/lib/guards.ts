export type ModerationAction = 'timeout' | 'kick' | 'ban';

export interface MemberInfo {
  id: string;
  /** Position of the member's highest role in the guild role hierarchy. */
  topRolePosition: number;
  /** True for the guild owner, who outranks every role regardless of position. */
  isGuildOwner?: boolean;
}

export interface PermissionChecker {
  has(permission: bigint): boolean;
}

/** Check an in-code permission requirement, with guild owner override. */
export function hasRequiredPermission(
  permissions: PermissionChecker | null,
  required: bigint,
  isGuildOwner = false,
): boolean {
  if (isGuildOwner) return true;
  return permissions !== null && permissions.has(required);
}

/**
 * Returns null when `actor` may act on `target`, else a French refusal reason.
 * Rules: no self-moderation; role hierarchy — the target's top role must be
 * strictly below the actor's top role, and the guild owner outranks everyone.
 */
export function checkCanActOn(actor: MemberInfo, target: MemberInfo): string | null {
  if (actor.id === target.id) {
    return 'Tu ne peux pas appliquer une action de modération sur toi-même.';
  }
  const actorRank = actor.isGuildOwner === true ? Number.POSITIVE_INFINITY : actor.topRolePosition;
  const targetRank = target.isGuildOwner === true ? Number.POSITIVE_INFINITY : target.topRolePosition;
  if (targetRank >= actorRank) {
    return "Ce membre a un rôle plus élevé (ou égal) que le tien : la hiérarchie des rôles t'empêche de le modérer.";
  }
  return null;
}