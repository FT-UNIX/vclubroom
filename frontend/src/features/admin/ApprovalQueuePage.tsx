import { InboxIcon } from "lucide-react";
import { useJumpToHash } from "@/shared/lib/useJumpToHash";
import { toastError } from "@/shared/ui/toastError";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { formatRelative } from "@/shared/lib/dates";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";
import { ConfirmDialog, useLastNonNull } from "@/shared/ui/ConfirmDialog";
import { EmptyState } from "@/shared/ui/EmptyState";
import { Markdown } from "@/shared/ui/Markdown";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Skeleton } from "@/shared/ui/skeleton";
import { type AdminClub, decidedElsewhere, nextInQueue, useAdminClubs, useApproveClub, useRejectClub } from "./api";
import { ErrorState } from "@/shared/ui/ErrorState";
import { Loading } from "@/shared/ui/Loading";
import { isolate } from "@/shared/lib/bidi";

/**
 * /admin/approvals (E04-S02-T4): pending club requests, oldest first, to approve or reject with a reason. The
 * platform's health moved to its own page (E34-S06).
 */
export function ApprovalQueuePage() {
  const { data, isPending, isError, refetch, isRefetching } = useAdminClubs("PENDING_APPROVAL");
  const [rejecting, setRejecting] = useState<AdminClub | null>(null);
  // #1649: "/admin/approvals#club-{clubId}" from a notice; P1649-1: a request already decided says so
  const gone = useJumpToHash(!!data, "club-", (data?.items ?? []).map((club) => `club-${club.id}`));

  return (
    <>
      <PageHeader title="Club approvals" description="Requests are listed oldest first." headingId={HEADING} />
      {gone && <p role="status" className="mb-4 rounded-xl bg-muted px-4 py-3 text-sm">This request isn't waiting any more.</p>}{/* P1649-1 */}
      {isPending && <Loading label="Loading club requests…"><Skeleton className="h-32" /></Loading>}
      {isError && <ErrorState what="the requests" onRetry={refetch} retrying={isRefetching} />}
      {data?.items?.length === 0 && (
        <EmptyState icon={InboxIcon} title="Nothing to review" description="New club requests appear here." />
      )}
      <div className="space-y-4">
        {data?.items?.map((club) => <PendingClubCard key={club.id} club={club} onReject={() => setRejecting(club)} />)}
      </div>
      <RejectDialog club={rejecting} onClose={() => setRejecting(null)} />
    </>
  );
}

function PendingClubCard({ club, onReject }: { club: AdminClub; onReject: () => void }) {
  const approve = useApproveClub();
  const [showDescription, setShowDescription] = useState(false);

  function onApprove() {
    approve.mutate(club.id!, {
      onSuccess: () => toast.success(`${isolate(club.name)} is now active.`),
      onError: (error) => {
        if (decidedElsewhere(error)) nextInQueue(`club-${club.id}`, HEADING)?.focus();   // P1736-1: its card goes
        toastError(error, "approve the club");
      },
    });
  }

  return (
    <Card id={`club-${club.id}`}>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <CardTitle>{club.name}</CardTitle>
            {club.tagline && <CardDescription>{club.tagline}</CardDescription>}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={onReject}>Turn down</Button>
            <Button onClick={onApprove} busy={approve.isPending}>Approve</Button>{/* AA-4 (#1472): focus stays */}
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap gap-1">
          <Badge>{club.category}</Badge>
          {club.tags?.map((tag) => <Badge key={tag} variant="secondary">#{tag}</Badge>)}
        </div>
        {/* FR-D1: the founder's choice, as the wizard's preview shows it; approving keeps it */}
        <p className="text-sm">Join: {club.joinPolicy === "OPEN" ? "Anyone can join" : "Ask to join"}</p>
        {club.createdAt && <p className="text-xs text-muted-foreground">Requested <span suppressHydrationWarning>{formatRelative(club.createdAt)}</span></p>}
        {club.description && (showDescription
          ? <Markdown>{club.description}</Markdown>
          : <Button variant="link" className="h-auto px-0 pointer-coarse:px-0" onClick={() => setShowDescription(true)}>Show description</Button>)}
      </CardContent>
    </Card>
  );
}

const HEADING = "club-approvals";

function RejectDialog({ club, onClose }: { club: AdminClub | null; onClose: () => void }) {
  const reject = useRejectClub();
  const shown = useLastNonNull(club);                          // keeps the name while the dialog fades out
  const focusAfter = useRef<HTMLElement | null>(null);
  return (
    <ConfirmDialog action="turn down the club" open={club !== null} onClose={onClose} finalFocus={() => focusAfter.current} title={`Turn down ${isolate(shown?.name)}?`}
                   description="The founder sees your reason and can change the request and ask again."
                   reason={{ label: "Reason", hint: "The founder sees it in “Clubs you asked for”.", required: true }}
                   confirmLabel="Turn down" busyLabel="Turning down…"
                   onConfirm={(reason) => {
                     const name = club?.name ?? "The club";             // F1064-3: named before the request, never "undefined"
                     focusAfter.current = null;
                     return reject.mutateAsync({ clubId: club?.id ?? "", reason: reason ?? "" })
                       .then(() => { toast.success(`${isolate(name)} was turned down.`); }, (error: unknown) => {
                         // P1736-1: another admin decided first: the confirm closes, the line is a toast, the card goes
                         if (!decidedElsewhere(error)) throw error;
                         toastError(error, "turn down the club");
                         focusAfter.current = nextInQueue(`club-${club?.id}`, HEADING);
                       });
                   }} />
  );
}
