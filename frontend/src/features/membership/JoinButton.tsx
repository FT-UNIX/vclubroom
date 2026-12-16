import { CheckIcon, ChevronDownIcon, LogOutIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useSearchParams } from "@/shared/navigation";
import { toast } from "sonner";
import { useMe } from "@/features/auth";
import { Button, buttonVariants } from "@/shared/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/shared/ui/dropdown-menu";
import { useCancelJoinRequest, useJoinClub, useMyMembership } from "./api";
import { LeaveDialog, preloadLeaveDialog, useLeaveDialogLoading } from "./LazyLeaveDialog";
import { arriveThenSay } from "@/shared/lib/arriveThenSay";
import { toastError } from "@/shared/ui/toastError";
import { ApiError, failureLine, notTakingMembers } from "@/shared/api/errors";
import { rememberJoinIntent, takeJoinIntent } from "@/shared/lib/joinIntent";
import { isolate } from "@/shared/lib/bidi";
import { lazyDialog } from "@/shared/ui/lazyDialog";

// The size budget (#1556): the ask before joining loads when it's first needed, not on every club page
const Confirm = lazyDialog(() => import("@/shared/ui/ConfirmDialog").then((m) => m.ConfirmDialog));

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
 * A link to /c/<slug>?intent=join joins as soon as the page opens when our own Join button set it (a join started
 * before logging in resumes); from any other link, an open club asks first, and a club that approves sends nothing
 * (#1565).
 */
export function JoinButton({ club }: { club: JoinableClub }) {
  const { data: me } = useMe();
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
  // #1519: asking again too soon after a decline says when, as a line by the button, not only a passing toast
  const [tooSoon, setTooSoon] = useState<string | null>(null);

  const joinable = club.status === "ACTIVE" && !!membership && !membership.member && !membership.pendingRequest;
  const wantsToJoin = params.get("intent") === "join";

  // the arrival's wait and toast stop if the button goes away first (a test, or leaving the page meanwhile)
  const arrival = useRef<(() => void) | null>(null);
  useEffect(() => () => arrival.current?.(), []);

  // #1565: a join link that didn't come from our own button asks first ("Join Robot Lab?")
  const [asking, setAsking] = useState(false);
  // CD-1 (#1517): back from Log in, a club that approves asks first too, so no request goes that the person never saw
  const askToJoin = club.joinPolicy !== "OPEN" || !!membership?.mustAsk;
  const askLoading = Confirm.useLoading(asking);
  // SG-5: the ask opened by itself (?intent=join), so closing it (Escape, Cancel) has no opener to go back to: Join
  const joinButton = useRef<HTMLButtonElement>(null);
  // A2-25 (#1778): Join becomes "Member" or "Request sent", Cancel request becomes Join again: the pressed control is
  // gone, so focus goes to the one that replaced it, not to the top of the page. Leaving has its own landing (#1288).
  const state = membership?.member ? "member" : membership?.pendingRequest ? "pending" : "join";
  const wrapper = useRef<HTMLSpanElement>(null);
  const before = useRef(state);
  useEffect(() => {
    const was = before.current;
    before.current = state;
    if (was === state || was === "member") return;
    const id = window.setTimeout(() => {
      const active = document.activeElement;
      if (active && active !== document.body) return;                  // focus went somewhere on purpose
      wrapper.current?.querySelector<HTMLElement>("button")?.focus();
    }, 0);
    return () => window.clearTimeout(id);
  }, [state]);
  const [refocus, setRefocus] = useState(false);
  const closeAsk = () => { setAsking(false); setRefocus(true); };
  useEffect(() => {
    if (!refocus) return;
    // once the dialog has gone (its own close hands focus back to where it was opened from: nowhere here)
    let tries = 0;
    const id = setInterval(() => {
      if (document.querySelector("[role=dialog], [role=alertdialog]") && ++tries < 40) return;
      clearInterval(id);
      // FD-2 (#1833): a sent ask replaced Join with Request sent, so focus goes to that, as A2-25 does
      const join = joinButton.current;
      (join?.isConnected ? join : wrapper.current?.querySelector<HTMLElement>("button"))?.focus();
      setRefocus(false);
    }, 50);
    return () => clearInterval(id);
  }, [refocus]);                 // HR-2 (PT-30): Join shows busy while the ask loads

  useEffect(() => {
    if (!wantsToJoin || !membership || intentHandled.current) return;
    intentHandled.current = true;
    const ours = takeJoinIntent(location.pathname);
    const rest = new URLSearchParams(params);
    rest.delete("intent");
    setParams(rest, { replace: true });
    if (!joinable) return;
    if (ours && askToJoin) {
      void Confirm.preload().catch(() => undefined);
      setAsking(true);                                       // CD-1: "Ask to join Robot Lab?", never sent unseen
    } else if (ours) {
      join.mutate(undefined, joinFeedback(club.name, setTooSoon, (cancel) => { arrival.current = cancel; }));   // errors: joinFeedback has onError
    } else if (club.joinPolicy === "OPEN" && !membership.mustAsk) {
      void Confirm.preload().catch(() => undefined);           // HR-2: on its way while the page settles
      setAsking(true);                                       // a club that approves: its Request to join is right there
    }
  }, [wantsToJoin, membership, params, setParams, joinable, join, club.name, club.joinPolicy, location.pathname, askToJoin]);

  if (!me) {
    // #1616: only a club that can be joined offers Log in to join; an archived or not-yet-open club has no button
    // CD-1 (#1517): a hidden club has no button for visitors
    if (club.status !== "ACTIVE" || club.hidden) return null;
    const returnTo = encodeURIComponent(`${location.pathname}?intent=join`);
    // IV10-2 (#1386): it goes somewhere, so it's a link (open in a new tab, copy, the link's own role)
    return <Link to={`/login?returnTo=${returnTo}`} onClick={() => rememberJoinIntent(location.pathname)} className={buttonVariants()}>{club.joinPolicy === "OPEN" ? "Log in to join" : "Log in to ask to join"}</Link>;
  }
  // CM2-7 (#1206): members of an archived club keep the menu, so they can leave it
  const archived = club.status === "ARCHIVED";
  if (!membership || (club.status !== "ACTIVE" && !(archived && membership.member))) return null;
  // AM-8 (#1142, U-160 A): someone blocked from this club sees why, never a Join that can only fail
  if (membership.blocked && !membership.member) return <p className="text-sm text-muted-foreground">You can't join {isolate(club.name)}.</p>;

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
    // #1517 (PT-30): busy, not disabled, so focus stays on it; a press while it works does nothing
    <Button ref={joinButton} busy={join.isPending || askLoading}
            onClick={() => { if (!join.isPending) join.mutate(undefined, joinFeedback(club.name, setTooSoon)); } /* errors: joinFeedback has onError */}>
      {/* #1519 (CM2-10): someone removed for moderation asks, even where anyone can join (mustAsk) */}
      {/* #1680 (U-295 A): "Ask to join", as the wizard and Approvals say it */}
      {club.joinPolicy === "OPEN" && !membership.mustAsk ? "Join club" : "Ask to join"}
    </Button>
  );
  return (
    <>
      <span ref={wrapper} className="contents">{action}</span>
      {tooSoon && !membership.member && <p role="status" className="text-xs text-muted-foreground">{tooSoon}</p>}
      {/* Outside the member branch: leaving switches the button to "Join club", and the dialog must stay mounted
          until the leave request has finished, or its success callback (toast, close) would never run. */}
      <LeaveDialog club={club} owner={!!membership.owner} roles={membership.roles} open={leaving} onClose={closeLeave} />
      <Confirm.Dialog open={asking} onClose={closeAsk} tone="default" action={`join ${isolate(club.name)}`}
                     title={askToJoin ? `Ask to join ${isolate(club.name)}?` : `Join ${isolate(club.name)}?`}
                     description={askToJoin ? "The club decides, and you'll be told when it answers." : "You'll see its chat, posts and events, and its members will see you."}
                     confirmLabel={askToJoin ? "Ask to join" : "Join"} cancelLabel="Not now" busyLabel={askToJoin ? "Asking…" : "Joining…"}
                     onConfirm={() => join.mutateAsync().then((outcome) => joinFeedback(club.name, setTooSoon).onSuccess(outcome))} />
    </>
  );
}

/**
 * The same toasts whether the join comes from a click or from ?intent=join. AX-8: "Joined Robot Lab." After arriving
 * by link (`arrived`, which keeps the cancel), the club's name takes focus and the toast waits for the page title to
 * be read (R7F-24).
 */
function joinFeedback(clubName: string, tooSoon: (line: string) => void, arrived?: (cancel: () => void) => void) {
  return {
    onSuccess: (outcome: { status?: string }) => {
      const line = outcome.status === "JOINED" ? joinedLine(clubName) : `Request sent. You'll be told when ${isolate(clubName)} answers.`;
      if (arrived) arrived(arriveThenSay(() => toast.success(line)));   // F388-3: waits for the club's name, then speaks
      else toast.success(line);
    },
    onError: (error: Error) => {
      // JOIN_REQUEST_TOO_SOON: "Robot Lab didn't accept your last request. You can ask again on 21 Dec." (the server's words)
      if (error instanceof ApiError && error.code === "JOIN_REQUEST_TOO_SOON") tooSoon(failureLine(error, `join ${isolate(clubName)}`));
      // AM-8 (#1142): blocked from this club, in the decided words
      else toastError(error, `join ${isolate(clubName)}`, { known: { CLUB_BLOCKED: `You can't join ${isolate(clubName)}.`, CLUB_NOT_ACTIVE: notTakingMembers } });
    },
  };
}

/** AX-8's confirmation of a join. */
export const joinedLine = (clubName: string) => `Joined ${isolate(clubName)}.`;

