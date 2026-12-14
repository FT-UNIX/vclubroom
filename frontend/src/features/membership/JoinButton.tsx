import { CheckIcon, ChevronDownIcon, LogOutIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "@/shared/navigation";
import { toast } from "sonner";
import { useMe } from "@/features/auth";
import { Button, buttonVariants } from "@/shared/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/shared/ui/dropdown-menu";
import { useCancelJoinRequest, useJoinClub, useMyMembership } from "./api";
import { LeaveDialog, preloadLeaveDialog, useLeaveDialogLoading } from "./LazyLeaveDialog";
import { arriveThenSay } from "@/shared/lib/arriveThenSay";
import { toastError } from "@/shared/ui/toastError";

export interface JoinableClub {
  id: string;
  name: string;
  status: string;
  joinPolicy: string;
  /** For the landing after leaving (#1288); without it the page stays where it is. */
  slug?: string;
  /** A hidden club's home is for members only (#888): leaving lands on Clubs instead (F392-2). */
  hidden?: boolean;
}

/**
 * The club header's main action (08-frontend §11.1): "Join club" (OPEN) or "Request to join" (APPROVAL),
 * "Request sent" (with "Cancel request") while a request waits, and for members a menu with "Leave club".
 * A link to /c/<slug>?intent=join joins as soon as the page opens, so a join started before logging in resumes.
 */
export function JoinButton({ club }: { club: JoinableClub }) {
  const { data: me } = useMe();
  const navigate = useNavigate();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const { data: membership } = useMyMembership(club.id, !!me);
  const join = useJoinClub(club.id);
  const cancel = useCancelJoinRequest(club.id);
  const [leaving, setLeaving] = useState(false);
  const leaveLoading = useLeaveDialogLoading(leaving);           // #1556: the dialog loads on first use
  const memberMenu = useRef<HTMLButtonElement>(null);
  // F1556-2: Leave club opens from a menu item that's gone once the menu closes, so focus goes back to the menu's button
  const closeLeave = () => {
    setLeaving(false);
    window.setTimeout(() => memberMenu.current?.focus(), 0);
  };
  const intentHandled = useRef(false);

  const joinable = club.status === "ACTIVE" && !!membership && !membership.member && !membership.pendingRequest;
  const wantsToJoin = params.get("intent") === "join";

  // the arrival's wait and toast stop if the button goes away first (a test, or leaving the page meanwhile)
  const arrival = useRef<(() => void) | null>(null);
  useEffect(() => () => arrival.current?.(), []);

  useEffect(() => {
    if (!wantsToJoin || !membership || intentHandled.current) return;
    intentHandled.current = true;
    const rest = new URLSearchParams(params);
    rest.delete("intent");
    setParams(rest, { replace: true });
    if (joinable) {
      join.mutate(undefined, joinFeedback(club.name, (cancel) => { arrival.current = cancel; }));   // errors: joinFeedback has onError
    }
  }, [wantsToJoin, membership, params, setParams, joinable, join, club.name]);

  if (!me) {
    const returnTo = encodeURIComponent(`${location.pathname}?intent=join`);
    return <Button onClick={() => navigate(`/login?returnTo=${returnTo}`)}>Log in to join</Button>;
  }
  // CM2-7 (#1206): members of an archived club keep the menu, so they can leave it
  const archived = club.status === "ARCHIVED";
  if (!membership || (club.status !== "ACTIVE" && !(archived && membership.member))) return null;

  const action = membership.member ? (
    <DropdownMenu>
      <DropdownMenuTrigger ref={memberMenu} className={buttonVariants({ variant: "secondary" })} aria-busy={leaveLoading || undefined}
                           onPointerEnter={preloadLeaveDialog} onFocus={preloadLeaveDialog}>
        <CheckIcon /> Member <ChevronDownIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem variant="destructive" onClick={() => setLeaving(true)}>
          <LogOutIcon /> Leave club
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  ) : membership.pendingRequest ? (
    <DropdownMenu>
      <DropdownMenuTrigger className={buttonVariants({ variant: "secondary" })}>
        Request sent <ChevronDownIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem
          onClick={() => cancel.mutate(undefined, {
            onSuccess: () => toast.success("Request cancelled."),
            onError: (error) => toastError(error, "cancel the request"),
          })}
        >
          <XIcon /> Cancel request
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  ) : (
    <Button disabled={join.isPending} onClick={() => join.mutate(undefined, joinFeedback(club.name)) /* errors: joinFeedback has onError */}>
      {/* #1519 (CM2-10): someone removed for moderation asks, even where anyone can join (mustAsk) */}
      {club.joinPolicy === "OPEN" && !membership.mustAsk ? "Join club" : "Request to join"}
    </Button>
  );
  return (
    <>
      {action}
      {/* Outside the member branch: leaving switches the button to "Join club", and the dialog must stay mounted
          until the leave request has finished, or its success callback (toast, close) would never run. */}
      <LeaveDialog club={club} owner={!!membership.owner} roles={membership.roles} open={leaving} onClose={closeLeave} />
    </>
  );
}

/**
 * The same toasts whether the join comes from a click or from ?intent=join. AX-8: "Joined Robot Lab." After arriving
 * by link (`arrived`, which keeps the cancel), the club's name takes focus and the toast waits for the page title to
 * be read (R7F-24).
 */
function joinFeedback(clubName: string, arrived?: (cancel: () => void) => void) {
  return {
    onSuccess: (outcome: { status?: string }) => {
      const line = outcome.status === "JOINED" ? joinedLine(clubName) : `Request sent. You'll be told when ${clubName} answers.`;
      if (arrived) arrived(arriveThenSay(() => toast.success(line)));   // F388-3: waits for the club's name, then speaks
      else toast.success(line);
    },
    onError: (error: Error) => toastError(error, `join ${clubName}`),
  };
}

/** AX-8's confirmation of a join. */
export const joinedLine = (clubName: string) => `Joined ${clubName}.`;

