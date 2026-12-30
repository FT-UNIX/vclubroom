import { ExternalLinkIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "@/shared/navigation";
import { jumpTo } from "@/shared/lib/jumpTo";
import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
import { EmptyState } from "@/shared/ui/EmptyState";
import { ErrorState } from "@/shared/ui/ErrorState";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Skeleton } from "@/shared/ui/skeleton";
import { useAdminClubContentReports, useAdminReports, useCommunityReports, useDecideReport } from "./api";
import { ReportQueue, reportIdsOf } from "./ReportQueue";
import { toastError } from "@/shared/ui/toastError";
import { failedLoad } from "@/shared/ui/failedLoad";
import { RelativeTime } from "@/shared/ui/RelativeTime";

/**
 * /admin/reports (E34-S06, U-10): one place for every open report. Club content from every club first (its moderators
 * can decide too), then reports about people and direct messages.
 */
export function AdminReportsPage() {
  const reports = useAdminReports();
  const clubContent = useAdminClubContentReports();
  const community = useCommunityReports();
  // NM-3 (#1673): ?report={id} from a notice, whichever queue it's in (a club row stands for all its reports): brought
  // into view, marked and focused once; "isn't available" only when every queue has loaded and none has it
  const [params] = useSearchParams();
  const wanted = params.get("report");
  const loaded = reports.isSuccess && clubContent.isSuccess && community.isSuccess;
  const ids = new Set<string>([
    ...(reports.data ?? []).flatMap(reportIdsOf),                     // G-7: any report of a grouped row
    ...(clubContent.data?.items ?? []).flatMap((row) => row.reportIds ?? [row.report?.id ?? ""]),
    ...(community.data ?? []).flatMap(reportIdsOf),
  ]);
  const [found, setFound] = useState<string | null>(null);
  if (wanted && found !== wanted && ids.has(wanted)) setFound(wanted);
  useEffect(() => {
    const row = found ? document.querySelector<HTMLElement>(`[data-report-ids~="${CSS.escape(found)}"]`) : null;
    if (row) jumpTo(row);
  }, [found]);
  const missing = !!wanted && loaded && found !== wanted && !ids.has(wanted);
  return (
    <>
      <PageHeader title="Reports" description="Every open report, longest waiting first." />
      <div className="space-y-10">
        {missing && <p role="status" className="rounded-xl bg-muted px-4 py-3 text-sm">This report isn't available.</p>}
        <ClubContentQueue />
        <section aria-labelledby="people-reports" className="space-y-3">
          <h2 id="people-reports" className="text-lg font-bold">People and direct messages</h2>
          <ReportQueue query={reports} deepLink={false} record={(login) => `/admin/people?q=${encodeURIComponent(login)}`} />
        </section>
        <CommunityQueue />
      </div>
    </>
  );
}

/**
 * #1064 AC-7, RP-15: "Every open report" includes the Community's. They're decided on Community moderation, where
 * the room and the post are, so this says how many wait and leads there.
 */
function CommunityQueue() {
  const { data, isPending, isError, refetch, isFetching } = useCommunityReports();
  const n = data?.length ?? 0;
  return (
    <section aria-labelledby="community-reports" className="space-y-3">
      <h2 id="community-reports" className="text-lg font-bold">Community</h2>
      {isPending ? <Skeleton className="h-16" /> : isError ? <ErrorState what="the Community reports" onRetry={refetch} retrying={isFetching} /> : (
        // #1673: a Community report's link lands here, where Community moderation is one step away
        <div data-report-ids={(data ?? []).flatMap(reportIdsOf).join(" ")} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4 text-sm">
          <p>{n === 0 ? "No open Community reports." : n === 1 ? "1 open Community report." : `${n} open Community reports.`}</p>
          {n > 0 && <Link to="/community/reports" className="font-semibold text-link underline-offset-4 hover:underline">Open Community reports</Link>}
        </div>
      )}
    </section>
  );
}

function ClubContentQueue() {
  const query = useAdminClubContentReports();
  const { data, isPending } = query;
  const decide = useDecideReport();
  const rows = data?.items ?? [];

  // RM-1 (#1702, PT-30): the row being decided, and which way: that button is busy, the others wait (aria-disabled)
  const [settling, setSettling] = useState<{ key: string; handled: boolean } | null>(null);

  async function settle(reportIds: string[], handled: boolean) {
    if (settling) return;
    setSettling({ key: reportIds.join(","), handled });
    try {
      // G-2 (#1763): one decision closes every report of the row (#764); deciding the others after it would 409 and name
      // the admin themself as who already decided
      await decide.mutateAsync({ reportId: reportIds[0], handled });
      toast.success(handled ? "Marked handled. Everyone who reported it is told." : "Dismissed. Everyone who reported it is told no rule was broken.");   // F426: see ReportQueue
    } catch (error) {
      toastError(error, "save your decision");   // #1348
    } finally {
      setSettling(null);
    }
  }

  return (
    <section aria-labelledby="club-reports" className="space-y-3">
      <h2 id="club-reports" className="text-lg font-bold">Club content{rows.length > 0 && ` (${data?.totalElements ?? rows.length})`}</h2>
      {isPending ? <Skeleton className="h-24" /> : failedLoad(query, "the reports", { compact: true }) ?? (rows.length === 0 ? (
        <EmptyState pose="nap" title="Nothing reported" description="Posts, comments and chat messages reported in any club show up here." />
      ) : (
        <ul className="divide-y rounded-xl border bg-card">
          {rows.map((row) => {
            const r = row.report ?? {};
            const ids = row.reportIds ?? (r.id ? [r.id] : []);
            return (
              <li key={r.id} data-report-ids={ids.join(" ")} className="space-y-2 p-4">
                <p className="font-mono text-xs text-muted-foreground">
                  <Link to={`/c/${row.clubSlug}`} className="hover:underline">{row.clubName}</Link>
                  {" · "}{(r.targetType ?? "").toLowerCase().replaceAll("_", " ")}
                  {" · "}{row.reporters ?? 1} {(row.reporters ?? 1) === 1 ? "report" : "reports"}
                  {row.firstReportedAt && <> · first reported <RelativeTime value={row.firstReportedAt} /></>}
                </p>
                <p className="font-semibold">{r.reason}</p>
                {r.excerpt && <p className="line-clamp-3 text-sm break-words text-muted-foreground">{r.excerpt}</p>}
                {r.deleted && <p className="text-sm text-muted-foreground">Already removed.</p>}
                <div className="flex flex-wrap items-center gap-2">
                  {r.link && !r.deleted && (
                    <Link to={r.link} className="mr-auto inline-flex items-center gap-1 text-sm font-semibold text-link hover:underline">
                      Open <ExternalLinkIcon aria-hidden="true" className="size-4" />
                    </Link>
                  )}
                  <Button variant="outline" size="sm" busy={settling?.key === ids.join(",") && !settling.handled}
                          aria-disabled={(!!settling && !(settling.key === ids.join(",") && !settling.handled)) || undefined}
                          onClick={() => void settle(ids, false)}>Dismiss</Button>
                  <Button size="sm" busy={settling?.key === ids.join(",") && settling.handled}
                          aria-disabled={(!!settling && !(settling.key === ids.join(",") && settling.handled)) || undefined}
                          onClick={() => void settle(ids, true)}>Mark handled</Button>
                </div>
              </li>
            );
          })}
        </ul>
      ))}
    </section>
  );
}
