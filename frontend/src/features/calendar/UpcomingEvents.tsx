import { Link } from "@/shared/navigation";
import { formatDateTime } from "@/shared/lib/dates";
import { Skeleton } from "@/shared/ui/skeleton";
import { useClubCalendar } from "./api";
import { upcomingRange } from "./keys";

/** The club's next three scheduled events, for the club page's side panel. */
export function UpcomingEvents({ clubId, suggest }: {
  clubId: string;
  /** QS-3 (#1181): with nothing planned, members are pointed at a channel to suggest something. */
  suggest?: { name: string; to: string };
}) {
  const { data, isPending } = useClubCalendar(clubId, upcomingRange());
  const next = (data ?? []).filter((item) => item.status === "SCHEDULED").slice(0, 3);

  if (isPending) return <Skeleton className="h-10" aria-hidden="true" />;
  if (next.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        Nothing planned yet.{suggest && <> Suggest something in <Link to={suggest.to} className="font-semibold text-link hover:underline"># {suggest.name}</Link>.</>}
      </p>
    );
  }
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
