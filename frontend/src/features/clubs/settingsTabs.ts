import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { can, membershipKeys, type MembershipView } from "@/features/membership";
import { useMe } from "@/features/auth";

/** Club settings tabs (08-frontend §4): each one needs its permission, Ownership is for owners. */
const SETTINGS_TABS: { path: string; what: string; label: string; visible: (membership: MembershipView | undefined) => boolean }[] = [
  { path: "profile", what: "the club's profile", label: "Profile", visible: (m) => can(m, "CLUB_SETTINGS_MANAGE") },
  { path: "requests", what: "join requests", label: "Join requests", visible: (m) => can(m, "MEMBER_APPROVE") },
  // CS2-1 (#1390): what waits for someone (requests, reports) first, so a report isn't off-screen on phones
  { path: "reports", what: "reports", label: "Reports", visible: (m) => can(m, "CONTENT_MODERATE") },
  { path: "invites", what: "invite links", label: "Invite links", visible: (m) => can(m, "MEMBER_APPROVE") },
  { path: "blocked", what: "blocked members", label: "Blocked", visible: (m) => can(m, "MEMBER_REMOVE") },          // #1185
  { path: "roles", what: "roles", label: "Roles", visible: (m) => can(m, "ROLE_MANAGE") },
  { path: "groups", what: "groups", label: "Groups", visible: (m) => can(m, "GROUP_MANAGE") },
  { path: "spaces", what: "spaces", label: "Spaces", visible: (m) => can(m, "SPACE_MANAGE") },
  { path: "emoji", what: "emoji", label: "Emoji", visible: (m) => can(m, "EMOJI_MANAGE") },             // E39-S01
  { path: "ownership", what: "ownership", label: "Ownership", visible: (m) => !!m?.owner },
];

/** A settings page's name for the tab's title: "Invite links" (· Robot Lab · Clubroom), "Club settings" for the rest. */
export function settingsTitle(rest: string): string {
  const path = rest.split(/[/?#]/)[1] ?? "";
  return SETTINGS_TABS.find((tab) => tab.path === path)?.label ?? "Club settings";
}

/**
 * OC-1 (#1475, MD-5): while a club waits for approval, its founder edits its profile (picture, banner, description);
 * nothing else has a tab until it's approved.
 */
export function visibleSettingsTabs(membership: MembershipView | undefined, status?: string, isFounder = false) {
  // #1876 (CL-1): until approval the founder isn't a member yet (membership/me says owner false), so being its founder
  // (the club's founderId) is what opens the profile tab
  if (status === "PENDING_APPROVAL") return membership?.owner || isFounder ? SETTINGS_TABS.filter((tab) => tab.path === "profile") : [];
  return SETTINGS_TABS.filter((tab) => tab.visible(membership));
}

/**
 * CM2-4 (#1079): the tab an address opens, when the viewer may not use it: its page says "You can't manage invite
 * links in Robot Lab." instead of half working. null when the address isn't a settings tab or may be used.
 */
export function deniedSettingsTab(pathname: string, membership: MembershipView | undefined, status?: string, isFounder = false) {
  const path = pathname.split("/settings/")[1]?.split(/[/?#]/)[0] ?? "";
  const tab = SETTINGS_TABS.find((t) => t.path === path);
  return tab && !visibleSettingsTabs(membership, status, isFounder).includes(tab) ? tab : null;
}

/** #1876: whether the person looking founded this club (the club's founderId), for a club still waiting for approval. */
export function useIsFounder(club: { founderId?: string }): boolean {
  const { data: me } = useMe();
  return !!me?.id && !!club.founderId && me.id === club.founderId;
}

/**
 * FS-1 (#1876): the status the settings tabs go by, and whether the viewer founded the club. On approval the club comes
 * back ACTIVE before membership/me says its founder is an owner; until membership/me has been fetched again after that
 * change, the founder keeps the pending club's Profile tab, so it never looks lost for a moment. Worked out while
 * rendering (not in an effect), so the very render that first sees ACTIVE already has it.
 */
export function useSettingsStatus(club: { id?: string; status?: string; founderId?: string },
                                  membership: { dataUpdatedAt: number }) {
  const founder = useIsFounder(club);
  const queryClient = useQueryClient();
  const [seen, setSeen] = useState(club.status);
  const [approvedAt, setApprovedAt] = useState<number | null>(null);   // membership/me's fetch time when it was approved
  if (seen !== club.status) {
    setSeen(club.status);
    setApprovedAt(seen === "PENDING_APPROVAL" && club.status === "ACTIVE" ? membership.dataUpdatedAt : null);
  }
  const waiting = founder && approvedAt !== null && membership.dataUpdatedAt <= approvedAt;
  useEffect(() => {
    if (waiting && club.id) void queryClient.invalidateQueries({ queryKey: membershipKeys.me(club.id) });
  }, [waiting, club.id, queryClient]);
  return { status: waiting ? "PENDING_APPROVAL" : club.status, founder };
}
