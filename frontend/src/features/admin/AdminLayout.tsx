import { Link, NavLink, Outlet, useLocation } from "@/shared/navigation";
import { useAdminClubContentReports, useAdminReports, useCommunityReports } from "@/features/reports";
import { cn } from "@/shared/lib/utils";
import { CURRENT_TAB } from "@/shared/ui/currentMark";
import { useOwnerlessClubs, usePendingClubCount, usePendingRevivalCount } from "./api";
import { useHealthState } from "./OpsCard";

/** Sections by job (E34-S06, U-10). `also` lists the pages that belong to a section. */
const SECTIONS: { path: string; label: string; also?: string[] }[] = [
  { path: "", label: "Overview" },
  { path: "clubs", label: "Clubs", also: ["approvals", "revivals"] },
  { path: "people", label: "People", also: ["users"] },
  { path: "reports", label: "Reports" },
  { path: "rules", label: "Rules" },
  { path: "apps", label: "Apps" },
  { path: "campus-groups", label: "Campus groups" },
  { path: "community", label: "Community", also: ["community-emoji"] },
  { path: "health", label: "Health" },
  { path: "audit", label: "Audit log" },
  { path: "settings", label: "Settings" },
];

/** The Clubs section's own tabs: what waits for a decision, then every club. */
const CLUB_PAGES = [
  { path: "approvals", label: "To approve" },
  { path: "revivals", label: "Revivals" },
  { path: "clubs", label: "All clubs" },
];

/**
 * Admin console frame (E15-S01, E34-S06): a rail on laptops, scrolling tabs on phones, each section with a count of
 * what waits in it.
 */
export function AdminLayout() {
  const { pathname } = useLocation();
  const page = pathname.replace(/^\/admin\/?/, "").split("/")[0] ?? "";
  const approvals = usePendingClubCount();
  const revivals = usePendingRevivalCount();
  const { data: reports } = useAdminClubContentReports();
  const { data: peopleReports } = useAdminReports();
  const { data: communityReports } = useCommunityReports();
  const { data: ownerless } = useOwnerlessClubs();
  const health = useHealthState();
  const orphans = ownerless?.items?.length ?? 0;
  // #1064 AC-7: Reports adds up every queue on its page (AC-13); Clubs counts what waits for a decision, so it
  // matches To approve and Revivals (AC-12): clubs with no owner keep their count on All clubs
  const counts: Record<string, number> = {
    clubs: approvals + revivals,
    reports: (reports?.totalElements ?? reports?.items?.length ?? 0) + (peopleReports?.length ?? 0) + (communityReports?.length ?? 0),
  };
  const clubCounts: Record<string, number> = { approvals, revivals, clubs: orphans };
  const current = SECTIONS.find(({ path, also }) => path === page || also?.includes(page))?.path ?? "";

  return (
    // TW-1 (#1758, AC-2): the rail beside the page from md (768 px), as Settings
    <div className="md:grid md:grid-cols-[13rem_minmax(0,1fr)] md:gap-10">
      <nav aria-label="Admin" className="-mx-4 mb-6 overflow-x-auto border-b px-4 md:mx-0 md:mb-0 md:border-0 md:px-0">
        <p className="hidden px-3 pb-3 font-display text-[1.75rem] leading-none md:block">Admin</p>
        <ul className="flex gap-1 md:flex-col">
          {SECTIONS.map(({ path, label }) => {
            const n = counts[path] ?? 0;
            const warn = path === "health" && health === "late";
            const active = current === path;
            return (
              <li key={label} className="shrink-0">
                <Link to={`/admin/${path}`} aria-current={active ? "page" : undefined}
                         aria-label={n > 0 ? `${label}, ${n} waiting` : warn ? `${label}, something is late` : undefined}
                         className={cn(
                           // VS-13 (#1111): the ring inside, as the club tabs': the row scrolls sideways and its edges would cut it
                           "relative flex min-h-11 items-center gap-2 rounded-md px-3 text-sm font-semibold outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring md:min-h-10",
                           // UXW-41: a bar under it in the phone's row, at the start edge in the desktop rail; never the fill
                           // CB-1: the phone row's bar is CURRENT_TAB's (rounded, inset as the other tabs)
                           active ? cn(CURRENT_TAB, "md:after:hidden md:hover:bg-muted md:before:absolute md:before:inset-y-1.5 md:before:start-0 md:before:w-[3px] md:before:rounded-full md:before:bg-primary forced-colors:before:bg-[CanvasText]")
                             : "text-muted-foreground hover:text-foreground md:hover:bg-muted",
                         )}>
                  {label}
                  {n > 0 && <span aria-hidden="true" className="ml-auto min-w-5 rounded-sm bg-destructive px-1 text-center text-xs leading-5 font-bold text-on-destructive">{n}</span>}
                  {warn && <span aria-hidden="true" className="ml-auto rounded-sm bg-destructive px-1.5 text-xs leading-5 font-bold text-on-destructive">!</span>}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
      <section className="min-w-0">
        {current === "clubs" && (
          <nav aria-label="Clubs" className="mb-4 flex flex-wrap gap-2">
            {CLUB_PAGES.map(({ path, label }) => (
              <NavLink key={path} to={`/admin/${path}`}
                       className={({ isActive }) => cn("rounded-md px-3 py-1.5 text-sm font-semibold", isActive ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:text-foreground")}>
                {label}{(clubCounts[path] ?? 0) > 0 && ` (${clubCounts[path]})`}
              </NavLink>
            ))}
          </nav>
        )}
        <Outlet />
      </section>
    </div>
  );
}
