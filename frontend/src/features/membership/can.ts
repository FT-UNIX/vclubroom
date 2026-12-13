import type { ClubPermission, ClubRole, Member, MembershipView } from "./api";

/** Every club permission (an owner holds them all), as the API names them. */
const ALL: ClubPermission[] = [
  "CLUB_SETTINGS_MANAGE", "MEMBER_APPROVE", "MEMBER_REMOVE", "ROLE_MANAGE", "GROUP_MANAGE", "SPACE_MANAGE", "SPACE_ACCESS_ALL",
  "CONTENT_MODERATE", "EVENT_MANAGE", "GOALS_MANAGE", "EMOJI_MANAGE",
];

/**
 * Whether my membership grants a club permission (owners and admins hold them all). The UI hides what this
 * denies; the backend checks every action again anyway.
 */
export function can(membership: MembershipView | undefined, permission: ClubPermission): boolean {
  return membership?.permissions?.includes(permission) ?? false;
}

/**
 * R2C-1 (#1079, BR-14b): what a member can do, from the roles they hold (an owner's role does everything). Undefined
 * while the club's roles haven't loaded.
 */
export function permissionsOf(member: Member, roles: ClubRole[] | undefined): Set<ClubPermission> | undefined {
  if (!roles) return undefined;
  const byId = new Map(roles.map((role) => [role.id, role]));
  const theirs = new Set<ClubPermission>();
  for (const held of member.roles ?? []) {
    const role = byId.get(held.id);
    if (role?.owner) return new Set(ALL);
    (role?.permissions ?? []).forEach((p) => theirs.add(p));
  }
  if (member.owner) return new Set(ALL);
  return theirs;
}

/**
 * The server's rule for acting on someone (MemberRank): removing them or changing their roles needs every permission
 * they hold. True when they can do something I can't, or while that isn't known yet.
 */
export function isAbove(member: Member, roles: ClubRole[] | undefined, membership: MembershipView | undefined): boolean {
  const theirs = permissionsOf(member, roles);
  if (!theirs) return true;
  const mine = new Set(membership?.permissions ?? []);
  return [...theirs].some((p) => !mine.has(p));
}
