import { CheckIcon, ChevronDownIcon, LogOutIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "@/shared/navigation";
import { toast } from "sonner";
import { useMe } from "@/features/auth";
import { Button, buttonVariants } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/shared/ui/dropdown-menu";
import { useCancelJoinRequest, useJoinClub, useLeaveClub, useMemberSummary, useMyMembership } from "./api";
import { arriveThenSay } from "@/shared/lib/arriveThenSay";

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
      join.mutate(undefined, joinFeedback(club.name));                // errors: joinFeedback has onError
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
          onClick={() => cancel.mutate(undefined, {
            onSuccess: () => toast.success("Request cancelled."),
            onError: (error) => toast.error(error.message),
          })}
        >
          <XIcon /> Cancel request
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  ) : (
    <Button disabled={join.isPending} onClick={() => join.mutate(undefined, joinFeedback(club.name)) /* errors: joinFeedback has onError */}>
      {club.joinPolicy === "OPEN" ? "Join club" : "Request to join"}
    </Button>
  );
  return (
    <>
      {action}
      {/* Outside the member branch: leaving switches the button to "Join club", and the dialog must stay mounted
          until the leave request has finished, or its success callback (toast, close) would never run. */}
      <LeaveDialog club={club} owner={!!membership.owner} open={leaving} onClose={() => setLeaving(false)} />
    </>
  );
}

/** The same toasts whether the join comes from a click or from ?intent=join. */
function joinFeedback(clubName: string) {
  return {
    onSuccess: (outcome: { status?: string }) =>
      toast.success(outcome.status === "JOINED" ? `Welcome to ${clubName}!` : "Request sent. The owners will review it."),
    onError: (error: Error) => toast.error(error.message),
  };
}

function LeaveDialog({ club, owner, open, onClose }: { club: JoinableClub; owner: boolean; open: boolean; onClose: () => void }) {
  const leave = useLeaveClub(club.id);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { data: me } = useMe();
  const { data: summary } = useMemberSummary(club.id, owner);
  const home = club.hidden ? "/clubs" : club.slug ? `/c/${club.slug}` : null;
  const ownership = club.slug ? `/c/${club.slug}/settings/ownership` : null;
  // R2C-13: the last owner can't leave; the dialog says why up front and leads to Ownership, with no Leave to press
  if (owner && summary?.owners?.length === 1) {
    return (
      <ConfirmDialog open={open} onClose={onClose} tone="default" title={`You're the only owner of ${club.name}`}
                     description="A club always has an owner. Invite a co-owner in Settings › Ownership, then you can leave."
                     confirmLabel="Go to Ownership" cancelLabel="Stay"
                     onConfirm={() => { if (ownership) navigate(ownership); return Promise.resolve(); }} />
    );
  }
  const comeBack = club.joinPolicy === "OPEN" ? "You can join again at any time." : "To come back, you'll need to ask to join again.";
  // F1079-3: the owner who stays, named (this dialog only opens for a non-last owner)
  const other = summary?.owners?.find((person) => person.id !== me?.id);
  const otherName = other?.displayName || other?.login || "another owner";
  return (
    <ConfirmDialog open={open} onClose={onClose} title={`Leave ${club.name}?`}
                   // R2C-12: an owner leaving stops being an owner too; stepping down keeps them a member
                   description={club.status === "ARCHIVED" ? "It's archived, so you can't join again unless it's revived."
                     : owner ? `You'll stop being an owner; ${otherName} stays as owner. To stay a member, step down in Settings › Ownership instead. ${comeBack}` : comeBack}
                   confirmLabel="Leave club" busyLabel="Leaving…"
                   // e.g. LAST_OWNER: "Invite a co-owner first." shows in the dialog
                   onConfirm={() => leave.mutateAsync(undefined).then(() => {
                     // #1288: a channel, settings or members page is for members; the club's home is for everyone
                     if (home && pathname !== home) navigate(home, { replace: true });
                     arriveThenSay(() => toast.success(`You left ${club.name}.`));
                   })} />
  );
}
