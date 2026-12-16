import { InboxIcon, LockIcon } from "lucide-react";
import { useJumpToParam } from "@/shared/lib/useJumpToParam";
import { useOutletContext } from "@/shared/navigation";
import { toast } from "sonner";
import {formatDate } from "@/shared/lib/dates";
import { Button } from "@/shared/ui/button";
import { Card, CardContent } from "@/shared/ui/card";
import { ClubAvatar } from "@/shared/ui/ClubAvatar";
import { EmptyState } from "@/shared/ui/EmptyState";
import { FullPageSpinner } from "@/shared/ui/FullPageSpinner";
import { useUndoable } from "@/shared/ui/useUndoable";
import { type JoinRequest, useDecideJoinRequest, useJoinRequests, useMyMembership } from "./api";
import { can } from "./can";
import { toastError } from "@/shared/ui/toastError";
import { failedLoad } from "@/shared/ui/failedLoad";
import { isolate, personName } from "@/shared/lib/bidi";
import { RelativeTime } from "@/shared/ui/RelativeTime";

/**
 * Club settings › Join requests (MEMBER_APPROVE). The club frame passes the club down as outlet context; this page
 * reads it directly, because importing useCurrentClub from the clubs feature would create an import cycle
 * (clubs already imports membership for the join button).
 */

/** CM2-10's own choices read on as a sentence ("broke the club's rules"); a rule or someone's words stay as written. */
const asReason = (reason: string) => (/^(Broke the club's rules|Spam or a fake account)$/.test(reason) ? reason[0]!.toLowerCase() + reason.slice(1) : reason);

export function JoinRequestsPage() {
  const club = useOutletContext<{ id?: string }>();
  const clubId = club.id ?? "";
  const membershipQuery = useMyMembership(clubId);
  const membership = membershipQuery.data;
  const allowed = can(membership, "MEMBER_APPROVE");
  const requestsQuery = useJoinRequests(clubId, allowed);
  const requests = requestsQuery.data;
  // One mutation for the whole page: it stays mounted while the decided card disappears, so the toasts still run.
  const decide = useDecideJoinRequest(clubId);
  const undo = useUndoable();                                   // E57-S03: declining offers Undo
  // MS-14 (#1070): a join request's notice opens here with that card in view and focused
  useJumpToParam("request", requestRowId, !!requests);

  // EO-38, IV2-1: a failed load says so with Try again; never a spinner forever, never "No pending requests"
  const failed = failedLoad([membershipQuery, requestsQuery], "join requests");
  if (failed) return failed;
  if (!membership) return <FullPageSpinner />;
  if (!allowed) {
    return <EmptyState icon={LockIcon} title="Only approvers see join requests" description="Ask an owner for a role with the Approve members permission." />;
  }
  if (!requests) return <FullPageSpinner />;
  const waiting = requests.filter((request) => !undo.isHidden(request.id ?? ""));

  function onDecide(request: JoinRequest, approve: boolean) {
    const name = personName(request.requester);                 // PD-1
    if (!approve) {
      undo.run(request.id ?? "", { action: "decline the request",
        message: `Request from ${isolate(name)} declined.`, commit: () => decide.mutateAsync({ requestId: request.id ?? "", approve: false }),
      });
      return;
    }
    decide.mutate({ requestId: request.id ?? "", approve }, {
      onSuccess: () => toast.success(`${isolate(name)} is now a member.`),
      onError: (error) => toastError(error, "answer the request"),
    });
  }

  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold">Join requests</h2>
        <p className="text-sm text-muted-foreground">Approving makes someone a member at once; declining closes their request.</p>
      </div>
      {waiting.length === 0
        ? <EmptyState icon={InboxIcon} title="No pending requests" description="New requests show up here, oldest first." />
        : (
          <ul className="space-y-3">
            {waiting.map((request) => (
              <li key={request.id} id={requestRowId(request.id ?? "")}>
                {/* RM-2 (#1702): only the card being decided waits; the others stay as they are */}
                <RequestCard request={request} onDecide={(approve) => onDecide(request, approve)}
                             deciding={decide.isPending && decide.variables?.requestId === request.id ? decide.variables.approve : null} />
              </li>
            ))}
          </ul>
        )}
    </section>
  );
}

function RequestCard({ request, deciding, onDecide }: { request: JoinRequest; deciding: boolean | null; onDecide: (approve: boolean) => void }) {
  const waiting = deciding !== null;
  const name = personName(request.requester);
  return (
    <Card size="sm">
      <CardContent className="flex flex-wrap items-start gap-4">
        <ClubAvatar name={name} url={request.requester?.avatarUrl} />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="text-sm">
            <span className="font-medium">{name}</span>
            {request.requester?.login && <span className="text-muted-foreground"> @{request.requester.login}</span>}
          </p>
          {request.createdAt && <p className="text-xs text-muted-foreground">Asked <RelativeTime value={request.createdAt} /></p>}
          {/* #1519 (CM2-10, JR-1): removed before, with why for approvers who moderate: "Removed on 3 Dec: broke the club's rules" */}
          {request.removedAt && (
            <p className="text-xs text-muted-foreground">
              Removed on {formatDate(request.removedAt)}{request.removalReason && <>: <span dir="auto">{asReason(request.removalReason)}</span></>}
            </p>
          )}
          {request.message && <blockquote className="border-l-2 pl-3 text-sm text-muted-foreground">{request.message}</blockquote>}
        </div>
        <div className="flex gap-2">
          <Button variant="outline" busy={deciding === false} aria-disabled={deciding === true || undefined}
                  onClick={() => { if (!waiting) onDecide(false); }}>Decline</Button>
          <Button busy={deciding === true} aria-disabled={deciding === false || undefined}
                  onClick={() => { if (!waiting) onDecide(true); }}>Approve</Button>
        </div>
      </CardContent>
    </Card>
  );
}

const requestRowId = (id: string) => `request-${id}`;
