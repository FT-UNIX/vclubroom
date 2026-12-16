import { PersonLink } from "@/shared/ui/PersonLink";
import { ErrorState } from "@/shared/ui/ErrorState";
import { Skeleton } from "@/shared/ui/skeleton";
import { Badge } from "@/shared/ui/badge";
import { ClubAvatar } from "@/shared/ui/ClubAvatar";
import { useAttendees } from "./api";

/** Who is coming: going first, then maybe, by name. */
export function Attendees({ eventId }: { eventId: string }) {
  const query = useAttendees(eventId);
  const attendees = query.data;
  // EM-6 (#1734): never nothing while it loads or after a failure: the heading, then rows or why there are none (GB-1)
  if (!attendees) {
    return (
      <section aria-labelledby="attendees-heading" className="space-y-2">
        <h2 id="attendees-heading" className="text-base font-semibold">Who's coming</h2>
        {query.isError
          ? <ErrorState compact what="who's coming" onRetry={() => void query.refetch()} retrying={query.isRefetching} />
          : <div aria-hidden="true" className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-8 w-48 rounded-full" />)}</div>}
      </section>
    );
  }
  return (
    <section aria-labelledby="attendees-heading" className="space-y-2">
      <h2 id="attendees-heading" className="text-base font-semibold">Who's coming</h2>
      {attendees.length === 0
        ? <p className="text-sm text-muted-foreground">Nobody has answered yet.</p>
        : (
          <ul className="flex flex-wrap gap-2">
            {attendees.map(({ user, status }) => (
              <li key={user?.id} className="flex items-center gap-2 rounded-full border py-1 pr-3 pl-1 text-sm">
                <ClubAvatar name={user?.displayName ?? ""} url={user?.avatarUrl} size="sm" />
                <PersonLink login={user?.login} name={user?.displayName} />
                {status === "INTERESTED" && <Badge variant="secondary">Maybe</Badge>}
              </li>
            ))}
          </ul>
        )}
    </section>
  );
}
