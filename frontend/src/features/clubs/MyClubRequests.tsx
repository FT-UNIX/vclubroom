import { InboxIcon } from "lucide-react";
import { Link } from "@/shared/navigation";
import { formatRelative } from "@/shared/lib/dates";
import { Card, CardContent, CardHeader, CardTitle } from "@/shared/ui/card";
import { EmptyState } from "@/shared/ui/EmptyState";
import { Skeleton } from "@/shared/ui/skeleton";
import { StatusBadge, type ClubStatus } from "@/shared/ui/StatusBadge";
import { useMyClubRequests } from "./api";
import { ErrorState } from "@/shared/ui/ErrorState";

/** "Clubs you asked for" (#1475): pending and rejected club requests of the logged-in user (E04-S01). */
export function MyClubRequests() {
  const { data: requests, isPending, isError, refetch, isRefetching } = useMyClubRequests();
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Clubs you asked for</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {isPending && <Skeleton className="h-16" />}
        {isError && <ErrorState compact what="your requests" onRetry={refetch} retrying={isRefetching} />}
        {requests?.length === 0 && (
          <EmptyState icon={InboxIcon} title="No requests yet" description="Clubs you ask for appear here until an admin decides." />
        )}
        {requests?.map((club) => (
          <div key={club.id} className="space-y-1 rounded-lg border p-3">
            <div className="flex items-center justify-between gap-2">
              {/* R3E-1: the founder can open their pending or rejected club (BR-03) */}
              <Link to={`/c/${club.slug}`} className="font-medium text-link hover:underline">{club.name}</Link>
              <StatusBadge status={club.status as ClubStatus} />
            </div>
            {club.createdAt && <p className="text-xs text-muted-foreground">Requested <span suppressHydrationWarning>{formatRelative(club.createdAt)}</span></p>}
            {club.status === "REJECTED" && club.reviewNote && (
              <p className="text-sm text-muted-foreground">Reason: {club.reviewNote}</p>
            )}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}