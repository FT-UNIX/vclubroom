import { CheckIcon, ChevronDownIcon, LogOutIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "@/shared/navigation";
import { toast } from "sonner";
import { useMe } from "@/features/auth";
import { Button, buttonVariants } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/shared/ui/dropdown-menu";
import { useCancelJoinRequest, useJoinClub, useLeaveClub, useMyMembership } from "./api";
import { arriveThenSay } from "@/shared/lib/arriveThenSay";
import { ALREADY_DONE } from "@/shared/api/useAppMutation";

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
  const intentHandled = useRef(false);

  const joinable = club.status === "ACTIVE" && !!membership && !membership.member && !membership.pendingRequest;
  const wantsToJoin = params.get("intent") === "join";

  useEffect(() => {
    if (!wantsToJoin || !membership || intentHandled.current) return;
    intentHandled.current = true;
    const rest = new URLSearchParams(params);
    rest.delete("intent");
    setParams(rest, { replace: true });
    if (joinable) {
      join.mutate(undefined, joinFeedback(club.name));                // errors: useJoinClub toasts them (PT-24)
    }
  }, [wantsToJoin, membership, params, setParams, joinable, join, club.name]);

  if (!me) {
    const returnTo = encodeURIComponent(`${location.pathname}?intent=join`);
    return <Button onClick={() => navigate(`/login?returnTo=${returnTo}`)}>Log in to join</Button>;
  }
  if (!membership || club.status !== "ACTIVE") return null;

  const action = membership.member ? (
    <DropdownMenu>
      <DropdownMenuTrigger className={buttonVariants({ variant: "secondary" })}>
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
          onClick={() => cancel.mutate(undefined, { onSuccess: () => toast.success("Request cancelled.") })}
        >
          <XIcon /> Cancel request
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  ) : (
    <Button disabled={join.isPending} onClick={() => join.mutate(undefined, joinFeedback(club.name))}>
      {join.isPending ? (club.joinPolicy === "OPEN" ? "Joining…" : "Sending…") : club.joinPolicy === "OPEN" ? "Join club" : "Request to join"}
    </Button>
  );
  return (
    <>
      {action}
      {/* Outside the member branch: leaving switches the button to "Join club", and the dialog must stay mounted
          until the leave request has finished, or its success callback (toast, close) would never run. */}
      <LeaveDialog club={club} open={leaving} onClose={() => setLeaving(false)} />
    </>
  );
}

/**
 * The same toasts whether the join comes from a click or from ?intent=join. Already in, or already asked (another
 * tab, a double tap), is said quietly: the button already shows the true state (WA-5, #1060). Errors: the hook's.
 */
function joinFeedback(clubName: string) {
  return {
    onSuccess: (outcome: { status?: string } | typeof ALREADY_DONE) =>
      outcome === ALREADY_DONE ? toast(`You're already in ${clubName}, or your request is waiting.`)
        : toast.success(outcome.status === "JOINED" ? `Welcome to ${clubName}!` : "Request sent. The owners will review it."),
  };
}

function LeaveDialog({ club, open, onClose }: { club: JoinableClub; open: boolean; onClose: () => void }) {
  const leave = useLeaveClub(club.id);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const home = club.hidden ? "/clubs" : club.slug ? `/c/${club.slug}` : null;
  return (
    <ConfirmDialog open={open} onClose={onClose} title={`Leave ${club.name}?`}
                   description={club.joinPolicy === "OPEN" ? "You can join again at any time." : "To come back you will have to request to join again."}
                   confirmLabel="Leave club" busyLabel="Leaving…"
                   // e.g. LAST_OWNER: "Invite a co-owner first." shows in the dialog
                   onConfirm={() => leave.mutateAsync(undefined).then(() => {
                     // #1288: a channel, settings or members page is for members; the club's home is for everyone
                     if (home && pathname !== home) navigate(home, { replace: true });
                     arriveThenSay(() => toast.success(`You left ${club.name}.`));
                   })} />
  );
}
