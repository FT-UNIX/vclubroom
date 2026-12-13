import { can, type MembershipView } from "@/features/membership";

/** Club settings tabs (08-frontend §4): each one needs its permission, Ownership is for owners. */
const SETTINGS_TABS: { path: string; label: string; visible: (membership: MembershipView | undefined) => boolean }[] = [
  { path: "profile", label: "Profile", visible: (m) => can(m, "CLUB_SETTINGS_MANAGE") },
  { path: "requests", label: "Join requests", visible: (m) => can(m, "MEMBER_APPROVE") },
  { path: "invites", label: "Invite links", visible: (m) => can(m, "MEMBER_APPROVE") },
  { path: "blocked", label: "Blocked", visible: (m) => can(m, "MEMBER_REMOVE") },          // #1185
  { path: "roles", label: "Roles", visible: (m) => can(m, "ROLE_MANAGE") },
  { path: "groups", label: "Groups", visible: (m) => can(m, "GROUP_MANAGE") },
  { path: "spaces", label: "Spaces", visible: (m) => can(m, "SPACE_MANAGE") },
  { path: "emoji", label: "Emoji", visible: (m) => can(m, "EMOJI_MANAGE") },             // E39-S01
  { path: "reports", label: "Reports", visible: (m) => can(m, "CONTENT_MODERATE") },
  { path: "ownership", label: "Ownership", visible: (m) => !!m?.owner },
];

/**
 * R2C-9 (#1079): an archived club can't change, but its open reports can still be closed, so its moderators keep
 * Reports and nothing else.
 */
export function visibleSettingsTabs(membership: MembershipView | undefined, archived = false) {
  return SETTINGS_TABS.filter((tab) => tab.visible(membership) && (!archived || tab.path === "reports"));
}
