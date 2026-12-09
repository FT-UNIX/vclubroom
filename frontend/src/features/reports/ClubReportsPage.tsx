import { useOutletContext } from "@/shared/navigation";
import { useClubReports } from "./api";
import { ReportQueue } from "./ReportQueue";

/** Club settings › Reports (E25-S02), for members who may moderate content: delete it where it is, then mark handled. */
export function ClubReportsPage() {
  const club = useOutletContext<{ id?: string }>();
  const { data, isPending } = useClubReports(club.id ?? "");
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">Open a report to see it in place and delete it if it breaks the rules, then mark it handled.</p>
      <ReportQueue reports={data} isPending={isPending} />
    </div>
  );
}
