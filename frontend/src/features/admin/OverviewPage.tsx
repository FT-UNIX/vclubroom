import { Link } from "@/shared/navigation";
import { useAdminClubContentReports } from "@/features/reports";
import { cn } from "@/shared/lib/utils";
import { PageHeader } from "@/shared/ui/PageHeader";
import { useOwnerlessClubs, usePendingClubCount, usePendingRevivalCount } from "./api";
import { useHealthState } from "./OpsCard";

/**
 * /admin, the Overview (E34-S06, U-10): only what needs an admin now, each card leading to where it gets done. When
 * nothing waits, it says so.
 */
export function OverviewPage() {
  const approvals = usePendingClubCount();
  const revivals = usePendingRevivalCount();
  const { data: reports } = useAdminClubContentReports();
  const { data: ownerless } = useOwnerlessClubs();
  const health = useHealthState();
  const openReports = reports?.totalElements ?? reports?.items?.length ?? 0;
  const orphans = ownerless?.items?.length ?? 0;

  const cards = [
    { n: approvals, label: approvals === 1 ? "club to approve" : "clubs to approve", to: "/admin/approvals" },
    { n: revivals, label: revivals === 1 ? "revival request" : "revival requests", to: "/admin/revivals" },
    { n: openReports, label: openReports === 1 ? "reported club post" : "reported club posts", to: "/admin/reports" },
    { n: orphans, label: orphans === 1 ? "club with no owner" : "clubs with no owner", to: "/admin/clubs?ownerless=1" },
  ].filter((c) => c.n > 0);

  return (
    <>
      <PageHeader title="Needs you" />
      {health === "late" && (
        <Link to="/admin/health" className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-destructive/40 bg-destructive/5 p-4 font-semibold text-destructive-ink">
          Something on the platform is late. <span className="text-sm underline">Open Health</span>
        </Link>
      )}
      {cards.length === 0 && health !== "late" ? (
        <p className="rounded-xl border border-dashed p-6 text-center text-muted-foreground">Nothing waits for you. All caught up.</p>
      ) : (
        <ul className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {cards.map(({ n, label, to }) => (
            <li key={to}>
              <Link to={to} className={cn("block h-full rounded-xl border bg-card p-4 hover:bg-muted/50")}>
                <span className="block font-display text-[44px] leading-none">{n}</span>
                <span className="block text-sm font-semibold">{label}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-6 text-sm text-muted-foreground">
        Reports about people and direct messages are in <Link to="/admin/reports" className="text-link underline">Reports</Link>; every admin action is in the <Link to="/admin/audit" className="text-link underline">Audit log</Link>.
      </p>
    </>
  );
}
