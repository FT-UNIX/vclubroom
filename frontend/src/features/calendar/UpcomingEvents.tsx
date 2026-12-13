import { Link } from "@/shared/navigation";
import { formatDateTime } from "@/shared/lib/dates";
import { Skeleton } from "@/shared/ui/skeleton";
import { useClubCalendar } from "./api";
import { upcomingRange } from "./keys";
import { failedLoad } from "@/shared/ui/failedLoad";

/** The club's next three scheduled events, for the club page's side panel. */
export function UpcomingEvents({ clubId }: { clubId: string }) {
  const calendar = useClubCalendar(clubId, upcomingRange());
  const { data, isPending } = calendar;
  const next = (data ?? []).filter((item) => item.status === "SCHEDULED").slice(0, 3);

  if (isPending) return <Skeleton className="h-10" aria-hidden="true" />;
  const failed = failedLoad(calendar, "upcoming events", { compact: true });   // never "Nothing planned yet" after a failure
  if (failed) return failed;
  if (next.length === 0) return <p className="text-sm text-muted-foreground">Nothing planned yet.</p>;
  return (
    <ul className="space-y-2 text-sm">
      {next.map((item) => (
        <li key={item.id}>
          <Link to={`/events/${item.id}`} className="font-medium hover:underline">{item.title}</Link>
          {item.start && <p className="text-xs text-muted-foreground">{formatDateTime(item.start)}</p>}
        </li>
      ))}
    </ul>
  );
}
