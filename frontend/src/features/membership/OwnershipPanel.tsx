import { CrownIcon, LockIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useOutletContext, useSearchParams } from "@/shared/navigation";
import { toast } from "sonner";
import { useMe } from "@/features/auth";
import { formatDate } from "@/shared/lib/dates";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";
import { ClubAvatar } from "@/shared/ui/ClubAvatar";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { EmptyState } from "@/shared/ui/EmptyState";
import { FullPageSpinner } from "@/shared/ui/FullPageSpinner";
import {
  type UserSummary, useClubInvitations, useInviteOwner, useMemberSummary, useMyMembership, useRevokeInvitation, useStepDown,
} from "./api";
import { UserPicker } from "./UserPicker";
import { toastError } from "@/shared/ui/toastError";
import { failedLoad } from "@/shared/ui/failedLoad";
import { isolate } from "@/shared/lib/bidi";
import { ArchiveOwnClub, type Club } from "@/features/clubs";

/**
 * Club settings › Ownership (owners only, 08-frontend §9.3): the owners, inviting a co-owner or transferring
 * ownership, the invitations still waiting, and stepping down. Reads the club from the outlet context, like
 * JoinRequestsPage, to avoid an import cycle with the clubs feature.
 */
export function OwnershipPanel() {
  const club = useOutletContext<Club>();
  const clubId = club.id ?? "";
  const membershipQuery = useMyMembership(clubId);
  const membership = membershipQuery.data;
  const summaryQuery = useMemberSummary(clubId);
  const summary = summaryQuery.data;

  // PT-18, #1137: a failed load says so, with Try again, before any spinner or empty state
  const failed = failedLoad([membershipQuery, summaryQuery], "ownership");
  if (failed) return failed;
  if (!membership || !summary) return <FullPageSpinner />;
  if (!membership.owner) {
    return <EmptyState icon={LockIcon} title="Only owners manage ownership" />;
  }
  const owners = summary.owners ?? [];
  return (
    <section className="space-y-4">
      <Owners owners={owners} />
      <InviteOwner clubId={clubId} />
      <PendingInvitations clubId={clubId} />
      <StepDown club={{ id: clubId, slug: club.slug ?? "", name: club.name ?? "" }} lastOwner={owners.length <= 1} />
      <ArchiveOwnClub club={club} />
    </section>
  );
}

function Owners({ owners }: { owners: UserSummary[] }) {
  const { data: me } = useMe();
  return (
    <Card>
      <CardHeader>
        <CardTitle>Owners</CardTitle>
        <CardDescription>Owners hold every permission in the club. A club always keeps at least one.</CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="space-y-2">
          {owners.map((owner) => (
            // OW-4 (LY-9): the row wraps on a phone; @login goes to its own line below the name
            <li key={owner.id} className="flex min-w-0 items-center gap-3 text-sm">
              <ClubAvatar name={owner.displayName ?? ""} url={owner.avatarUrl} size="sm" />
              <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
                <span className="font-medium break-words">{owner.displayName}</span>
                {owner.id === me?.id && <Badge variant="secondary">You</Badge>}
                <span className="basis-full break-all text-muted-foreground sm:basis-auto">@{owner.login}</span>
              </span>
            </li>
          ))}
        </ul>
        {/* OW-6 (CM2-3, U-143 A): owners can't remove each other */}
        <p className="mt-3 text-xs text-muted-foreground">
          Owners can't remove each other. Ask Clubroom admins.{" "}
          <Link to="/support/new" className="font-medium text-link underline-offset-4 hover:underline">Help &amp; feedback</Link>
        </p>
      </CardContent>
    </Card>
  );
}

function InviteOwner({ clubId }: { clubId: string }) {
  const invite = useInviteOwner(clubId);
  const [invitee, setInvitee] = useState<UserSummary | null>(null);
  const [nobody, setNobody] = useState(false);
  // MS-14 (#1070): FC-8's "didn't answer in 7 days" notice lands ready to invite again: the member search, focused
  const [params, setParams] = useSearchParams();
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (params.get("focus") !== "invite-again") return;
    card.current?.querySelector<HTMLInputElement>("input")?.focus();
    setParams((p) => { p.delete("focus"); return p; }, { replace: true });
  }, [params, setParams]);

  function send(transfer: boolean) {
    if (invite.isPending) return;
    if (!invitee?.id) {                                              // OW-2 (PT-30): say why, at the picker
      setNobody(true);
      document.getElementById("owner-invitee")?.focus();
      return;
    }
    invite.mutate({ inviteeId: invitee.id, transfer }, {
      onSuccess: () => {
        toast.success(`Invitation sent to ${isolate(invitee.displayName)}.`);
        setInvitee(null);
      },
      onError: (error) => toastError(error, "send the invitation"),          // e.g. INVITEE_NOT_MEMBER, INVITATION_PENDING
    });
  }

  return (
    <Card ref={card}>
      <CardHeader>
        <CardTitle>Invite an owner</CardTitle>
        <CardDescription>
          Only members can become owners. The invitation waits 7 days for their answer.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <UserPicker id="owner-invitee" value={invitee} onChange={(user) => { setInvitee(user); setNobody(false); }} label="Search members" clubId={clubId}
                    error={nobody && !invitee ? "Choose someone first." : null} />
        <div className="flex flex-wrap gap-2">
          <Button aria-disabled={invite.isPending || undefined} onClick={() => send(false)}>Invite as co-owner</Button>
          <Button variant="outline" aria-disabled={invite.isPending || undefined} onClick={() => send(true)}>Transfer ownership</Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Transfer: they become an owner when they accept, and you step down at the same moment.
        </p>
      </CardContent>
    </Card>
  );
}

function PendingInvitations({ clubId }: { clubId: string }) {
  // load-state: a strip shown only when something waits
  const { data: invitations = [] } = useClubInvitations(clubId);
  // One mutation for the list: it stays mounted while the revoked row disappears, so the toast still runs.
  const revoke = useRevokeInvitation(clubId);
  if (invitations.length === 0) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Waiting for an answer</CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="space-y-2">
          {invitations.map((invitation) => (
            <li key={invitation.id} className="flex flex-wrap items-center gap-3 text-sm">
              <span className="font-medium">{invitation.invitee?.displayName}</span>
              {invitation.transfer && <Badge variant="outline">Transfer</Badge>}
              {invitation.expiresAt && <span className="text-muted-foreground">until {formatDate(invitation.expiresAt)}</span>}
              <Button
                variant="ghost"
                size="sm"
                className="ml-auto"
                disabled={revoke.isPending}
                onClick={() => revoke.mutate(invitation.id ?? "", {
                  onSuccess: () => toast.success("Invitation withdrawn."),                // OW-1: Revoke is for tokens
                  onError: (error) => toastError(error, "withdraw the invitation"),
                })}
              >
                Withdraw
              </Button>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

function StepDown({ club, lastOwner }: { club: { id: string; slug: string; name: string }; lastOwner: boolean }) {
  const stepDown = useStepDown(club.id);
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);

  async function confirm() {
    // errors: the ConfirmDialog shows them, e.g. LAST_OWNER if the other owner stepped down first
    await stepDown.mutateAsync(undefined);
    toast.success(`You're no longer an owner of ${isolate(club.name)}.`);
    void navigate(`/c/${club.slug}`);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Step down</CardTitle>
        <CardDescription>
          {lastOwner
            ? "You're the only owner. Invite a co-owner or transfer ownership first, so the club keeps an owner."
            : "You stay a member, without the owner's permissions."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Button variant="destructive" disabled={lastOwner} onClick={() => setOpen(true)}>
          <CrownIcon /> Step down as owner
        </Button>
      </CardContent>
      <ConfirmDialog action="step down" open={open} onClose={() => setOpen(false)} title={`Step down as owner of ${isolate(club.name)}?`}
                     description="To become an owner again, another owner has to invite you."
                     confirmLabel="Step down" busyLabel="Stepping down…" onConfirm={confirm} />
    </Card>
  );
}
