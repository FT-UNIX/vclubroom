import { useOutletContext } from "@/shared/navigation";
import { useClubReports } from "./api";
import { ReportQueue } from "./ReportQueue";
import { isolate } from "@/shared/lib/bidi";

/** Club settings › Reports (E25-S02), for members who may moderate content: delete it where it is, then mark handled. */
export function ClubReportsPage() {
  const club = useOutletContext<{ id?: string; name?: string; status?: string; slug?: string }>();
  const reports = useClubReports(club.id ?? "");
  // CM2-4 (#1079): an archived club's reports stay readable for its owners, with nothing to decide
  const archived = club.status === "ARCHIVED";
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        {archived ? `${isolate(club.name ?? "This club")} is archived. Reports stay here to read.`
          : "Open a report to see it in place and remove it if it breaks the rules, then mark it handled."}
      </p>
      <ReportQueue query={reports} readOnly={archived} record={(login) => `/c/${club.slug}/members?q=${encodeURIComponent(login)}`} />
    </div>
  );
}
