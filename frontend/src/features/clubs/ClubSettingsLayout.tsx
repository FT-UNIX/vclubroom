import { LockIcon } from "lucide-react";
import { Link, Navigate, NavLink, Outlet, useLocation, useParams } from "@/shared/navigation";
import { isolate } from "@/shared/lib/bidi";
import { can, useJoinRequests, useMyMembership } from "@/features/membership";
import { Badge } from "@/shared/ui/badge";
import { EmptyState } from "@/shared/ui/EmptyState";
import { FullPageSpinner } from "@/shared/ui/FullPageSpinner";
import { PageHeader } from "@/shared/ui/PageHeader";
import { TabRow, tabClass } from "@/shared/ui/TabRow";
import { useCurrentClub } from "./currentClub";
import { deniedSettingsTab, visibleSettingsTabs } from "./settingsTabs";
import { failedLoad } from "@/shared/ui/failedLoad";

/** /c/:slug/settings/*: one tab per permission the viewer holds, the open tab below. */
export function ClubSettingsLayout() {
  const club = useCurrentClub();
  const { slug = "" } = useParams();   // the address's: ClubLayout already sent an old one to the club's current
  const membershipQuery = useMyMembership(club.id ?? "");
  const membership = membershipQuery.data;
  const { data: requests } = useJoinRequests(club.id ?? "", can(membership, "MEMBER_APPROVE"));
  const { pathname } = useLocation();

  // ES-1 (#1289): a failed load says so, with Try again, instead of spinning forever
  const failed = failedLoad(membershipQuery, "this club's settings");
  if (failed) return failed;
  if (!membership) return <FullPageSpinner />;
  const tabs = visibleSettingsTabs(membership, club.status);
  // CM2-4 (#1079): a page opened by its address without the permission says so, with the way back
  const denied = deniedSettingsTab(pathname, membership, club.status);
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
            </NavLink>
          </li>
        ))}
      </TabRow>
      <Outlet context={club} />
    </div>
  );
}

/** /c/:slug/settings: opens the first tab the viewer may use (the layout handles "none"). */
export function ClubSettingsIndex() {
  const club = useCurrentClub();
  const { slug = "" } = useParams();
  const { data: membership } = useMyMembership(club.id ?? "");
  const first = visibleSettingsTabs(membership, club.status)[0];
  return first ? <Navigate to={`/c/${slug}/settings/${first.path}`} replace /> : null;
}
