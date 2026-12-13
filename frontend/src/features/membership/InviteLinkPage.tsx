import { CopyIcon, LinkIcon } from "lucide-react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { rememberReturnTo, useMe } from "@/features/auth";
import { ApiError } from "@/shared/api/errors";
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
  usePageTitle("Invite");
  if (isPending) return <FullPageSpinner />;
  return me ? <MemberInvite token={token} /> : <VisitorInvite token={token} />;
}

function VisitorInvite({ token }: { token: string }) {
  const { data: invite, isPending, isError } = usePublicInvite(token, true);
  if (isPending) return <FullPageSpinner />;
  if (isError) return <CouldNotOpen />;
  if (invite.state === "UNAVAILABLE" || !invite.club) return <DeadLink />;
  const club = invite.club;
  const logIn = () => {
    rememberReturnTo(`/invite/${token}`);
    window.location.assign("/oauth2/authorization/fortytwo");      // a full-page navigation, as on the login page
  };
  return (
    <InviteCard club={club} lead="You're invited to">
      {invite.state === "PENDING" ? <p>{club.name} opens soon. We'll let you in when it's approved.</p>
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
  const { data: invite, isPending, error } = useInviteLinkPreview(token);
  const join = useJoinThroughInviteLink(token);
  const navigate = useNavigate();
  if (isPending) return <FullPageSpinner />;
  if (error || !invite) {
    if (error instanceof ApiError && error.status === 404) return <DeadLink />;
    return <CouldNotOpen />;
  }
  const state = invite.state ?? "ACTIVE";
  if (["EXPIRED", "USED_UP", "REVOKED"].includes(state) || !invite.clubName) return <DeadLink />;
  const club: ShownClub = { name: invite.clubName, slug: invite.clubSlug, pictureUrl: invite.pictureUrl, tagline: invite.tagline, memberCount: invite.memberCount };
  const clubPage = `/c/${invite.clubSlug}`;
  return (
    <InviteCard club={club} lead={invite.inviterName ? `${invite.inviterName} invited you to` : "You're invited to"}>
      {invite.alreadyMember ? (
        <>
          <p>You're already a member.</p>
          <Link to={clubPage} className={buttonVariants({ className: "w-full" })}>Open {club.name}</Link>
        </>
      ) : state === "PENDING" ? <p>{club.name} opens soon. We'll let you in when it's approved.</p>
        : state === "ARCHIVED" ? <Archived club={club} />
        : state === "BLOCKED" ? <p>You can't join {club.name}.</p>
        : state === "REMOVED" ? (
          <>
            <p>You were removed from this club, so an invite link can't bring you back. You can ask to join from its page.</p>
            <Link to={`/clubs/${club.slug}/about`} className={buttonVariants({ variant: "outline", className: "w-full" })}>See {club.name}</Link>
          </>
        )
        : state !== "ACTIVE" ? <p>This club isn't accepting members right now.</p>
        : (
          <Button size="lg" className="w-full" disabled={join.isPending || join.isSuccess} onClick={() => join.mutate(undefined, {
            // AX-8: on the club's page first, then "Joined Go Club." once its name is there to land on (F388-3)
            onSuccess: (joined) => { navigate(joined?.landingPath || clubPage, { replace: true }); arriveThenSay(() => toast.success(joinedLine(club.name ?? ""))); },
            onError: (e) => toast.error(e.message),
          })}>Join {club.name}</Button>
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
      <p>{club.name} is archived, so nobody can join right now.</p>
      {club.slug && <Link to={`/clubs/${club.slug}/about`} className={buttonVariants({ variant: "outline", className: "w-full" })}>See {club.name}</Link>}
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

function CouldNotOpen() {
  return <EmptyState icon={LinkIcon} title="Couldn't open this invite link" description="Try again." />;
}

/** R8B-3: Discord's and other apps' own browsers on an iPhone lose the login; Safari keeps it. */
function isIPhone(): boolean {
  return typeof navigator !== "undefined" && /iPhone|iPod/.test(navigator.userAgent);
}

function OpenInSafari() {
  const copy = () => navigator.clipboard.writeText(window.location.href)
    .then(() => toast.success("Link copied."), () => toast.error("Couldn't copy the link."));
  return (
    <div className="space-y-2 rounded-lg bg-muted p-3">
      <p>Opened this from Discord or another app? To stay logged in, open it in Safari: tap the compass at the bottom right.</p>
      <Button variant="outline" size="sm" onClick={() => void copy()}><CopyIcon aria-hidden="true" /> Copy link</Button>
    </div>
  );
}
