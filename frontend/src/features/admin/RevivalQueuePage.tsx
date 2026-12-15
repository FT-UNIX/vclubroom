import { HistoryIcon } from "lucide-react";
import { toastError } from "@/shared/ui/toastError";
import { useJumpToHash } from "@/shared/lib/useJumpToHash";
import { useRef, useState } from "react";
import { Link } from "@/shared/navigation";
import { toast } from "sonner";
import { formatRelative } from "@/shared/lib/dates";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";
import { ConfirmDialog, useLastNonNull } from "@/shared/ui/ConfirmDialog";
import { EmptyState } from "@/shared/ui/EmptyState";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Skeleton } from "@/shared/ui/skeleton";
import { decidedElsewhere, nextInQueue, type RevivalRequest, useApproveRevival, useRejectRevival, useRevivalRequests } from "./api";
import { ErrorState } from "@/shared/ui/ErrorState";
import { Loading } from "@/shared/ui/Loading";
import { clubName, isolate, personName } from "@/shared/lib/bidi";

/**
 * /admin/revivals (E14-S02-T3): students asking to bring an archived club back, oldest first. Approving one starts
 * the club's next era with that student as owner, and turns the club's other requests down (BR-20).
 */
export function RevivalQueuePage() {
  const { data, isPending, isError, refetch, isRefetching } = useRevivalRequests();
  const [rejecting, setRejecting] = useState<RevivalRequest | null>(null);

  // #1649: "/admin/revivals#request-{requestId}" from a notice; P1649-1: a request already decided says so
  const gone = useJumpToHash(!!data, "request-", (data?.items ?? []).map((request) => `request-${request.id}`));
  return (
    <>
      <PageHeader title="Revival requests" description="Requests are listed oldest first." headingId={HEADING} />
      {gone && <p role="status" className="mb-4 rounded-xl bg-muted px-4 py-3 text-sm">This request isn't waiting any more.</p>}{/* P1649-1 */}
      {isPending && <Loading label="Loading revival requests…"><Skeleton className="h-32" /></Loading>}
      {isError && <ErrorState what="the requests" onRetry={refetch} retrying={isRefetching} />}
      {data?.items?.length === 0 && (
        <EmptyState icon={HistoryIcon} title="Nothing to review" description="Requests to revive archived clubs appear here." />
      )}
      <div className="space-y-4">
        {data?.items?.map((request) => (
          <RevivalCard key={request.id} request={request} onReject={() => setRejecting(request)}
                       others={data.items!.filter((r) => r.clubId === request.clubId && r.id !== request.id).length} />
        ))}
      </div>
      <RejectRevivalDialog request={rejecting} onClose={() => setRejecting(null)} />
    </>
  );
}

/** `others`: the club's other open requests, which approving this one turns down (#1064). */
function RevivalCard({ request, onReject, others }: { request: RevivalRequest; onReject: () => void; others: number }) {
  const approve = useApproveRevival();

  function onApprove() {
    approve.mutate(request.id!, {
      onSuccess: (club) => toast.success(`${isolate(club.name)} is back.`
        + (others === 0 ? "" : others === 1 ? " The other request for it is turned down." : ` The other ${others} requests for it are turned down.`)),
      onError: (error) => {                                              // AF-1: says when another admin decided first
        if (decidedElsewhere(error)) nextInQueue(`request-${request.id}`, HEADING)?.focus();   // P1736-1: its card goes
        toastError(error, "approve the revival");
      },
    });
  }

  return (
    <Card id={`request-${request.id}`}>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <CardTitle><Link to={`/c/${request.clubSlug}`} className="hover:underline">{request.clubName}</Link></CardTitle>
            <CardDescription>
              {personName({ displayName: request.requesterName })} wants to revive it   {/* RV-1: never "A student" */}
              {request.createdAt && <> · <span suppressHydrationWarning>{formatRelative(request.createdAt)}</span></>}
            </CardDescription>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={onReject}>Turn down</Button>
            <Button onClick={onApprove} busy={approve.isPending}>Approve</Button>{/* AA-4 (#1472): focus stays */}
          </div>
        </div>
      </CardHeader>
      <CardContent>
        <p className="text-sm whitespace-pre-wrap">{request.motivation}</p>
      </CardContent>
    </Card>
  );
}

const HEADING = "revival-requests";

function RejectRevivalDialog({ request, onClose }: { request: RevivalRequest | null; onClose: () => void }) {
  const reject = useRejectRevival();
  const shown = useLastNonNull(request);                       // keeps the name while the dialog fades out
  const focusAfter = useRef<HTMLElement | null>(null);
  return (
    <ConfirmDialog action="turn down the revival" open={request !== null} onClose={onClose} finalFocus={() => focusAfter.current} title={`Turn down the revival of ${clubName({ name: shown?.clubName })}?`}
                   description={`${personName({ displayName: shown?.requesterName })} may ask again later.`}
                   reason={{ label: "Reason", hint: "It stays with the request.", required: true }}
                   confirmLabel="Turn down" busyLabel="Turning down…"
                   onConfirm={(reason) => {
                     focusAfter.current = null;
                     return reject.mutateAsync({ requestId: request?.id ?? "", reason: reason ?? "" })
                       .then(() => { toast.success("The request was turned down."); }, (error: unknown) => {
                         // P1736-1: another admin decided first: the confirm closes, the line is a toast, the card goes
                         if (!decidedElsewhere(error)) throw error;
                         toastError(error, "turn down the revival");
                         focusAfter.current = nextInQueue(`request-${request?.id}`, HEADING);
                       });
                   }} />
  );
}
