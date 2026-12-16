export type ModerationAction = 'timeout' | 'kick' | 'ban';

export interface MemberInfo {
  id: string;
  /** Position of the member's highest role in the guild role hierarchy. */
  topRolePosition: number;
}

/**
 * Returns null when `actor` may act on `target`, else a French refusal reason.
 * Rules: no self-moderation; role hierarchy — the target's top role must be
 * strictly below the actor's top role.
 */
export function checkCanActOn(actor: MemberInfo, target: MemberInfo): string | null {
  if (actor.id === target.id) {
    return 'Tu ne peux pas appliquer une action de modération sur toi-même.';
  }
  if (target.topRolePosition >= actor.topRolePosition) {
    return "Ce membre a un rôle plus élevé (ou égal) que le tien : la hiérarchie des rôles t'empêche de le modérer.";
  }
  return null;
}