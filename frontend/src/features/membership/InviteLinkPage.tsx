import { CopyIcon, LinkIcon } from "lucide-react";
import { isolate } from "@/shared/lib/bidi";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { rememberReturnTo, useMe } from "@/features/auth";
import { ApiError, notTakingMembers } from "@/shared/api/errors";
import { arriveThenSay } from "@/shared/lib/arriveThenSay";
import { usePageTitle } from "@/shared/lib/usePageTitle";
import { Link, useNavigate, useParams } from "@/shared/navigation";
import { Button, buttonVariants } from "@/shared/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";
import { ClubAvatar } from "@/shared/ui/ClubAvatar";
import { Duck } from "@/shared/ui/Duck";
import { EmptyState } from "@/shared/ui/EmptyState";
import { FullPageSpinner } from "@/shared/ui/FullPageSpinner";
import { useInviteLinkPreview, useJoinThroughInviteLink, usePublicInvite } from "./api";
import { joinedLine } from "./JoinButton";
import { copyText } from "@/shared/lib/copyText";

/** A link's states that no longer let anyone in, and the join errors that mean the same (G-2). */
const DEAD = ["EXPIRED", "USED_UP", "REVOKED"];
const DEAD_CODES = ["INVITE_LINK_EXPIRED", "INVITE_LINK_REVOKED", "INVITE_LINK_USED_UP", "INVITE_LINK_NOT_FOUND"];

type ShownClub = { name: string; slug?: string; pictureUrl?: string | null; tagline?: string | null; memberCount?: number | null };

/**
 * /invite/:token (E07-S05, #1128 DV2-4, DV2-9): a public page. Logged out, it shows the club the link is for (never
 * who sent it) with Log in with 42 to join, and comes back here after logging in. Logged in: "Rui invited you to"
 * while the link's creator is still a member, and Join, landing in the club's Lounge. A dead link says nothing about
 * the club (H4).
 */
export function InviteLinkPage() {
  const { token = "" } = useParams();
  const { data: me, isPending } = useMe();
  if (isPending) return <FullPageSpinner />;
  // G-6: each view names the tab itself ("Join Robot Lab", or "Invite link" for a dead or failed link); a title set
  // here would win over theirs, since a parent's effect runs after its children's.
  return me ? <MemberInvite token={token} /> : <VisitorInvite token={token} />;
}

function VisitorInvite({ token }: { token: string }) {
  const { data: invite, isPending, isError, refetch, isRefetching } = usePublicInvite(token, true);
  const dead = !isPending && !isError && (invite.state === "UNAVAILABLE" || !invite.club);
  usePageTitle(isPending || isError || dead || !invite.club ? "Invite link" : `Join ${isolate(invite.club.name)}`);
  if (isPending) return <FullPageSpinner />;
  if (isError) return <CouldNotOpen onRetry={() => void refetch()} retrying={isRefetching} />;
  if (invite.state === "UNAVAILABLE" || !invite.club) return <DeadLink />;
  const club = invite.club;
  const logIn = () => {
    rememberReturnTo(`/invite/${token}`);
    window.location.assign("/oauth2/authorization/fortytwo");      // a full-page navigation, as on the login page
  };
  return (
    <InviteCard club={club} lead="You're invited to">
      {invite.state === "PENDING" ? <p><bdi translate="no">{club.name}</bdi> opens soon. We'll let you in when it's approved.</p>
        : invite.state === "ARCHIVED" ? <Archived club={club} />
        : (
          <>
            <Button size="lg" className="w-full" onClick={logIn}>Log in with 42 to join</Button>
            <p className="text-muted-foreground">
              Clubroom is for the 42 Lisboa community. Staff and partners{" "}
              <Link to={`/login?returnTo=${encodeURIComponent(`/invite/${token}`)}`} className="text-link underline underline-offset-4">log in here</Link>.
            </p>
            {isIPhone() && <OpenInSafari />}
          </>
        )}
    </InviteCard>
  );
}

function MemberInvite({ token }: { token: string }) {
  const { data: invite, isPending, error, refetch, isRefetching } = useInviteLinkPreview(token);
  const join = useJoinThroughInviteLink(token);
  const navigate = useNavigate();
  const [diedMeanwhile, setDiedMeanwhile] = useState(false);     // G-2: the link stopped working while the page was open
  const [joinFailed, setJoinFailed] = useState<string | false>(false);
  const state = invite?.state ?? "ACTIVE";
  // G-1: a member is told they're in whatever the link's state, so an old pinned link never reads as "dead" to them
  const dead = diedMeanwhile || (!invite?.alreadyMember && DEAD.includes(state)) || !invite?.clubName;
  usePageTitle(isPending || error || dead ? "Invite link" : `Join ${isolate(invite?.clubName)}`);
  if (isPending) return <FullPageSpinner />;
  if (error || !invite) {
    if (error instanceof ApiError && error.status === 404) return <DeadLink />;
    return <CouldNotOpen onRetry={() => void refetch()} retrying={isRefetching} />;
  }
  if (dead || !invite.clubName) return <DeadLink />;
  const club: ShownClub = { name: invite.clubName, slug: invite.clubSlug, pictureUrl: invite.pictureUrl, tagline: invite.tagline, memberCount: invite.memberCount };
  const clubPage = `/c/${invite.clubSlug}`;
  return (
    <InviteCard club={club} lead={invite.inviterName ? `${isolate(invite.inviterName)} invited you to` : "You're invited to"}>
      {invite.alreadyMember ? (
        <>
          <p>You're already a member.</p>
          <Link to={clubPage} className={buttonVariants({ className: "w-full" })}>Open <bdi translate="no">{club.name}</bdi></Link>
        </>
      ) : state === "PENDING" ? <p><bdi translate="no">{club.name}</bdi> opens soon. We'll let you in when it's approved.</p>
        : state === "ARCHIVED" ? <Archived club={club} />
        : state === "BLOCKED" ? <><p>You can't join <bdi translate="no">{club.name}</bdi>.</p><BrowseClubs /></>          // G-5: a way on
        : state === "REMOVED" ? (
          <>
            <p>You were removed from this club, so an invite link can't bring you back. You can ask to join from its page.</p>
            {/* G-4: only with an address, as Archived does */}
            {club.slug && <Link to={`/clubs/${club.slug}/about`} className={buttonVariants({ variant: "outline", className: "w-full" })}>See <bdi translate="no">{club.name}</bdi></Link>}
          </>
        )
        : state === "SUSPENDED" ? (
          // IJ-1 (AM-9): its own words, and a way to see it
          <>
            <p><bdi>{club.name}</bdi> is suspended while admins look into a problem, so nobody can join right now.</p>
            {club.slug && <Link to={`/clubs/${club.slug}/about`} className={buttonVariants({ variant: "outline", className: "w-full" })}>See <bdi>{club.name}</bdi></Link>}
          </>
        )
        : state !== "ACTIVE" ? <><p>This club isn't accepting members right now.</p><BrowseClubs /></>
        : (
          <>
            {/* IJ-2 (PT-30): busy, not disabled, so focus and the screen reader stay on it while joining */}
            <Button size="lg" className="w-full" busy={join.isPending || join.isSuccess} onClick={() => {
              setJoinFailed(false);
              join.mutate(undefined, {
                // AX-8: on the club's page first, then "Joined Go Club." once its name is there to land on (F388-3)
                onSuccess: (joined) => { navigate(joined?.landingPath || clubPage, { replace: true }); arriveThenSay(() => toast.success(joinedLine(club.name ?? ""))); },
                // G-2: never the server's words. A link that died meanwhile shows the dead-link page; already a member
                // is a success; anything else says so under the button, which stays
                onError: (e) => {
                  const code = e instanceof ApiError ? e.code ?? "" : "";
                  if (DEAD_CODES.includes(code)) setDiedMeanwhile(true);
                  else if (code === "ALREADY_MEMBER") navigate(clubPage, { replace: true });
                  // AM-8 (#1142): an invite link doesn't let someone blocked from the club back in
                  else setJoinFailed(code === "CLUB_BLOCKED" ? `You can't join ${isolate(club.name ?? "this club")}.`
                    : code === "CLUB_NOT_ACTIVE" ? notTakingMembers(e as ApiError) : "Couldn't join. Try again.");
                },
              });
            }}>{join.isPending || join.isSuccess ? "Joining…" : `Join ${isolate(club.name)}`}</Button>
            {joinFailed && <p role="alert" className="text-destructive-ink">{joinFailed}</p>}
          </>
        )}
    </InviteCard>
  );
}

function InviteCard({ club, lead, children }: { club: ShownClub; lead: string; children: ReactNode }) {
  return (
    <div className="mx-auto max-w-md py-10">
      <Card>
        <CardHeader className="items-center text-center">
          {club.pictureUrl ? <ClubAvatar name={club.name} url={club.pictureUrl} size="lg" /> : <Duck pose="idle" size={72} />}
          <p className="text-sm text-muted-foreground">{lead}</p>
          <CardTitle className="text-2xl"><h1 translate="no">{club.name}</h1></CardTitle>
          {club.tagline && <CardDescription dir="auto">{club.tagline}</CardDescription>}
          {club.memberCount != null && (
            <p className="text-sm text-muted-foreground">{club.memberCount === 1 ? "1 member" : `${club.memberCount} members`}</p>
          )}
        </CardHeader>
        <CardContent className="space-y-3 text-sm">{children}</CardContent>
      </Card>
    </div>
  );
}

function Archived({ club }: { club: ShownClub }) {
  return (
    <>
      <p><bdi translate="no">{club.name}</bdi> is archived, so nobody can join right now.</p>
      {club.slug && <Link to={`/clubs/${club.slug}/about`} className={buttonVariants({ variant: "outline", className: "w-full" })}>See <bdi translate="no">{club.name}</bdi></Link>}
    </>
  );
}

/** first-day-42.md: a revoked or expired link says nothing about the club and never asks to log in first. */
function DeadLink() {
  return (
    <EmptyState icon={LinkIcon} title="This invite link doesn't work any more"
                description="Ask whoever sent it for a new one."
                action={<Link to="/clubs" className={buttonVariants({ variant: "outline" })}>Browse clubs</Link>} />
  );
}

/** PM2-2 (PT-18): a failed load says so, with a Try again that loads it again. */
function CouldNotOpen({ onRetry, retrying }: { onRetry: () => void; retrying: boolean }) {
  return (
    <EmptyState icon={LinkIcon} title="Couldn't open this invite link"
                action={<Button variant="outline" aria-disabled={retrying || undefined} onClick={() => { if (!retrying) onRetry(); }}>
                  {retrying ? "Trying again…" : "Try again"}
                </Button>} />
  );
}

function BrowseClubs() {
  return <Link to="/clubs" className={buttonVariants({ variant: "outline", className: "w-full" })}>Browse clubs</Link>;
}

/** R8B-3: Discord's and other apps' own browsers on an iPhone lose the login; Safari keeps it. */
function isIPhone(): boolean {
  return typeof navigator !== "undefined" && /iPhone|iPod/.test(navigator.userAgent);
}

function OpenInSafari() {
  const copy = () => copyText(window.location.href, "Link");
  return (
    <div className="space-y-2 rounded-lg bg-muted p-3">
      <p>Opened this from Discord or another app? To stay logged in, open it in Safari: tap the compass at the bottom right.</p>
      <Button variant="outline" size="sm" onClick={() => void copy()}><CopyIcon aria-hidden="true" /> Copy link</Button>
    </div>
  );
}
