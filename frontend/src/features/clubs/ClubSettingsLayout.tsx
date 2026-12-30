import { LockIcon } from "lucide-react";
import { useClubReports } from "@/features/reports";
import { ApiError } from "@/shared/api/errors";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { Link, Navigate, NavLink, Outlet, useLocation, useNavigate, useParams } from "@/shared/navigation";
import { isolate } from "@/shared/lib/bidi";
import { can, membershipKeys, useJoinRequests, useMyMembership } from "@/features/membership";
import { Badge } from "@/shared/ui/badge";
import { EmptyState } from "@/shared/ui/EmptyState";
import { FullPageSpinner } from "@/shared/ui/FullPageSpinner";
import { PageHeader } from "@/shared/ui/PageHeader";
import { TabRow, tabClass } from "@/shared/ui/TabRow";
import { useCurrentClub } from "./currentClub";
import { deniedSettingsTab, useSettingsStatus, visibleSettingsTabs } from "./settingsTabs";
import { failedLoad } from "@/shared/ui/failedLoad";

/** /c/:slug/settings/*: one tab per permission the viewer holds, the open tab below. */
export function ClubSettingsLayout() {
  const club = useCurrentClub();
  const { slug = "" } = useParams();   // the address's: ClubLayout already sent an old one to the club's current
  const membershipQuery = useMyMembership(club.id ?? "");
  const membership = membershipQuery.data;
  const { data: requests } = useJoinRequests(club.id ?? "", can(membership, "MEMBER_APPROVE"));
  const { pathname } = useLocation();
  // R7B-18, CS2-1 (#1465, #1390): Reports carries its count, as Join requests does
  const { data: reports } = useClubReports(can(membership, "CONTENT_MODERATE") ? club.id ?? "" : "");
  // #1876: a pending club's founder, before approval; FS-1: and for the moment after it
  const { status, founder } = useSettingsStatus(club, membershipQuery);
  useLostTab(club.id ?? "", club.name, status, slug, pathname, membership, founder);

  // ES-1 (#1289): a failed load says so, with Try again, instead of spinning forever
  const failed = failedLoad(membershipQuery, "this club's settings");
  if (failed) return failed;
  if (!membership) return <FullPageSpinner />;
  const tabs = visibleSettingsTabs(membership, status, founder);
  // CM2-4 (#1079): a page opened by its address without the permission says so, with the way back
  const denied = deniedSettingsTab(pathname, membership, status, founder);
  // CS-1 (#1456): a tab lost while open goes on to the first one left (useLostTab); "Nothing to manage here" when none
  if (denied && tabs.length === 0) {
    return <EmptyState icon={LockIcon} title="Nothing to manage here" description="Club settings are for owners and members with a management role." />;
  }
  if (denied) {
    return (
      <EmptyState icon={LockIcon} title={`You can't manage ${denied.what} in ${isolate(club.name ?? "this club")}.`}
                  action={<Link to={`/c/${slug}`} className="text-link text-sm underline underline-offset-4">Back to {isolate(club.name ?? "the club")}</Link>} />
    );
  }
  if (tabs.length === 0) {
    return <EmptyState icon={LockIcon} title="Nothing to manage here" description="Club settings are for owners and members with a management role." />;
  }
  const pending = requests?.length ?? 0;
  const open = reports?.length ?? 0;
  return (
    <div className="space-y-6">
      <PageHeader level={2} title="Club settings" />
      {/* The club tabs' look (TabRow): the current one has the 3 px bar and aria-current="page" (S05 design review).
          Absolute addresses: the Next.js app's links don't resolve "roles" against the route as React Router does. */}
      <TabRow label="Club settings">
        {tabs.map(({ path, label }) => (
          <li key={path}>
            <NavLink to={`/c/${slug}/settings/${path}`} className={({ isActive }) => tabClass(isActive)}>
              {label}
              {path === "requests" && pending > 0 && <Badge aria-label={`${pending} pending`}>{pending}</Badge>}
              {path === "reports" && open > 0 && <Badge aria-label={`${open} open reports`}>{open}</Badge>}{/* #1390: "{n} open reports", beside "{n} pending" */}
            </NavLink>
          </li>
        ))}
      </TabRow>
      <Outlet context={club} />
    </div>
  );
}

/**
 * CS-1 (#1456): a role taken away while a tab is open. The tab's page gets 403s, so the membership is asked again; once
 * it says the tab isn't mine any more, the first tab I still have opens (replacing the address) with "You don't manage
 * Roles in Robot Lab any more."; with none left, the layout's "Nothing to manage here". A tab I never had keeps CM2-4's
 * page.
 */
function useLostTab(clubId: string, clubName: string | undefined, status: Parameters<typeof visibleSettingsTabs>[1],
                    slug: string, pathname: string, membership: Parameters<typeof visibleSettingsTabs>[0], founder = false) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  useEffect(() => {
    if (!clubId) return;
    return queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== "updated" || event.action.type !== "error") return;
      // #1390: a settings page's 403, never the membership's own, which would ask itself again and loop
      const [scope, , what] = event.query.queryKey as readonly unknown[];
      if (scope === "club" && what === "membership") return;
      const error = event.action.error;
      if (error instanceof ApiError && error.status === 403) void queryClient.invalidateQueries({ queryKey: membershipKeys.me(clubId) });
    });
  }, [clubId, queryClient]);
  const held = useRef<{ tab: string; status?: string } | null>(null);   // the tab open while it was mine
  const tab = pathname.split("/settings/")[1]?.split(/[/?#]/)[0] ?? "";
  const denied = membership ? deniedSettingsTab(pathname, membership, status, founder) : null;
  useEffect(() => {
    if (!membership || !tab) return;
    if (!denied) { held.current = { tab, status }; return; }
    if (held.current?.tab !== tab) return;                      // never mine here: CM2-4's page says so
    const approved = held.current.status === "PENDING_APPROVAL" && status === "ACTIVE";
    held.current = null;
    const first = visibleSettingsTabs(membership, status, founder)[0];
    // FS-1: the club being approved is never "you don't manage it any more"
    if (!approved) toast.info(`You don't manage ${denied.label} in ${isolate(clubName ?? "this club")} any more.`);   // rtl-ok: denied.label is a settings tab's own label
    if (first) void navigate(`/c/${slug}/settings/${first.path}`, { replace: true });
  }, [membership, denied, tab, status, slug, clubName, navigate, founder]);
}

/** /c/:slug/settings: opens the first tab the viewer may use (the layout handles "none"). */
export function ClubSettingsIndex() {
  const club = useCurrentClub();
  const { slug = "" } = useParams();
  const membershipQuery = useMyMembership(club.id ?? "");
  const { status, founder } = useSettingsStatus(club, membershipQuery);
  const first = visibleSettingsTabs(membershipQuery.data, status, founder)[0];
  return first ? <Navigate to={`/c/${slug}/settings/${first.path}`} replace /> : null;
}
