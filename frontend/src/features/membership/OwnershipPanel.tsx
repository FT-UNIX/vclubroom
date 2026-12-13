import { CrownIcon, LockIcon } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useOutletContext } from "@/shared/navigation";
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
import { PersonLink } from "@/shared/ui/PersonLink";
import { failedLoad } from "@/shared/ui/failedLoad";

/**
 * Club settings › Ownership (owners only, 08-frontend §9.3): the owners, inviting a co-owner or transferring
 * ownership, the invitations still waiting, and stepping down. Reads the club from the outlet context, like
 * JoinRequestsPage, to avoid an import cycle with the clubs feature.
 */
export function OwnershipPanel() {
  const club = useOutletContext<{ id?: string; slug?: string; name?: string }>();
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
      <Owners owners={owners} since={summary.ownerSince ?? []} />
      <InviteOwner clubId={clubId} />
      <PendingInvitations clubId={clubId} />
      <StepDown club={{ id: clubId, slug: club.slug ?? "", name: club.name ?? "" }} lastOwner={owners.length <= 1} />
    </section>
  );
}

function Owners({ owners, since }: { owners: UserSummary[]; since: { userId?: string; since?: string | null }[] }) {
  const { data: me } = useMe();
  // R2C-38 (ownerSince from #418): null for owners from before the date was kept, who show none
  const sinceOf = (id?: string) => since.find((s) => s.userId === id)?.since ?? null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Owners</CardTitle>
        <CardDescription>Owners hold every permission in the club. A club always keeps at least one.</CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="space-y-2">
          {owners.map((owner) => (
            <li key={owner.id} className="flex items-center gap-3 text-sm">
              <ClubAvatar name={owner.displayName ?? ""} url={owner.avatarUrl} size="sm" />
              <PersonLink login={owner.login} name={owner.displayName} className="font-medium" />
              <span className="text-muted-foreground">@{owner.login}</span>
              {owner.id === me?.id && <Badge variant="secondary">You</Badge>}
              {sinceOf(owner.id) && <span className="text-muted-foreground">Owner since {formatDate(sinceOf(owner.id)!)}</span>}
            </li>
          ))}
        </ul>
        {/* R2-D1 A (U-143): only Clubroom admins remove an owner */}
        <p className="mt-4 text-sm text-muted-foreground">
          Owners can't remove each other. <Link to="/support" className="text-link underline underline-offset-4">Ask Clubroom admins</Link>.
        </p>
      </CardContent>
    </Card>
  );
}

function InviteOwner({ clubId }: { clubId: string }) {
  const invite = useInviteOwner(clubId);
  const [invitee, setInvitee] = useState<UserSummary | null>(null);
  const [confirming, setConfirming] = useState(false);

  function send(transfer: boolean) {
    if (!invitee?.id) return;
    if (!transfer && !confirming) { setConfirming(true); return; }   // R2C-31: a co-owner gets every permission
    setConfirming(false);
    invite.mutate({ inviteeId: invitee.id, transfer }, {
      onSuccess: () => {
        toast.success(`Invitation sent to ${invitee.displayName}.`);
        setInvitee(null);
      },
      onError: (error) => toast.error(error.message),          // e.g. INVITEE_NOT_MEMBER, INVITATION_PENDING
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Invite an owner</CardTitle>
        <CardDescription>
          Only members can become owners. The invitation waits 7 days for their answer.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <UserPicker value={invitee} onChange={setInvitee} label="Search members" clubId={clubId} />
        <div className="flex flex-wrap gap-2">
          <Button disabled={!invitee || invite.isPending} onClick={() => send(false)}>Invite as co-owner</Button>
          <Button variant="outline" disabled={!invitee || invite.isPending} onClick={() => send(true)}>Transfer ownership</Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Transfer: they become an owner when they accept, and you step down at the same moment.
        </p>
        <ConfirmDialog open={confirming} onClose={() => setConfirming(false)} tone="default"
                       title={`Invite ${invitee?.displayName ?? "them"} as co-owner?`}
                       description="If they accept, they hold every permission in the club, and only Clubroom admins can remove an owner."
                       confirmLabel="Invite as co-owner" busyLabel="Inviting…"
                       onConfirm={() => { send(false); return Promise.resolve(); }} />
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
                  onSuccess: () => toast.success("Invitation revoked."),
                  onError: (error) => toast.error(error.message),
                })}
              >
                Revoke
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
    toast.success(`You are no longer an owner of ${club.name}.`);
    void navigate(`/c/${club.slug}`);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Step down</CardTitle>
        <CardDescription>
          {lastOwner
            ? "You are the only owner. Invite a co-owner or transfer ownership first: a club cannot be left without an owner."
            : "You stay a member, without the owner's permissions."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Button variant="destructive" disabled={lastOwner} onClick={() => setOpen(true)}>
          <CrownIcon /> Step down as owner
        </Button>
      </CardContent>
      <ConfirmDialog open={open} onClose={() => setOpen(false)} title={`Step down as owner of ${club.name}?`}
                     description="To become an owner again, another owner has to invite you."
                     confirmLabel="Step down" busyLabel="Stepping down…" onConfirm={confirm} />
    </Card>
  );
}
