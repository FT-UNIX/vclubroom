import { LinkIcon } from "lucide-react";
import { Link, useNavigate, useParams } from "@/shared/navigation";
import { toast } from "sonner";
import { ApiError } from "@/shared/api/errors";
import { formatDateTime } from "@/shared/lib/dates";
import { Button, buttonVariants } from "@/shared/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";
import { EmptyState } from "@/shared/ui/EmptyState";
import { FullPageSpinner } from "@/shared/ui/FullPageSpinner";
import { useInviteLinkPreview, useJoinThroughInviteLink } from "./api";
import { NotFoundState } from "@/shared/ui/NotFoundState";

const WHY_NOT: Record<string, string> = {
  EXPIRED: "This invite link has expired. Ask whoever sent it for a new one.",
  USED_UP: "This invite link has been used as many times as it allows. Ask whoever sent it for a new one.",
  REVOKED: "This invite link was turned off.",
  CLUB_NOT_ACTIVE: "This club isn't accepting members right now.",
  REMOVED: "You were removed from this club, so an invite link can't bring you back. You can ask to join from its page.",
};

/** /invite/:token (E07-S05): the club the link is for, and Join. Signing in comes first (RequireAuth brings people back). */
export function InviteLinkPage() {
  const { token = "" } = useParams();
  const { data: invite, isPending, error } = useInviteLinkPreview(token);
  const join = useJoinThroughInviteLink(token);
  const navigate = useNavigate();

  if (isPending) return <FullPageSpinner />;
  if (error || !invite) {
    const missing = error instanceof ApiError && error.status === 404;
    if (missing) return <NotFoundState pageTitle="Invite link not found" icon={LinkIcon} title="Invite link not found" description="Check that you copied all of it." />;
    return <EmptyState icon={LinkIcon} title="Couldn't open this invite link"
                       description="Please try again." />;
  }
  const clubPage = `/c/${invite.clubSlug}`;
  const problem = invite.state && invite.state !== "ACTIVE" ? WHY_NOT[invite.state] : null;

  return (
    <div className="mx-auto max-w-md py-10">
      <Card>
        <CardHeader>
          <CardTitle className="text-xl">Join {invite.clubName}</CardTitle>
          <CardDescription>
            {invite.alreadyMember ? "You're already a member of this club."
              : problem ?? `You've been invited. The link works until ${invite.expiresAt ? formatDateTime(invite.expiresAt) : "it's revoked"}.`}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          {invite.alreadyMember ? (
            <Link to={clubPage} className={buttonVariants()}>Open the club</Link>
          ) : !problem ? (
            <Button disabled={join.isPending} onClick={() => join.mutate(undefined, {
              onSuccess: () => { toast.success(`Welcome to ${invite.clubName}!`); navigate(clubPage, { replace: true }); },
              onError: (e) => toast.error(e.message),
            })}>Join {invite.clubName}</Button>
          ) : null}
          <Link to={`/clubs/${invite.clubSlug}/about`} className={buttonVariants({ variant: "outline" })}>About the club</Link>
        </CardContent>
      </Card>
    </div>
  );
}
