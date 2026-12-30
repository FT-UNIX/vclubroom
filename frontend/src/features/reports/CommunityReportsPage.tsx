import { ArrowLeftIcon } from "lucide-react";
import { BackLink } from "@/shared/ui/BackLink";
import { PageHeader } from "@/shared/ui/PageHeader";
import { useCommunityReports } from "./api";
import { ReportQueue } from "./ReportQueue";
import { ApiError } from "@/shared/api/errors";

/** /community/reports (E32-S03): reports about community posts and messages, for admins and community moderators. */
export function CommunityReportsPage() {
  const reports = useCommunityReports();
  const forbidden = reports.error instanceof ApiError && reports.error.status === 403;
  return (
    <div className="max-w-2xl">
      <BackLink to="/community" className="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline">
        <ArrowLeftIcon aria-hidden="true" className="size-4" /> Community
      </BackLink>
      <PageHeader title="Community reports" description="Open each one, remove it if it breaks the rules, then mark the report handled." />
      {/* #1064 AC-7: only a refusal says who sees them; any other failure is a failure, with Try again */}
      {forbidden ? <p className="text-sm">Only Community moderators see these reports.</p> : <ReportQueue query={reports} record={(login) => `/u/${encodeURIComponent(login)}`} />}   {/* #1125: moderators have no member list; a profile respects blocks */}
    </div>
  );
}
